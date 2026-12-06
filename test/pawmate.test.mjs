import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {test} from 'node:test';
import {accounts,localRuntime} from '../scripts/local-runtime.mjs';
import {signature} from '../worker/store.mjs';

const origin='http://127.0.0.1:4173';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aAXQAAAAASUVORK5CYII=','base64');

function web(runtime) {
  async function call(path,{method='GET',body,cookie,headers={}}={}) {
    const options={method,headers:new Headers(headers)};
    if (cookie) options.headers.set('Cookie',cookie);
    if (body!==undefined) {
      options.body=Buffer.isBuffer(body)?body:JSON.stringify(body);
      if (!options.headers.has('Content-Type')) options.headers.set('Content-Type','application/json');
    }
    const res=await runtime.fetch(new Request(new URL(path,origin),options));
    const result=res.headers.get('Content-Type')?.includes('application/json')?await res.json():Buffer.from(await res.arrayBuffer());
    return {status:res.status,result,headers:res.headers};
  }
  async function request(path,options={},status=200) {
    const response=await call(path,options);
    assert.equal(response.status,status,JSON.stringify(response.result));
    return response;
  }
  async function login(staffId) {
    const account=accounts.find(row=>row.id===staffId);
    const response=await request('/api/login',{method:'POST',body:{id:staffId,password:account.password}});
    const cookie=response.headers.get('Set-Cookie').split(';')[0];
    return async (path,method='GET',body,status=200,headers) => (await request(path,{cookie,method,body,headers},status)).result;
  }
  async function line(text,eventId,lineId='line-customer-1',status=200,valid=true,timestamp=Date.now()) {
    const body={events:[{type:'message',source:{type:'user',userId:lineId},
      webhookEventId:eventId,timestamp,message:{type:'text',text}}]};
    const signed=await signature(runtime.env.LINE_CHANNEL_SECRET,JSON.stringify(body));
    return (await request('/api/line/webhook',{method:'POST',body,headers:{'X-Line-Signature':valid?signed:'wrong'}},status)).result;
  }
  return {request,login,line,call};
}
const dash='/api/dashboard?month=2026-12';
const asBooking=(booking,tail)=>'/api/bookings/'+booking.id+'/'+tail;
const asTask=(task,tail)=>'/api/tasks/'+task.id+'/'+tail;
const approve=(manager,draft,status)=>manager('/api/drafts/'+draft.id+'/approve','POST',{version:draft.version},status);
const send=(manager,draft,status)=>manager('/api/drafts/'+draft.id+'/send','POST',{},status);
const sheet='/api/sheets/sync';
const month='2026-12';
const shift=(staff_id,day='2026-12-06')=>({staff_id,day,start:'08:00',end:'20:00',qualifications:['basic']});
const snapshot=(source_version,rows)=>({month,source_version,rows});
async function confirmedStay(manager,line) {
  await line('我要預約，毛孩：果果，種類：狗，飼主：陳小姐，入住：2026-12-06，退房：2026-12-07','booking-1');
  const {bookings:[booking]}=await manager(dash);
  await manager(asBooking(booking,'confirm'),'POST',{room_id:'D01'});
  return booking;
}

test('改密碼會撤銷既有工作階段，並阻止使用舊憑證的進行中登入',async t=>{
  const runtime=await localRuntime();
  const {login,call}=web(runtime);
  const owner=await login('owner');
  const existing=await login('amy');
  const db=runtime.env.DB;
  const prepare=db.prepare;
  let pause=true,readOld,releaseLogin;
  const read=new Promise(resolve=>{readOld=resolve;});
  const released=new Promise(resolve=>{releaseLogin=resolve;});
  t.mock.method(db,'prepare',sql=>{
    const stmt=prepare(sql);
    if (sql!=='SELECT * FROM staff WHERE id=?') return stmt;
    return {...stmt,bind:(...args)=>{
      const bound=stmt.bind(...args);
      if (!pause || args[0]!=='amy') return bound;
      pause=false;
      return {...bound,first:async()=>{
        const row=await bound.first();
        readOld();
        await released;
        return row;
      }};
    }};
  });
  const oldLogin=call('/api/login',{method:'POST',body:{id:'amy',password:accounts.find(row=>row.id==='amy').password}});
  await read;
  const newPassword='local-replacement-password';
  try {
    await owner('/api/staff/amy','PUT',{name:'Amy',role:'staff',password:newPassword});
    await existing(dash,'GET',undefined,401);
  } finally {
    releaseLogin();
  }
  const denied=await oldLogin;
  assert.equal(denied.status,401);
  assert.equal(denied.headers.get('Set-Cookie'),null);
  const fresh=await call('/api/login',{method:'POST',body:{id:'amy',password:newPassword}});
  assert.equal(fresh.status,200);
  runtime.db.close();
});

