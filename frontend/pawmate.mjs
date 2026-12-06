const main=document.querySelector('.layout main');
const demoNav=document.querySelector('nav.sidebar');
const demoNotice=main.querySelector('.notice');
const demoReset=main.querySelector('button[onclick="resetDemo()"]');
demoNav.id='pawcare-demo-nav';
const demoSections=[...main.querySelectorAll(':scope > section')];
const page=document.createElement('div');
page.className='noprint';
page.id='pawmate-page';
main.prepend(page);
const nav=document.createElement('nav');
nav.className='sidebar noprint';
nav.id='pawmate-nav';
demoNav.before(nav);

const names={today:'今日工作台',rooms:'預約與房務',care:'照護與交班'};
const roles={owner:'老闆',manager:'店長',staff:'照護員工'};
const titles={daily:'圖文照護日報',confirmation:'預約確認單',checkout:'退房照護摘要'};
const bookingStatus={pending:'待確認',confirmed:'已確認',checked_out:'已退房'};
const draftStatus={submitted:'待核准',approved:'已核准',sent:'LINE 已接收'};
const facts=['進食','飲水','排尿','排便','精神','用藥','備註'];
const auditActions={
  create_booking:'收到 LINE 預約',confirm_booking:'確認預約',import_shifts:'匯入班表',
  assign_lead:'分配主責',assign_task:'分派照護',reassign_lead:'改派主責',reassign_task:'改派照護',
  lock_lead:'鎖定主責',lock_task:'鎖定照護',unlock_lead:'解鎖主責',unlock_task:'解鎖照護',
  record_care:'提交照護紀錄',submit_daily:'提交照護日報',submit_confirmation:'提交確認單',
  submit_checkout:'提交退房摘要',check_out:'退房',approve:'核准',send:'發送',
  update_staff:'更新員工',update_settings:'更新設定',reply_booking:'回覆預約',handoff:'儲存交班',
  change_task:'調整工作',change_lead:'調整主責'
};
let view='today';
let data=null;
let month='';
let busy=false;
let errorMessage='';
let notice='';
let careDay='';
let staffEdit='';
const privileged=() => data?.actor.role!=='staff';
const staffName=id => data.team.find(staff => staff.id===id)?.name || id || '待處理';
const fmtTime=value => new Date(value).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false});
function node(tag,attrs={},...children) {
  const element=document.createElement(tag);
  for (const [key,value] of Object.entries(attrs)) {
    if (key==='class') element.className=value;
    else if (key.startsWith('on')) element.addEventListener(key.slice(2),value);
    else if (['checked','disabled','selected','required'].includes(key)) element[key]=value;
    else if (value!==undefined && value!==null) element.setAttribute(key,value);
  }
  for (const child of children.flat(Infinity)) if (child!==null && child!==undefined) element.append(child);
  return element;
}
const muted=text => node('p',{class:'muted'},text);
const button=(text,click,className='secondary') => node('button',{type:'button',class:className,onclick:click},text);
const submit=text => node('button',{type:'submit'},text);
const field=(label,input) => node('label',{},label,input);
const input=(name,type='text',value='',extra={}) => node('input',{name,type,value,...extra});
const value=(form,name) => new FormData(form).get(name)?.toString().trim() || '';
const card=(title,...children) => node('section',{class:'card'},node('h3',{},title),children);
const pill=text => node('span',{class:'pill'},text);
const list=(items,empty) => items.length ? node('div',{class:'pm-list'},items) : muted(empty);
const controls=(handler,...children) => node('form',{onsubmit:event => {event.preventDefault(); handler(event.currentTarget);}},children);
const select=(name,options,current) => node('select',{name,'aria-label':name},
  options.map(([id,text]) => node('option',{value:id,selected:id===current},text)));
