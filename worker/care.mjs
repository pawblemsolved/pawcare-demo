import {bookingText, careText, businessDate, validDate} from './domain.mjs';
import {clean, id, isConflict, json, now, Problem, readBytes, requireThat, same, signature, supervisor} from './store.mjs';
import {bump} from './schedule.mjs';
import {lineRequest} from './line.mjs';
import {makePdf} from './pdf.mjs';
import {careOrder} from './ai.mjs';

const MAX_PHOTO=1_000_000;
const sevenDays=7*86400_000;
const retryWindow=23*3600_000;

export async function allowedTask(store,actor,taskId,writable=false) {
  const task=await store.one('SELECT t.*, r.staff_id as recorder FROM tasks t LEFT JOIN records r ON r.task_id=t.id WHERE t.id=?',taskId);
  requireThat(task,404,'找不到照護工作');
  requireThat(supervisor(actor) || task.assigned_to===actor.id || (!writable && task.recorder===actor.id),403,'這筆工作未分派給你');
  if (writable) requireThat(task.status==='open',409,'這筆工作已完成');
  return task;
}
async function taskWrite(store, actor, taskId, changes) {
  try {
    await store.batch([store.guard("SELECT 1 FROM tasks WHERE id=? AND status='open' AND (assigned_to=? OR ?=1)",
      taskId,actor.id,Number(supervisor(actor))),...changes,store.resetGuard()]);
  } catch (error) {
    if (isConflict(error)) throw new Problem(409,'工作已完成或改派，請更新工作列表');
    throw error;
  }
}
export async function uploadPhoto(env,store,req,actor,taskId) {
  await allowedTask(store,actor,taskId,true);
  const bytes=await readBytes(req,MAX_PHOTO);
  const mime=req.headers.get('content-type');
  const jpeg=bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
  const png=[137,80,78,71,13,10,26,10].every((byte,i) => bytes[i]===byte);
  requireThat((mime==='image/jpeg' && jpeg) || (mime==='image/png' && png),400,'請上傳 JPEG 或 PNG 照片');
  const photoId=id();
  await env.MEDIA.put('photos/'+photoId,bytes,{httpMetadata:{contentType:mime}});
  try {
    await taskWrite(store,actor,taskId,[store.guard('SELECT 1 WHERE (SELECT COUNT(*) FROM photos WHERE task_id=?)<4',taskId),
      store.stmt('INSERT INTO photos VALUES (?,?,?,?)',photoId,taskId,actor.id,mime)]);
  } catch (error) {
    await env.MEDIA.delete('photos/'+photoId);
    throw error;
  }
  return {id:photoId};
}
export async function saveRecord(store,actor,taskId,body) {
  const task=await allowedTask(store,actor,taskId);
  const labels=['進食','飲水','排尿','排便','精神','用藥','備註'];
  const facts=Object.fromEntries(labels.map(label => [label,clean(body.facts?.[label],500)]).filter(([,value]) => value));
  requireThat(Object.keys(facts).length,400,'請填寫至少一項照護事實');
  const saved=JSON.stringify(facts);
  if (task.status==='done') {
    const record=await store.one('SELECT * FROM records WHERE task_id=?',taskId);
    requireThat(record?.staff_id===actor.id && record.facts===saved,409,'照護紀錄已提交');
    return;
  }
  await taskWrite(store,actor,taskId,[
    store.stmt('INSERT INTO records VALUES (?,?,?,?)',taskId,actor.id,saved,now()),
    store.stmt("UPDATE tasks SET status='done' WHERE id=?",taskId),bump(store),
    store.audit(actor.id,'record_care',taskId)
  ]);
}
export async function saveHandoff(store,actor,taskId,body) {
  const task=await allowedTask(store,actor,taskId);
  requireThat(task.status==='done',409,'請先完成照護紀錄再交班');
  const note=clean(body.note,500);
  requireThat(note,400,'請填寫交班備註');
  try {
    await store.batch([
      store.guard("SELECT 1 FROM bookings WHERE id=? AND status='confirmed'",task.booking_id),
      store.stmt('INSERT INTO handoffs VALUES (?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET author=excluded.author,note=excluded.note,updated_at=excluded.updated_at',
        taskId,actor.id,note,now()),
      store.audit(actor.id,'handoff',taskId),store.resetGuard()
    ]);
  } catch (error) {
    if (isConflict(error)) throw new Problem(409,'住宿已退房');
    throw error;
  }
}
export async function bookingDraft(store,actor,bookingId,kind,body,preview=false) {
  const booking=await store.one('SELECT * FROM bookings WHERE id=?',bookingId);
  requireThat(booking,404,'找不到住宿');
  requireThat(booking.status!=='pending',409,'請先確認預約');
  requireThat(kind==='daily' || supervisor(actor),403,'只有店長可以建立住宿文件');
  const day=kind==='daily' ? clean(body.day,10) : '';
  const selected=body.photos ?? [];
  if (kind==='daily') {
    requireThat(validDate(day) && day>=booking.checkin && day<booking.checkout,400,'請指定住宿中的照護日期');
    if (!supervisor(actor)) requireThat(await store.one(
      'SELECT 1 FROM tasks t JOIN records r ON r.task_id=t.id WHERE t.booking_id=? AND t.day=? AND r.staff_id=?',
      bookingId,day,actor.id),403,'請先提交你負責的當日照護紀錄');
  }
  requireThat(Array.isArray(selected) && selected.length<=4 && selected.every(photo => typeof photo==='string' && photo.length===36) &&
    new Set(selected).size===selected.length && (kind==='daily' || !selected.length),400,'最多可選取 4 張當日照片');
  const records=kind==='confirmation' ? [] : await store.all(
    "SELECT t.day,t.time,r.facts FROM tasks t JOIN records r ON r.task_id=t.id WHERE t.booking_id=? AND (?='' OR t.day=?) ORDER BY t.day,t.time",bookingId,day,day);
  requireThat(kind==='confirmation' || records.length,409,'這段期間尚未提交照護紀錄');
  const photos=kind==='daily' ? await store.all(
    'SELECT p.id,t.time FROM photos p JOIN tasks t ON t.id=p.task_id JOIN records r ON r.task_id=t.id WHERE t.booking_id=? AND t.day=? ORDER BY t.time,p.id',bookingId,day) : [];
  requireThat(selected.every(photo => photos.some(available => photo===available.id)),400,'照片必須來自此住宿的當日照護紀錄');
  const message=kind==='confirmation'?bookingText(booking):
    careText(booking,records,kind,day,await careOrder(store.env,kind,records));
  if (preview) return {message,photos};
  const existing=await store.one('SELECT * FROM drafts WHERE booking_id=? AND kind=? AND day=?',bookingId,kind,day);
  if (existing && existing.status!=='submitted') {
    requireThat(existing.message===message && existing.photos===JSON.stringify(selected),409,'該草稿已核准，內容已鎖定');
    return existing;
  }
  if (kind==='checkout') {
    requireThat(booking.checkout<=businessDate(store.env),409,'退房日期尚未到');
    requireThat(!await store.one("SELECT 1 FROM tasks WHERE booking_id=? AND status='open' LIMIT 1",bookingId),
      409,'請先完成所有照護工作再辦理退房');
  }
  const draftId=existing?.id || id();
  try {
    const steps=[
      store.guard("SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drafts WHERE booking_id=? AND kind=? AND day=? AND status<>'submitted')",bookingId,kind,day),
      store.stmt('INSERT INTO drafts(id,booking_id,kind,day,message,photos,created_by) VALUES (?,?,?,?,?,?,?) ON CONFLICT(booking_id,kind,day) DO UPDATE SET message=excluded.message,photos=excluded.photos,created_by=excluded.created_by,version=version+1',
        draftId,bookingId,kind,day,message,JSON.stringify(selected),actor.id),
      store.audit(actor.id,'submit_'+kind,bookingId)
    ];
    if (kind==='checkout') {
      steps.push(store.guard("SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE booking_id=? AND status='open')",bookingId),
        store.stmt("UPDATE bookings SET status='checked_out' WHERE id=? AND status='confirmed'",bookingId),
        store.audit(actor.id,'check_out',bookingId),bump(store));
    }
    await store.batch([...steps,store.resetGuard()]);
  } catch (error) {
    if (isConflict(error)) throw new Problem(409,'草稿已由其他人核准，請重新整理');
    throw error;
  }
  return store.one('SELECT * FROM drafts WHERE booking_id=? AND kind=? AND day=?',bookingId,kind,day);
}
const mediaKey=(kind,key) => (kind==='pdf'?'documents/':'photos/')+key;
function publicBase(env,req) {
  const base=env.PUBLIC_BASE_URL || (env.MODE==='mock' ? new URL(req.url).origin : '');
  const validBase=URL.canParse(base) && (env.MODE==='mock' || new URL(base).protocol==='https:');
  requireThat(validBase && env.MEDIA_SIGNING_SECRET,503,'請設定文件公開網址與簽章密鑰');
  return base;
}
async function publicLink(env,req,kind,key,expires) {
  const url=new URL('/media/'+kind+'/'+key,publicBase(env,req));
  url.searchParams.set('expires',expires);
  url.searchParams.set('signature',await signature(env.MEDIA_SIGNING_SECRET,[kind,key,expires].join('/')));
  return url.href;
}
export async function servePublic(env,req,kind,key) {
  const token=new URL(req.url).searchParams;
  const expires=Number(token.get('expires'));
  requireThat(env.MEDIA_SIGNING_SECRET && Number.isSafeInteger(expires) && expires>now() &&
    same(await signature(env.MEDIA_SIGNING_SECRET,[kind,key,expires].join('/')),token.get('signature') || ''),403,'連結無效或已到期');
  return mediaResponse(env,kind,key);
}
export async function mediaResponse(env,kind,key) {
  const file=await env.MEDIA.get(mediaKey(kind,key));
  requireThat(file,404,'找不到檔案');
  return new Response(file.body,{headers:{
    'Content-Type':kind==='pdf'?'application/pdf':file.httpMetadata.contentType,
    ...(kind==='pdf'?{'Content-Disposition':'attachment; filename="PAWCARE-'+key+'.pdf"'}:{}),
    'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'
  }});
}
const deliveryRow=(store,draftId) => store.one('SELECT d.*,v.retry_key,v.first_attempt_at,v.status AS delivery_status,v.error,v.payload,b.line_id FROM drafts d JOIN bookings b ON b.id=d.booking_id LEFT JOIN deliveries v ON v.draft_id=d.id WHERE d.id=?',draftId);
export async function approve(env,store,req,actor,draftId,version) {
  const draft=await deliveryRow(store,draftId);
  requireThat(draft,404,'找不到草稿');
  requireThat(Number.isInteger(version) && version===draft.version,409,'草稿內容已有更新，請重新檢視後核准');
  if (draft.retry_key) return {status:draft.status};
  const approvedAt=now();
  if (draft.kind==='daily') {
    requireThat([...draft.message].length<=5000,409,'日報超過 LINE 字數上限，請由店長檢查照護紀錄');
  }
  if (draft.kind!=='daily' || JSON.parse(draft.photos).length) publicBase(env,req);
  try {
    await store.batch([
      store.guard("SELECT 1 FROM drafts WHERE id=? AND status='submitted' AND version=?",draftId,version),
      store.stmt('INSERT INTO deliveries(draft_id,retry_key,approved_at,approved_by,payload) VALUES (?,?,?,?,?)',
        draftId,id(),approvedAt,actor.id,JSON.stringify({to:draft.line_id})),
      store.stmt("UPDATE drafts SET status='approved' WHERE id=?",draftId),store.audit(actor.id,'approve',draftId),store.resetGuard()
    ]);
  } catch (error) {
    if (!isConflict(error)) throw error;
    const current=await deliveryRow(store,draftId);
    if (current.retry_key && current.version===version) return {status:current.status};
    throw new Problem(409,'草稿內容已有更新，請重新預覽後核准');
  }
  return {status:'approved'};
}
async function firstPayload(env,req,draft,expires) {
  const to=JSON.parse(draft.payload).to;
  if (draft.kind!=='daily') {
    const link=await publicLink(env,req,'pdf',draft.id,expires);
    const title=draft.kind==='confirmation'?'預約確認單':'退房照護摘要';
    return {to,messages:[{type:'text',text:'PAWCARE｜'+title+'\n下載連結（7 天內有效）\n'+link}]};
  }
  const photos=await Promise.all(JSON.parse(draft.photos).map(async photoId=>{
    const link=await publicLink(env,req,'photo',photoId,expires);
    return {type:'image',originalContentUrl:link,previewImageUrl:link};
  }));
  return {to,messages:[{type:'text',text:draft.message},...photos]};
}
async function checkRetryWindow(store,draft) {
  if (draft.delivery_status!=='uncertain' && (draft.first_attempt_at===null || draft.first_attempt_at+retryWindow>now())) return false;
  await store.run("UPDATE deliveries SET status='uncertain',error=? WHERE draft_id=? AND status='pending'",
    '發送結果未知，已超過安全重試期限',draft.id);
  if ((await deliveryRow(store,draft.id)).delivery_status==='sent') return true;
  throw new Problem(409,'已超過安全重試期限，請在 LINE 端確認是否已發送');
}
export async function send(env,store,req,actor,draftId) {
  let draft=await deliveryRow(store,draftId);
  requireThat(draft,404,'找不到草稿');
  requireThat(draft.retry_key,409,'需要店長核准後才能發送');
  if (draft.delivery_status==='sent' || await checkRetryWindow(store,draft)) return {status:'sent'};
  try {
    if (env.MODE!=='mock') requireThat(env.LINE_ACCESS_TOKEN,503,'尚未設定 LINE Token');
    if (draft.kind!=='daily') await env.MEDIA.put(mediaKey('pdf',draftId),makePdf(draft.message),{httpMetadata:{contentType:'application/pdf'}});
    if (draft.first_attempt_at===null) {
      const attemptedAt=now();
      const payload=await firstPayload(env,req,draft,attemptedAt+sevenDays);
      await store.run(`UPDATE deliveries SET first_attempt_at=?,payload=?,error=NULL
        WHERE draft_id=? AND status='pending' AND first_attempt_at IS NULL`,attemptedAt,JSON.stringify(payload),draftId);
      draft=await deliveryRow(store,draftId);
    }
    if (draft.delivery_status==='sent' || await checkRetryWindow(store,draft)) return {status:'sent'};
    const payload=JSON.parse(draft.payload);
    if (env.MODE==='mock') {
      await store.run('INSERT OR IGNORE INTO mock_outbox VALUES (?,?,?)',draft.retry_key,payload.to,JSON.stringify(payload.messages));
      // Simulates LINE accepting a push before the caller loses its response.
      if (env.MOCK_FAIL_ONCE==='1' && !(await store.one('SELECT error FROM deliveries WHERE draft_id=?',draftId)).error) {
        throw new Problem(502,'模擬 LINE 已接收但連線中斷');
      }
    } else {
      const response=await lineRequest(env,'push',payload,draft.retry_key);
      requireThat(response.ok || (response.status===409 && response.headers.has('x-line-accepted-request-id')),
        502,'LINE 發送失敗（HTTP '+response.status+'）');
    }
  } catch (error) {
    if (error instanceof Problem && error.status===409) throw error;
    const message=error instanceof Problem ? error.message : '發送連線中斷，請在安全期限內用原核准重試';
    await store.run("UPDATE deliveries SET error=? WHERE draft_id=? AND status='pending'",message,draftId);
    if ((await deliveryRow(store,draftId)).delivery_status==='sent') return {status:'sent'};
    throw new Problem(502,message);
  }
  await store.batch([
    store.stmt("UPDATE deliveries SET status='sent',error=NULL WHERE draft_id=? AND status<>'sent'",draftId),
    store.stmt("INSERT INTO audit(actor,action,subject,at,result) SELECT ?,'send',?,?,'accepted' WHERE changes()=1",
      actor.id,draftId,now()),
    store.stmt("UPDATE drafts SET status='sent' WHERE id=?",draftId),
  ]);
  return {status:'sent'};
}
export async function getStaffPhoto(env,store,actor,photoId) {
  const photo=await store.one('SELECT * FROM photos WHERE id=?',photoId);
  requireThat(photo,404,'找不到照片');
  if (!supervisor(actor)) {
    const allowed=await store.one(
      'SELECT 1 FROM tasks mine JOIN tasks photographed ON photographed.id=? JOIN records r ON r.task_id=mine.id WHERE mine.booking_id=photographed.booking_id AND mine.day=photographed.day AND r.staff_id=?',
      photo.task_id,actor.id);
    if (!allowed) await allowedTask(store,actor,photo.task_id);
  }
  return mediaResponse(env,'photo',photoId);
}