test('核准後延遲首次發送會建立新期限，重試保留同一鍵與內容',async t=>{
  const runtime=await localRuntime(':memory:',{MOCK_TODAY:'2026-12-06'});
  const {login,line}=web(runtime);
  const manager=await login('manager');
  const booking=await confirmedStay(manager,line);
  const draft=await manager(asBooking(booking,'draft/confirmation'),'POST',{});
  await approve(manager,draft);
  runtime.db.prepare('UPDATE deliveries SET approved_at=? WHERE draft_id=?').run(Date.now()-8*86400_000,draft.id);
  runtime.env.MODE='production';
  runtime.env.PUBLIC_BASE_URL='https://preview.example.test';
  runtime.env.LINE_ACCESS_TOKEN='mock-only';
  const calls=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,'https://api.line.me/v2/bot/message/push');
    calls.push({key:options.headers['X-Line-Retry-Key'],body:options.body});
    if (calls.length===1) throw new Error('mock accepted, response lost');
    return new Response(null,{status:409,headers:{'x-line-accepted-request-id':'mock-accepted'}});
  });
  await send(manager,draft,502);
  const saved=runtime.db.prepare('SELECT approved_at,first_attempt_at,payload FROM deliveries WHERE draft_id=?').get(draft.id);
  assert.ok(saved.first_attempt_at>saved.approved_at+7*86400_000);
  const link=new URL(JSON.parse(saved.payload).messages[0].text.split('\n').at(-1));
  assert.equal(+link.searchParams.get('expires'),saved.first_attempt_at+7*86400_000);
  await send(manager,draft);
  await send(manager,draft);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0],calls[1]);

  const expired=crypto.randomUUID();
  runtime.db.prepare("INSERT INTO drafts(id,booking_id,kind,day,message,photos,created_by) VALUES (?,?,'checkout','','test','[]','manager')").run(expired,booking.id);
  const other={id:expired,version:1};
  await approve(manager,other);
  runtime.db.prepare('UPDATE deliveries SET first_attempt_at=? WHERE draft_id=?').run(Date.now()-24*3600_000,expired);
  await send(manager,other,409);
  assert.equal(runtime.db.prepare('SELECT status FROM deliveries WHERE draft_id=?').get(expired).status,'uncertain');
  assert.equal(calls.length,2);
  runtime.db.close();
});

test('延遲抵達的舊 LINE 業務事件保留較新的日期，重送不重複建單',async ()=>{
  const runtime=await localRuntime(':memory:',{MOCK_TODAY:'2026-12-06'});
  const {login,line}=web(runtime);
  const manager=await login('manager');
  const customer='mock-line';
  const event=(message,id,timestamp)=>line(message,id,customer,200,true,timestamp);
  await event('我要預約，毛孩：小米，種類：貓，飼主：王小明','start',100);
  await event('入住：2026-12-09','correction',300);
  const late=await event('入住：2026-12-07','late-original',200);
  assert.deepEqual(late.results,[]);
  await event('退房：2026-12-10','completion',400);
  const replay=await event('退房：2026-12-10','completion',400);
  assert.equal(replay.results[0].duplicate,true);
  const {bookings}=await manager(dash);
  assert.equal(bookings.length,1);
  assert.equal(bookings[0].checkin,'2026-12-09');
  runtime.db.close();
});

