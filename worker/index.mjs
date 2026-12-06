import {businessDate, monthPattern} from './domain.mjs';
import {accountId, clean, database, digest, id, json, manager, now, passwordHash, Problem,
  readJson, requireThat, role, same, settings, signature, supervisor} from './store.mjs';
import {availability, bump, changeAssignment, confirmBooking, importShifts, syncError, validRules} from './schedule.mjs';
import {webhook} from './line.mjs';
import {approve, bookingDraft, getStaffPhoto, saveHandoff, saveRecord, send, servePublic, uploadPhoto} from './care.mjs';

const cookieName='pawcare_session';
const ttl=8*3600_000;
const uuid='([0-9a-f-]{36})';
const cookie=(env,token,age) => cookieName+'='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(env.MODE==='mock'?'':'; Secure');
const getToken=req => req.headers.get('Cookie')?.match(/(?:^|;\s*)pawcare_session=([a-f0-9-]{36})(?:;|$)/)?.[1];
async function login(env,store,req) {
  const data=await readJson(req);
  const user=clean(data.id,40);
  const password=clean(data.password,128);
  requireThat(accountId.test(user) && password,400,'請填寫帳號和密碼');
  const period=Math.floor(now()/600_000);
  const bucket=await digest(req.headers.get('CF-Connecting-IP') || 'local');
  const count=await store.one('INSERT INTO login_attempts VALUES (?,?,1) ON CONFLICT(bucket,period) DO UPDATE SET count=count+1 RETURNING count',bucket,period);
  requireThat(count.count<=40,429,'嘗試次數過多，請稍後重試');
  await store.run('DELETE FROM login_attempts WHERE period<?',period-1);
  const staff=await store.one('SELECT * FROM staff WHERE id=?',user);
  const hash=await passwordHash(password,staff?.salt || 'missing-staff');
  requireThat(staff?.active && same(staff.password,hash),401,'帳號或密碼不正確');
  const token=id();
  const [session]=await store.batch([store.stmt(
    'INSERT INTO sessions(token,staff_id,expires) SELECT ?,id,? FROM staff WHERE id=? AND active=1 AND salt=? AND password=?',
    await digest(token),now()+ttl,user,staff.salt,staff.password),
    store.stmt('DELETE FROM sessions WHERE expires<=?',now())]);
  requireThat(session.meta.changes===1,401,'帳號或密碼已更新，請重新登入');
  return json({id:staff.id,name:staff.name,role:staff.role},200,{'Set-Cookie':cookie(env,token,ttl/1000)});
}
async function authenticated(store,req) {
  const token=getToken(req);
  const actor=token && await store.one('SELECT s.id,s.name,s.role FROM sessions a JOIN staff s ON s.id=a.staff_id WHERE a.token=? AND a.expires>? AND s.active=1',
    await digest(token),now());
  requireThat(actor,401,'請先登入');
  return actor;
}
async function teamUpdate(store,actor,staffId,body) {
  const name=clean(body.name,80);
  const password=clean(body.password,128);
  const {role:kind,active=true}=body;
  requireThat(accountId.test(staffId) && name && ['owner','manager','staff'].includes(kind) && typeof active==='boolean',400,'請填寫員工 ID、姓名、角色與啟用狀態');
  requireThat(staffId!==actor.id || (kind==='owner' && active),400,'無法停用目前登入的老闆帳號或移除其角色');
  const old=await store.one('SELECT * FROM staff WHERE id=?',staffId);
  requireThat(old && !password || password.length>=12,400,'新密碼至少需要 12 個字元');
  if (!active) {
    requireThat(!await store.one("SELECT 1 FROM tasks WHERE assigned_to=? AND status='open' UNION SELECT 1 FROM bookings WHERE lead_id=? AND status='confirmed'",staffId,staffId),
      409,'請先移交此員工未完成的工作和主責住宿');
  }
  const salt=password ? id() : old.salt;
  const hash=password ? await passwordHash(password,salt) : old.password;
  await store.batch([
    ...(!active ? [store.guard("SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE assigned_to=? AND status='open' UNION SELECT 1 FROM bookings WHERE lead_id=? AND status='confirmed')",staffId,staffId)] : []),
    store.stmt(`INSERT INTO staff VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,role=excluded.role,
      salt=CASE WHEN ? THEN excluded.salt ELSE staff.salt END,
      password=CASE WHEN ? THEN excluded.password ELSE staff.password END,active=excluded.active`,
      staffId,name,kind,salt,hash,Number(active),Number(Boolean(password)),Number(Boolean(password))),
    ...(password || !active ? [store.stmt('DELETE FROM sessions WHERE staff_id=?',staffId)] : []),
    bump(store),store.audit(actor.id,'update_staff',staffId),store.resetGuard()
  ]);
}
function sheetUrl(value) {
  if (!value) return null;
  requireThat(URL.canParse(value),400,'請提供 Google Apps Script 網頁應用程式網址');
  const url=new URL(value);
  requireThat(url.origin==='https://script.google.com' && /^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url.pathname) && !url.search && !url.hash,
    400,'請使用 script.google.com 的 Apps Script /exec 網址');
  return url.href;
}
async function sheetPull(env,store,month) {
  requireThat(monthPattern.test(month),400,'請選擇 YYYY-MM 月份');
  if (env.MODE==='mock' && env.MOCK_SHEETS) return env.MOCK_SHEETS(month);
  const {sheet_url}=await settings(store);
  requireThat(sheet_url && env.SHEETS_SECRET,503,'請先設定 Apps Script 網址和 Sheets 密鑰');
  const response=await fetch(sheet_url,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({month,secret:env.SHEETS_SECRET}),signal:AbortSignal.timeout(15_000)});
  requireThat(response.ok,502,'Apps Script 同步失敗（HTTP '+response.status+'）');
  const data=await response.json();
  requireThat(data.ok && data.month===month,502,clean(data.error,200) || 'Apps Script 回覆的月份或格式不正確');
  return data;
}
async function sync(env,store,actor,month,provided) {
  try {
    const data=provided ?? await sheetPull(env,store,month);
    requireThat(!data.source_error,400,clean(data.source_error,200) || 'Apps Script 無法讀取班表');
    return await importShifts(store,actor,month,data.rows,data.source_version);
  } catch (error) {
    await syncError(store,month,error);
    throw error;
  }
}
async function dashboard(env,store,actor,month) {
  const privileged=supervisor(actor);
  const own=privileged?'1':'(t.assigned_to=? OR r.staff_id=?)';
  const args=privileged?[]:[actor.id,actor.id];
  const [bookings,tasks,shifts,syncStatus,team,drafts,audit,config] = await Promise.all([
    privileged ? store.all(`SELECT b.id,pet,species,owner_name,checkin,checkout,room_id,b.status,lead_id,lead_reason,lead_locked,
      (b.status='confirmed' AND b.lead_locked=1
        AND EXISTS (SELECT 1 FROM tasks t WHERE t.booking_id=b.id AND t.status='open')
        AND NOT EXISTS (SELECT 1 FROM tasks t JOIN task_eligible_staff e ON e.task_id=t.id
          WHERE t.booking_id=b.id AND t.status='open' AND e.staff_id=b.lead_id AND (t.locked=0 OR t.assigned_to=e.staff_id))
      ) AS lock_conflict FROM bookings b ORDER BY checkin DESC,id`) : [],
    store.all(`SELECT t.*,b.pet,b.room_id,b.status AS booking_status,r.facts,r.staff_id AS recorder,
      (t.locked=1 AND t.status='open' AND NOT EXISTS (SELECT 1 FROM task_eligible_staff e
        WHERE e.task_id=t.id AND e.staff_id=t.assigned_to)) AS lock_conflict
      FROM tasks t JOIN bookings b ON b.id=t.booking_id LEFT JOIN records r ON r.task_id=t.id
      WHERE t.day LIKE ? AND `+own+' ORDER BY t.day,t.time,b.pet',month+'-%',...args),
    privileged ? store.all('SELECT * FROM shifts WHERE month=? ORDER BY day,start,staff_id',month) : [],
    privileged ? store.one('SELECT * FROM sync_status WHERE month=?',month) : null,
    privileged ? store.all('SELECT id,name,role,active FROM staff ORDER BY id') : [],
    store.all('SELECT d.*,b.pet,v.status AS delivery_status,v.error FROM drafts d JOIN bookings b ON b.id=d.booking_id LEFT JOIN deliveries v ON v.draft_id=d.id '+(privileged?'':'WHERE d.created_by=?')+' ORDER BY b.checkin DESC,d.day DESC',...(privileged?[]:[actor.id])),
    privileged?store.all('SELECT * FROM audit ORDER BY id DESC LIMIT 60'):[],
    actor.role==='owner'?settings(store):null
  ]);
  const handoffs=await store.all('SELECT h.*,t.day,t.time,b.pet,b.room_id,s.name AS author_name FROM handoffs h JOIN tasks t ON t.id=h.task_id JOIN bookings b ON b.id=t.booking_id JOIN staff s ON s.id=h.author WHERE t.day LIKE ? AND '+
    (privileged?'1':'EXISTS (SELECT 1 FROM tasks mine LEFT JOIN records r ON r.task_id=mine.id WHERE mine.booking_id=t.booking_id AND (mine.assigned_to=? OR r.staff_id=?))')+
    ' ORDER BY h.updated_at DESC',month+'-%',...args);
  for (const booking of bookings.filter(row => row.status==='pending')) booking.rooms=await availability(store,booking);
  return {actor,today:businessDate(env),mode:env.MODE==='mock'?'mock':'production',month,bookings,tasks,shifts,syncStatus,team,drafts,audit,config,handoffs};
}
function browserOrigin(req) {
  const origin=req.headers.get('Origin');
  requireThat(!origin || origin===new URL(req.url).origin,403,'請從同一個 PAWCARE 網址操作');
}
async function handle(req,env,store,log) {
  const url=new URL(req.url);
  const path=url.pathname;
  const method=req.method;
  let match;
  if (method==='GET' && (match=path.match(new RegExp('^/media/(pdf|photo)/'+uuid+'$')))) return servePublic(env,req,match[1],match[2]);
  if (method==='POST' && path==='/api/line/webhook') return webhook(env,store,req);
  if (method==='POST' && path==='/api/sheets/import') {
    log.actor='apps_script';
    requireThat(env.SHEETS_SECRET && same(req.headers.get('Authorization')||'','Bearer '+env.SHEETS_SECRET),401,'班表同步密鑰錯誤');
    const body=await readJson(req);
    Object.assign(log,{action:'import_shifts',subject:clean(body.month,10)});
    return json(await sync(env,store,log.actor,clean(body.month,10),body));
  }
  if (method!=='GET') browserOrigin(req);
  if (method==='POST' && path==='/api/login') return login(env,store,req);
  const actor=await authenticated(store,req);
  log.actor=actor.id;

  if (method==='POST' && path==='/api/logout') {
    await store.run('DELETE FROM sessions WHERE token=?',await digest(getToken(req)));
    return json({ok:true},200,{'Set-Cookie':cookie(env,'',0)});
  }
  if (method==='GET' && path==='/api/dashboard') {
    const month=url.searchParams.get('month') || businessDate(env).slice(0,7);
    requireThat(monthPattern.test(month),400,'請選擇有效月份');
    return json(await dashboard(env,store,actor,month));
  }
  if (env.MODE==='mock' && method==='POST' && path==='/api/mock/line') {
    manager(actor);
    const {text,lineId}=await readJson(req);
    const body=JSON.stringify({events:[{type:'message',source:{type:'user',userId:clean(lineId,40)||'preview-owner'},
      webhookEventId:id(),timestamp:now(),message:{type:'text',text:clean(text,1000)}}]});
    return webhook(env,store,new Request(req.url,{method:'POST',body,headers:{'X-Line-Signature':await signature(env.LINE_CHANNEL_SECRET,body)}}));
  }
  if (method==='PUT' && (match=path.match(/^\/api\/staff\/([A-Za-z0-9_-]{2,40})$/))) {
    Object.assign(log,{action:'update_staff',subject:match[1]});
    role(actor,'owner');
    await teamUpdate(store,actor,match[1],await readJson(req));
  } else if (method==='PUT' && path==='/api/settings') {
    Object.assign(log,{action:'update_settings',subject:'settings'});
    role(actor,'owner');
    const body=await readJson(req);
    await store.batch([store.stmt('UPDATE settings SET rules=?,sheet_url=? WHERE id=1',
      JSON.stringify(validRules(body.rules)),sheetUrl(clean(body.sheet_url,250))),
      bump(store),store.audit(actor.id,log.action,log.subject)]);
  } else if (method==='POST' && path==='/api/sheets/sync') {
    log.action='import_shifts';
    manager(actor);
    log.subject=clean((await readJson(req)).month,10);
    return json(await sync(env,store,actor.id,log.subject));
  } else if (method==='POST' && (match=path.match(new RegExp('^/api/bookings/'+uuid+'/confirm$')))) {
    Object.assign(log,{action:'confirm_booking',subject:match[1]});
    manager(actor);
    await confirmBooking(store,actor,match[1],clean((await readJson(req)).room_id,20));
  } else if (method==='PATCH' && (match=path.match(new RegExp('^/api/assignments/(task|lead)/'+uuid+'$')))) {
    Object.assign(log,{action:'change_'+match[1],subject:match[2]});
    manager(actor);
    await changeAssignment(store,actor.id,match[1],match[2],await readJson(req));
  } else if (method==='POST' && (match=path.match(new RegExp('^/api/tasks/'+uuid+'/(photos|record|handoff)$')))) {
    if (match[2]==='photos') return json(await uploadPhoto(env,store,req,actor,match[1]),201);
    const body=await readJson(req);
    if (match[2]==='handoff') await saveHandoff(store,actor,match[1],body);
    else await saveRecord(store,actor,match[1],body);
  } else if (method==='GET' && (match=path.match(new RegExp('^/api/photos/'+uuid+'$')))) {
    return getStaffPhoto(env,store,actor,match[1]);
  } else if (method==='POST' && (match=path.match(new RegExp('^/api/bookings/'+uuid+'/draft/(daily|confirmation|checkout)(/preview)?$')))) {
    return json(await bookingDraft(store,actor,match[1],match[2],await readJson(req),Boolean(match[3])));
  } else if (method==='POST' && (match=path.match(new RegExp('^/api/drafts/'+uuid+'/(approve|send)$')))) {
    Object.assign(log,{action:match[2],subject:match[1]});
    manager(actor);
    if (match[2]==='approve') return json(await approve(env,store,req,actor,match[1],(await readJson(req)).version));
    return json(await send(env,store,req,actor,match[1]));
  } else {
    throw new Problem(404,'找不到 API');
  }
  return json({ok:true});
}
export default {
  async fetch(req,env) {
    const store=Object.assign(database(env.DB),{env});
    const log={actor:'anonymous',action:null,subject:''};
    try { return await handle(req,env,store,log); }
    catch (error) {
      if (log.action) {
        try { await store.batch([store.audit(log.actor,log.action,log.subject,error instanceof Problem ? 'failed: '+error.message : 'failed: internal')]); }
        catch (auditError) { console.error('Audit persistence error',auditError.constructor.name); }
      }
      if (error instanceof Problem) return json({error:error.message},error.status);
      console.error('Pawmate request failed',error);
      return json({error:'伺服器處理失敗，請稍後重試'},500);
    }
  }
};