function table(head, rows) {
  return node('div',{class:'pm-scroll'},node('table',{class:'pm-table'},
    node('thead',{},node('tr',{},head.map(text=>node('th',{scope:'col'},text)))),
    node('tbody',{},rows.map(row=>node('tr',{},row.map(item=>node('td',{},item)))))));
}
async function api(path,method='GET',body) {
  const response=await fetch(path,{method,headers:body instanceof File ? {'Content-Type':body.type} :
    body!==undefined ? {'Content-Type':'application/json'} : {},body:body instanceof File?body:body!==undefined?JSON.stringify(body):undefined});
  const result=await response.json().catch(() => null);
  if (!response.ok || !result) {
    const error=new Error(result?.error || '無法連線至 Pawmate API');
    error.status=response.status;
    throw error;
  }
  return result;
}
async function refresh() {
  data=await api('/api/dashboard'+(month?'?month='+encodeURIComponent(month):''));
  month=data.month;
}
async function action(job,success,{reload=true,redraw=true}={}) {
  if (busy) return;
  busy=true;
  const current=page.querySelector('.pm-status');
  if (current) { current.textContent='處理中…'; current.classList.remove('error'); }
  errorMessage='';
  notice='';
  try {
    const result=await job();
    notice=typeof success==='function'?success(result):success || '';
    if (reload) await refresh();
  } catch (error) {
    errorMessage=error.message;
    if (error.status===401) data=null;
    if (reload && data) {
      try { await refresh(); } catch (refreshError) { if (refreshError.status===401) data=null; }
    }
  } finally {
    busy=false;
    if (redraw || !data || (reload && !errorMessage)) render();
    else if (current) { current.textContent=errorMessage || notice; current.classList.toggle('error',Boolean(errorMessage)); }
  }
}
function showView(next) {
  const previous=view;
  view=next;
  if (next==='demo' && previous!=='demo') window.show('pets');
  if (next!=='demo') demoSections.forEach(section=>section.classList.add('hidden'));
  render();
}
function navigate(next) {
  if (location.hash=== '#'+next) showView(next);
  else location.hash=next;
}
function fromHash() {
  const target=location.hash.slice(1);
  return Object.hasOwn(names,target) || target==='demo' ? target : 'today';
}
window.addEventListener('hashchange',()=>showView(fromHash()));
function renderNav() {
  nav.replaceChildren(...Object.entries(names).map(([key,text]) => {
    const control=button(text,()=>navigate(key),view===key?'active':'');
    if (view===key) control.setAttribute('aria-current','page');
    return control;
  }),button('PAWCARE 示範資料',()=>navigate('demo')));
}
function loginScreen() {
  return node('section',{class:'card pm-login'},node('h3',{},'員工登入'),
    controls(form=>action(async()=>{
      await api('/api/login','POST',{id:value(form,'id'),password:value(form,'password')});
      await refresh();
    },'已登入',{reload:false}),
    field('員工 ID',input('id','text','',{autocomplete:'username',required:true})),
    field('密碼',input('password','password','',{autocomplete:'current-password',required:true})),submit('登入')));
}
function render() {
  renderNav();
  const demo=view==='demo';
  page.classList.toggle('hidden',demo);
  demoNav.classList.toggle('hidden',!demo);
  demoNotice.classList.toggle('hidden',!demo);
  demoReset?.classList.toggle('hidden',!demo);
  if (demo) {
    if (!demoNav.querySelector('[data-pawmate]')) demoNav.prepend(node('button',
      {type:'button',class:'secondary','data-pawmate':'',onclick:()=>navigate('today')},'返回 Pawmate'));
    return;
  }
  page.replaceChildren(
    node('div',{class:'pm-header'},node('div',{},node('p',{},data?.mode==='mock'?'Pawmate · 本機模擬':'Pawmate'),
      node('h2',{},names[view])),
      data?node('div',{},node('span',{},data.actor.name+' · '+roles[data.actor.role]),
        button('登出',()=>action(async()=>{await api('/api/logout','POST'); data=null;},'已登出',{reload:false}))):null),
    node('div',{class:'pm-status '+(errorMessage?'error':''),role:'status'},errorMessage || notice));
  if (!data) { page.append(loginScreen()); return; }
  if (view==='today') page.append(...todayPage().filter(Boolean));
  else if (view==='rooms') page.append(...(privileged()?roomPage().filter(Boolean):[card('房務權限',muted('預約、房務和班表由店長及老闆處理。'))]));
  else page.append(...carePage());
}
function workload() {
  return data.tasks.filter(task=>task.day===data.today && task.booking_status==='confirmed');
}
function todayPage() {
  const tasks=workload();
  const pending=data.bookings.filter(item=>item.status==='pending').length;
  const stats=[['今日照護',tasks.length],['已完成',tasks.filter(t=>t.status==='done').length]];
  if (privileged()) stats.push(['待確認預約',pending],['本月待分派',data.tasks.filter(t=>t.status==='open' && !t.assigned_to && t.booking_status==='confirmed').length]);
  return [
    node('p',{class:'tag pm-page-title'},data.today),
    node('div',{class:'pm-pills'},stats.map(([label,total])=>node('div',{class:'pm-stat'},node('span',{},label),node('strong',{},String(total))))),
    card('今日照護',list(tasks.map(task=>node('div',{class:'pm-item'},node('h4',{},task.time+' · '+task.pet),
      muted([task.room_id,task.status==='done'?'已完成':privileged()?staffName(task.assigned_to):'待照護'].join(' · ')),
      button('開啟照護',()=>{careDay=task.day; navigate('care');}))),'目前所選月份沒有今日工作。'),
      month!==data.today.slice(0,7)?button('切換到本月',()=>action(()=>{month=data.today.slice(0,7);})):null),
    privileged() ? card('最近交班與操作',
      data.audit.length?table(['時間','操作者','操作','結果'],data.audit.slice(0,15).map(row=>[
        fmtTime(row.at),row.actor==='line'?'LINE':row.actor==='apps_script'?'Apps Script':staffName(row.actor),auditActions[row.action] || row.action,
        row.result==='ok'?'成功':row.result==='accepted'?'LINE 已接收':row.result
      ])):muted('目前沒有操作紀錄。')):null
  ];
}
function monthControl() {
  return field('月份',input('month','month',month,{onchange:event=>action(()=>{month=event.target.value||data.month;})}));
}
function assignment(type,row) {
  const locked=Boolean(type==='lead'?row.lead_locked:row.locked);
  const assigned=type==='lead'?row.lead_id:row.assigned_to;
  const reason=type==='lead'?row.lead_reason:row.reason;
  const url='/api/assignments/'+type+'/'+row.id;
  const options=[['','待處理'],...data.team.filter(person=>person.active).map(person=>[person.id,person.name+' · '+person.id])];
  return node('div',{},
    node('p',{},(type==='lead'?'主責人：':'執行人：')+staffName(assigned),' ',locked?pill('已鎖定'):null),
    row.lock_conflict?node('p',{class:'warning-text'},'鎖定人員目前無符合資格的班次，請檢查分派。'):
      muted(reason || '等待分派'),
    assigned?button(locked?'解除鎖定':'鎖定分派',()=>action(()=>api(url,'PATCH',{locked:!locked}),locked?'已解鎖':'已鎖定')):null,
    locked?null:node('details',{},node('summary',{},'改派'),
      controls(form=>action(()=>api(url,'PATCH',{staff_id:value(form,'staff')||null,reason:value(form,'reason')}),'已改派'),
        node('div',{class:'pm-action'},field('員工',select('staff',options,assigned||'')),
          field('理由',input('reason','text','',{required:true,maxlength:160})),submit('儲存改派')))));
}
function bookingItem(booking) {
  const line=node('div',{class:'pm-item'},node('h4',{},booking.pet+' · '+booking.species),
    node('p',{},booking.checkin+' → '+booking.checkout),muted('飼主 '+booking.owner_name+' · '+(booking.room_id||'未排房')+' · '+bookingStatus[booking.status]));
  if (booking.status==='pending') {
    line.append(booking.rooms.length ? controls(form=>action(()=>api('/api/bookings/'+booking.id+'/confirm','POST',{room_id:value(form,'room')}),'預約已確認，已執行自動分派'),
      node('div',{class:'pm-action'},field('可用房間',select('room',booking.rooms.map(room=>[room.id,room.id]))),submit('確認預約'))) : muted('目前沒有可用房間'));
    return line;
  }
  if (booking.status==='confirmed') line.append(assignment('lead',booking));
  const existing=kind=>data.drafts.some(draft=>draft.booking_id===booking.id && draft.kind===kind);
  for (const kind of ['confirmation','checkout']) {
    if (existing(kind) || (kind==='checkout' && data.today<booking.checkout)) continue;
    line.append(button(kind==='checkout'?'建立退房摘要':'建立預約確認單',
      ()=>action(()=>api('/api/bookings/'+booking.id+'/draft/'+kind,'POST',{}),
        '草稿已建立，請到照護與交班核准')));
  }
  return line;
}
function roomPage() {
  const stays=data.bookings.filter(row=>row.status!=='pending');
  const pending=data.bookings.filter(row=>row.status==='pending');
  const status=data.syncStatus;
  return [
    card('待確認預約',list(pending.map(bookingItem),'目前沒有待確認預約。')),
    card('住宿與房務',list(stays.map(bookingItem),'目前沒有已確認住宿。')),
    card('月班表',node('div',{class:'pm-action'},monthControl(),
      button('手動同步',()=>action(()=>api('/api/sheets/sync','POST',{month}),
        result=>result.ignored?'已保留較新或相同版本的班表':'已匯入 '+result.rows+' 筆班次'),'')),
      muted(status?.imported_at?'上次成功同步 '+fmtTime(status.imported_at):'這個月份尚未同步。'),
      status?.error?node('p',{class:'warning-text'},status.error):null,
      data.shifts.length?table(['日期','員工','班次','資格'],data.shifts.map(shift=>[
        shift.day,staffName(shift.staff_id),shift.start+'–'+shift.end,JSON.parse(shift.qualifications).join('、')
      ])):null),
    data.mode==='mock'?mockLine():null,
    data.actor.role==='owner'?ownerTools():null
  ];
}
function mockLine() {
  const date=new Date(data.today+'T00:00:00Z');
  date.setUTCDate(date.getUTCDate()+2);
  const checkout=date.toISOString().slice(0,10);
  const sample='我要預約，毛孩：小米，種類：貓，飼主：王小明，入住：'+data.today+'，退房：'+checkout;
  return card('模擬 LINE 預約',
    controls(form=>action(()=>api('/api/mock/line','POST',{text:value(form,'text'),lineId:value(form,'lineId')}),
      result=>result.results[0]?.reply || '模擬事件已接收'),
      field('模擬飼主 ID',input('lineId','text','preview-owner',{required:true})),
      field('飼主訊息',node('textarea',{name:'text',required:true},sample)),submit('送出模擬訊息')));
}
function ownerTools() {
  const config=JSON.parse(data.config.rules);
  const staff=data.team.find(person=>person.id===staffEdit);
  return card('員工帳號與串接設定',
    controls(form=>action(()=>{
      const id=value(form,'id');
      return api('/api/staff/'+encodeURIComponent(id),'PUT',{name:value(form,'name'),role:value(form,'role'),
        password:value(form,'password'),active:new FormData(form).has('active')});
    },'帳號已儲存'),node('div',{class:'pm-fields'},
      field('載入帳號',node('select',{onchange:event=>{staffEdit=event.target.value; render();}},
        node('option',{value:''},'新增員工'),data.team.map(person=>node('option',{value:person.id,selected:person.id===staffEdit},person.name+' · '+person.id)))),
      field('員工 ID',input('id','text',staff?.id,{required:true})),field('姓名',input('name','text',staff?.name,{required:true})),
      field('角色',select('role',Object.entries(roles),staff?.role||'staff')),
      field('新密碼',input('password','password','',{placeholder:'至少 12 個字元',autocomplete:'new-password'}))),
      node('label',{class:'pm-inline'},input('active','checkbox','on',{checked:staff?Boolean(staff.active):true}),'啟用帳號'),submit('儲存帳號')),
    controls(form=>action(()=>{
      const slots=value(form,'slots').split('\n').map(row=>row.trim()).filter(Boolean).map(row=>{
        const [time,qualification]=row.split(',').map(part=>part.trim());
        return {time,qualification};
      });
      return api('/api/settings','PUT',{sheet_url:value(form,'sheet_url'),rules:{slots}});
    },'串接與分派規則已儲存'),field('Apps Script /exec 網址',input('sheet_url','url',data.config.sheet_url)),
      field('新住宿照護時段與資格，每行一組，以逗號分隔',node('textarea',{name:'slots',required:true},
        config.slots.map(slot=>slot.time+', '+slot.qualification).join('\n'))),submit('儲存設定')));
}
function careRecord(task) {
  const saved=task.facts?JSON.parse(task.facts):null;
  if (saved) return node('div',{},Object.entries(saved).map(([key,value])=>muted(key+'：'+value)));
  let uploaded=null;
  const form=controls(form=>{
    if (!facts.some(label=>value(form,label))) return;
    const formData=new FormData(form);
    const file=formData.get('photo');
    const record=Object.fromEntries(facts.map(key=>[key,formData.get(key)]));
    action(async()=>{
      if (file?.size && file!==uploaded) {
        await api('/api/tasks/'+task.id+'/photos','POST',file);
        uploaded=file;
      }
      await api('/api/tasks/'+task.id+'/record','POST',{facts:record});
    },'照護紀錄已提交',{redraw:false});
  },node('div',{class:'pm-fields'},facts.map(label=>field(label,input(label,'text','',{maxlength:500})))),
  field('照護照片（JPEG 或 PNG，1 MB 以內）',input('photo','file','',{accept:'image/jpeg,image/png'})),submit('提交照護紀錄'));
  for (const control of form.querySelectorAll('input:not([type=file])')) {
    control.addEventListener('input',()=>form.querySelector('button').disabled=!facts.some(label=>value(form,label)));
  }
  form.querySelector('button').disabled=true;
  return form;
}
function draftComposer(bookingId,day) {
  const box=node('div',{class:'pm-tools'});
  const path='/api/bookings/'+bookingId+'/draft/daily';
  const preview=button('預覽圖文日報',()=>action(async()=>{
    const result=await api(path+'/preview','POST',{day});
    const choices=node('div',{class:'pm-choices'});
    const form=controls(form=>action(()=>api(path,'POST',{day,photos:new FormData(form).getAll('photos')}),'已提交圖文日報，等待店長核准'),
      node('pre',{},result.message),choices,result.photos.length?muted('勾選要發送的照片，最多 4 張。'):muted('當日無照片。'),submit('提交日報草稿'));
    for (const photo of result.photos) choices.append(node('label',{class:'pm-choice'},
      input('photos','checkbox',photo.id),node('img',{loading:'lazy',src:'/api/photos/'+photo.id,alt:photo.time+' 照護照片'})));
    box.replaceChildren(form);
  },'',{reload:false,redraw:false}));
  box.append(preview);
  return box;
}
function taskItem(task) {
  return node('div',{class:'pm-item'},node('h4',{},task.day+' '+task.time+' · '+task.pet),
    muted((task.room_id||'')+' · '+task.qualification+' · '+(task.status==='done'?'已完成':'待照護')),
    task.status==='open' && privileged()?assignment('task',task):null,
    task.status==='open' && task.booking_status!=='confirmed'?muted('住宿已退房。'):
      node('details',{},node('summary',{},task.status==='done'?'查看照護紀錄':'填寫照護紀錄'),careRecord(task)),
    task.status==='done' && task.booking_status==='confirmed'?node('details',{},node('summary',{},'填寫交班備註'),
      controls(form=>action(()=>api('/api/tasks/'+task.id+'/handoff','POST',{note:value(form,'note')}),'交班備註已儲存'),
        field('交班備註',node('textarea',{name:'note',maxlength:500,required:true},
          data.handoffs.find(handoff=>handoff.task_id===task.id)?.note || '')),submit('儲存交班備註'))):null,
    task.status==='done' && !data.drafts.some(draft=>draft.booking_id===task.booking_id && draft.kind==='daily' && draft.day===task.day && draft.status!=='submitted') ?
      draftComposer(task.booking_id,task.day):null);
}
function draftItem(draft) {
  return node('div',{class:'pm-item'},node('h4',{},draft.pet+' · '+titles[draft.kind]),
    muted([draft.day,draftStatus[draft.status]].filter(Boolean).join(' · ')),
    node('details',{},node('summary',{},'查看內容'),node('pre',{},draft.message),
      node('div',{class:'pm-choices'},JSON.parse(draft.photos).map(photo=>node('div',{class:'pm-choice'},
        node('img',{loading:'lazy',src:'/api/photos/'+photo,alt:'日報照片'}))))),
    draft.error?node('p',{class:'warning-text'},draft.error):null,
    privileged() && draft.status==='submitted' ? button('核准',()=>action(()=>api('/api/drafts/'+draft.id+'/approve','POST',{version:draft.version}),'已核准'), ''):null,
    privileged() && draft.status==='approved' && draft.delivery_status!=='uncertain' ?
      button(draft.error?'重試發送':data.mode==='mock'?'模擬發送 LINE':'發送至 LINE',
        ()=>action(()=>api('/api/drafts/'+draft.id+'/send','POST',{}),'LINE 已接收訊息'), ''):null);
}
function carePage() {
  const visible=data.tasks.filter(task=>(!careDay || task.day===careDay) && (task.status==='done' || task.booking_status==='confirmed'));
  return [
    card('照護工作',node('div',{class:'pm-action'},monthControl(),
      field('篩選日期',input('day','date',careDay,{onchange:event=>{careDay=event.target.value;render();}})),
      careDay?button('顯示整月',()=>{careDay='';render();}):null),list(visible.map(taskItem),'這段期間沒有照護工作。')),
    card('交班備註',list(data.handoffs.map(handoff=>node('div',{class:'pm-item'},
      node('h4',{},handoff.pet+' · '+handoff.room_id),muted(handoff.day+' '+handoff.time+' · '+handoff.author_name),
      node('p',{},handoff.note))),'本月尚無交班備註。')),
    card('日報與住宿文件',list(data.drafts.map(draftItem),'目前沒有待處理的日報或文件。'))
  ];
}
showView(fromHash());
try { await refresh(); } catch (error) { if (error.status!==401 && location.protocol!=='file:') errorMessage=error.message; }
render();