test('班表保留鎖定指派，提示班次衝突，解鎖時只重排失效的指派',async ()=>{
  const runtime=await localRuntime(':memory:',{MOCK_TODAY:'2026-12-06'});
  const {login,line,request}=web(runtime);
  const manager=await login('manager');
  const headers={Authorization:'Bearer '+runtime.env.SHEETS_SECRET};
  const push=(version,rows)=>request('/api/sheets/import',{method:'POST',headers,body:snapshot(version,rows)});
  await push(1,[shift('amy')]);
  const booking=await confirmedStay(manager,line);
  const {tasks:[task,other]}=await manager(dash);
  const leadUrl='/api/assignments/lead/'+booking.id;
  const taskUrl='/api/assignments/task/'+task.id;
  await manager(leadUrl,'PATCH',{locked:true});
  await manager(taskUrl,'PATCH',{locked:true});
  await push(2,[shift('bo')]);
  let board=await manager(dash);
  assert.equal(board.bookings[0].lead_id,'amy');
  assert.equal(board.bookings[0].lock_conflict,1);
  assert.equal(board.tasks[0].assigned_to,'amy');
  assert.equal(board.tasks[0].lock_conflict,1);
  assert.equal(board.tasks[1].assigned_to,'bo');
  const untouched=board.tasks[1].reason;
  await manager(taskUrl,'PATCH',{locked:false});
  await manager(leadUrl,'PATCH',{locked:false});
  board=await manager(dash);
  assert.equal(board.tasks[0].assigned_to,'bo');
  assert.equal(board.tasks[0].lock_conflict,0);
  assert.equal(board.bookings[0].lead_id,'bo');
  assert.equal(board.bookings[0].lock_conflict,0);
  assert.equal(board.tasks[1].reason,untouched);
  assert.equal(board.tasks[1].id,other.id);
  await manager(taskUrl,'PATCH',{locked:true});
  await push(3,[]);
  await manager(taskUrl,'PATCH',{locked:false});
  board=await manager(dash);
  assert.equal(board.tasks[0].assigned_to,null);
  assert.match(board.tasks[0].reason,/待處理/);
  runtime.db.close();
});

test('延遲回傳的手動班表不可覆蓋較新的定時同步或觸發重排',async ()=>{
  let notify,release;
  const waiting=new Promise(resolve=>{notify=resolve;});
  const delayed=new Promise(resolve=>{release=resolve;});
  const runtime=await localRuntime(':memory:',{MOCK_TODAY:'2026-12-06',
    MOCK_SHEETS:async()=>{notify(); await delayed; return snapshot(1,[shift('amy')]);}});
  const {login,line,request}=web(runtime);
  const manager=await login('manager');
  await confirmedStay(manager,line);
  const headers={Authorization:'Bearer '+runtime.env.SHEETS_SECRET};
  const manual=manager(sheet,'POST',{month});
  await waiting;
  try {
    await request('/api/sheets/import',{method:'POST',headers,body:snapshot(2,[shift('bo')])});
  } finally {
    release();
  }
  assert.equal((await manual).ignored,true);
  const duplicate=await request('/api/sheets/import',{method:'POST',headers,body:snapshot(2,[shift('amy')])});
  assert.equal(duplicate.result.ignored,true);
  const board=await manager(dash);
  assert.equal(board.syncStatus.source_version,2);
  assert.deepEqual(board.shifts.map(row=>row.staff_id),['bo']);
  assert.ok(board.tasks.every(task=>task.assigned_to==='bo'));
  assert.equal(board.audit.filter(entry=>entry.action==='import_shifts').length,1);
  runtime.db.close();
});

test('跨日住宿從 LINE 預約到圖文日報及兩份文件，含權限、重送、班表重排',async () => {
  const runtime=await localRuntime(':memory:',{MOCK_TODAY:'2026-12-06',MOCK_FAIL_ONCE:'1'});
  const {request,login,line}=web(runtime);
  const [owner,manager,amy,bo]=await Promise.all(['owner','manager','amy','bo'].map(login));
  await request(dash,{},401);
  await manager('/api/settings','PUT',{rules:{slots:[{time:'09:00',qualification:'basic'}]}},403);
  await owner('/api/staff/temp','PUT',{name:'Temp',role:'staff',password:'strong-temp-password'});
  await request('/api/login',{method:'POST',body:{id:'owner',password:accounts[0].password},headers:{Origin:'http://other.test'}},403);

  await line('我要預約','forged','line-customer-1',401,false);
  const started=await line('我要預約','evt-1');
  assert.match(started.results[0].reply,/毛孩姓名/);
  const missing=await line('毛孩：小米，種類：貓，入住：2026-12-06，退房：2026-12-08','evt-2');
  assert.match(missing.results[0].reply,/飼主姓名/);
  const booked=await line('王小明','evt-3');
  assert.match(booked.results[0].reply,/將由店長確認/);
  const replay=await line('王小明','evt-3');
  assert.equal(replay.results[0].duplicate,true);

  let board=await manager(dash);
  assert.equal(board.bookings.length,1);
  const booking=board.bookings[0];
  assert.equal(booking.pet,'小米');
  assert.deepEqual(booking.rooms.map(room=>room.id),['C01','C02']);
  await amy(asBooking(booking,'confirm'),'POST',{room_id:'C01'},403);
  await manager(asBooking(booking,'confirm'),'POST',{room_id:'C01'});
  await manager(asBooking(booking,'confirm'),'POST',{room_id:'C01'});
  const document=await manager(asBooking(booking,'draft/confirmation'),'POST',{});
  await send(manager,document,409);
  await approve(manager,document);
  await send(manager,document,502);
  await send(manager,document);

  await line('我要預約，毛孩：芝麻，種類：貓，飼主：張小姐，入住：2026-12-07，退房：2026-12-09','other','line-customer-2');
  board=await manager(dash);
  const conflict=board.bookings.find(row=>row.pet==='芝麻');
  assert.deepEqual(conflict.rooms.map(room=>room.id),['C02']);
  await manager(asBooking(conflict,'confirm'),'POST',{room_id:'C01'},409);
  assert.equal(board.tasks.length,4);
  assert.ok(board.tasks.every(task=>!task.assigned_to && /待處理/.test(task.reason)));
  assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM room_nights').get().n,2);

  const synced=await manager(sheet,'POST',{month});
  assert.ok(synced.rows>4);
  board=await manager(dash);
  assert.ok(board.syncStatus.imported_at);
  const assigned=board.bookings.find(row=>row.id===booking.id);
  assert.equal(assigned.lead_id,'amy');
  assert.match(assigned.lead_reason,/覆蓋/);
  const locked=board.tasks[0];
  const move=board.tasks[1];
  assert.equal(locked.assigned_to,'amy');
  assert.equal(move.assigned_to,'bo');
  await manager('/api/assignments/lead/'+booking.id,'PATCH',{locked:true});
  await manager('/api/assignments/task/'+locked.id,'PATCH',{locked:true});
  await bo(asTask(locked,'photos'),'POST',png,403,{'Content-Type':'image/png'});
  await amy(asTask(locked,'photos'),'POST',Buffer.from('imposter'),400,{'Content-Type':'image/png'});
  await amy(asTask(locked,'record'),'POST',{facts:{進食:'完成早餐',飲水:'已觀察飲水'}});
  await amy(asTask(locked,'record'),'POST',{facts:{進食:'完成早餐',飲水:'已觀察飲水'}});
  await amy(asTask(locked,'handoff'),'POST',{note:'晚班請留意飲水情況'});
  await bo(asTask(locked,'handoff'),'POST',{note:'其他人不能改寫這筆交班'},403);
  assert.equal((await bo(dash)).handoffs[0].note,'晚班請留意飲水情況');
  const secondDay=board.tasks[2];
  await manager('/api/assignments/task/'+secondDay.id,'PATCH',{locked:true});

  const importUrl='/api/sheets/import';
  const authorization={Authorization:'Bearer '+runtime.env.SHEETS_SECRET};
  const shifts=board.shifts.filter(row=>row.staff_id==='amy').map(row=>({...row,qualifications:JSON.parse(row.qualifications)}));
  await request(importUrl,{method:'POST',body:{month,rows:[]}},401);
  const sourceVersion=board.syncStatus.source_version+1;
  await request(importUrl,{method:'POST',headers:authorization,body:{month,source_version:sourceVersion,rows:[{...shifts[0],staff_id:'unknown'}]}},400);
  const failed=(await manager(dash)).syncStatus;
  assert.ok(failed.imported_at);
  assert.match(failed.error,/未知員工/);
  await request(importUrl,{method:'POST',headers:authorization,body:{month,source_version:sourceVersion,rows:shifts.filter(row=>row.day!=='2026-12-07')}});
  board=await manager(dash);
  assert.equal(board.syncStatus.error,null);
  assert.equal(board.tasks.find(t=>t.id===locked.id).assigned_to,'amy');
  assert.equal(board.tasks.find(t=>t.id===locked.id).status,'done');
  assert.equal(board.tasks.find(t=>t.id===secondDay.id).assigned_to,secondDay.assigned_to);
  assert.equal(board.tasks.find(t=>t.id===secondDay.id).locked,1);
  assert.equal(board.tasks.find(t=>t.id===move.id).assigned_to,'amy');
  const unfilled=board.tasks[3];
  assert.equal(unfilled.assigned_to,null);
  await manager('/api/assignments/task/'+unfilled.id,'PATCH',{staff_id:'bo',reason:'Bo 支援晚班'});
  assert.match((await manager(dash)).tasks.find(t=>t.id===unfilled.id).reason,/Bo 支援晚班/);

  const photo=await amy(asTask(move,'photos'),'POST',png,201,{'Content-Type':'image/png'});
  await amy(asTask(move,'record'),'POST',{facts:{備註:'晚間梳毛，精神穩定'}});
  const preview=await amy(asBooking(booking,'draft/daily/preview'),'POST',{day:'2026-12-06'});
  assert.match(preview.message,/完成早餐/);
  assert.match(preview.message,/晚間梳毛/);
  assert.doesNotMatch(preview.message,/晚班請留意飲水情況/);
  assert.deepEqual(preview.photos.map(item=>item.id),[photo.id]);
  const earlier=await amy(asBooking(booking,'draft/daily'),'POST',{day:'2026-12-06',photos:[]});
  const draft=await amy(asBooking(booking,'draft/daily'),'POST',{day:'2026-12-06',photos:[photo.id]});
  await approve(manager,earlier,409);
  await amy('/api/drafts/'+draft.id+'/approve','POST',{},403);
  await amy('/api/drafts/'+draft.id+'/send','POST',{},403);
  await approve(manager,draft);
  await approve(manager,draft);
  await send(manager,draft,502);
  await Promise.all([send(manager,draft),send(manager,draft)]);
  assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM mock_outbox').get().n,2);
  const dailyOut=runtime.db.prepare("SELECT * FROM mock_outbox WHERE messages LIKE '%梳毛%'").get();
  assert.equal(dailyOut.target,'line-customer-1');
  const image=JSON.parse(dailyOut.messages)[1];
  assert.equal(image.type,'image');
  assert.deepEqual((await request(image.originalContentUrl)).result,png);
  await request(image.originalContentUrl.replace(/signature=[^&]+/,'signature=invalid'),{},403);
  const expired=Date.now()-1000;
  const expiredSignature=await signature(runtime.env.MEDIA_SIGNING_SECRET,['photo',photo.id,expired].join('/'));
  await request('/media/photo/'+photo.id+'?expires='+expired+'&signature='+encodeURIComponent(expiredSignature),{},403);
  await manager(asBooking(booking,'draft/checkout'),'POST',{},409);

  await amy(asTask(secondDay,'record'),'POST',{facts:{精神:'早上活動正常'}});
  await bo(asTask(unfilled,'record'),'POST',{facts:{進食:'晚餐全吃完'}});
  runtime.env.MOCK_TODAY='2026-12-08';
  const checkout=await manager(asBooking(booking,'draft/checkout'),'POST',{});
  assert.match(checkout.message,/晚餐全吃完/);
  await approve(manager,checkout);
  await send(manager,checkout,502);
  await send(manager,checkout);
  board=await manager(dash);
  assert.equal(board.bookings.find(row=>row.id===booking.id).status,'checked_out');
  assert.equal(board.bookings.find(row=>row.id===booking.id).lead_locked,1);
  assert.ok(board.audit.some(entry=>entry.action==='send' && entry.result==='accepted'));
  assert.ok(board.audit.some(entry=>entry.action==='confirm_booking' && entry.result.startsWith('failed:')));
  const own=await bo(dash);
  assert.equal(own.bookings.length,0);
  assert.ok(own.tasks.length>0 && own.tasks.every(task=>task.assigned_to==='bo' || task.recorder==='bo'));

  const outbox=runtime.db.prepare('SELECT * FROM mock_outbox').all();
  assert.equal(outbox.length,3);
  for (const push of outbox) {
    assert.equal(push.target,'line-customer-1');
    const message=JSON.parse(push.messages)[0].text;
    if (!message.includes('/media/pdf/')) continue;
    const link=message.split('\n').at(-1);
    const pdf=await request(link);
    assert.match(pdf.headers.get('Content-Type'),/application\/pdf/);
    assert.ok(pdf.result.subarray(0,8).equals(Buffer.from('%PDF-1.4')));
    if (process.env.PAWMATE_TEST_ARTIFACTS==='1') {
      await mkdir('.local/test-artifacts',{recursive:true});
      await writeFile('.local/test-artifacts/PAWCARE-'+(message.includes('預約確認單')?'booking':'checkout')+'.pdf',pdf.result);
    }
  }
  runtime.db.close();
});

test('同房同時確認只會有一筆成功，相鄰住宿可在同一天交接',async () => {
  const runtime=await localRuntime(':memory:',{MOCK_TODAY:'2026-12-06'});
  const {login,line,call}=web(runtime);
  const manager=await login('manager');
  const text=(name,checkin,checkout)=>'我要預約，毛孩：'+name+'，種類：狗，飼主：陳先生，入住：'+checkin+'，退房：'+checkout;
  await Promise.all([
    line(text('麻糬','2026-12-06','2026-12-08'),'one','one'),
    line(text('球球','2026-12-06','2026-12-08'),'two','two'),
    line(text('可可','2026-12-08','2026-12-09'),'three','three')
  ]);
  const board=await manager(dash);
  const logged=await call('/api/login',{method:'POST',body:{id:'manager',password:accounts[1].password}});
  const cookie=logged.headers.get('Set-Cookie').split(';')[0];
  const results=await Promise.all(board.bookings.filter(row=>row.pet!=='可可').map(booking=>
    call(asBooking(booking,'confirm'),{method:'POST',cookie,body:{room_id:'D01'}})));
  assert.deepEqual(results.map(row=>row.status).sort(),[200,409]);
  await manager(asBooking(board.bookings.find(row=>row.pet==='可可'),'confirm'),'POST',{room_id:'D01'});
  assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM room_nights').get().n,3);
  runtime.db.close();
});

test('可用模型理解文字，日報只採用已保存的欄位與內容',async () => {
  const runtime=await localRuntime(':memory:',{MOCK_TODAY:'2026-12-06',AI_MODEL:'fake-model',AI:{
    async run(model,{messages}) {
      assert.equal(model,'fake-model');
      const input=JSON.parse(messages[1].content);
      return {response:input.labels ? '{"order":["備註","未保存的欄位"]}' :
        {pet:'果果',species:'狗',owner_name:'陳小姐',checkin:'2026-12-06',checkout:'2026-12-07'}};
    }
  }});
  const {login,line}=web(runtime);
  const manager=await login('manager');
  await line('想預約我家狗狗的住宿，今天送去明天接','model-1');
  const {bookings:[booking]}=await manager(dash);
  assert.equal(booking.pet,'果果');
  await manager(asBooking(booking,'confirm'),'POST',{room_id:'D01'});
  const {tasks:[task]}=await manager(dash);
  await manager(asTask(task,'record'),'POST',{facts:{進食:'早餐已吃完',備註:'完成散步'}});
  const report=await manager(asBooking(booking,'draft/daily/preview'),'POST',{day:'2026-12-06'});
  assert.match(report.message,/備註：完成散步\n進食：早餐已吃完/);
  assert.doesNotMatch(report.message,/未保存的欄位/);
  runtime.db.close();
});
