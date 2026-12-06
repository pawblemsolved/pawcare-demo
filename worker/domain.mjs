export const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
export const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const monthPattern = /^\d{4}-(?:0[1-9]|1[0-2])$/;
export const taipei = () => new Date().toLocaleDateString('sv-SE', {timeZone:'Asia/Taipei'});
export const businessDate = env => env.MODE==='mock' && validDate(env.MOCK_TODAY) ? env.MOCK_TODAY : taipei();
export function validDate(day) {
  return typeof day === 'string' && dayPattern.test(day) &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10) === day;
}
export function nights(start, end) {
  const dates = [];
  for (let ms = Date.parse(start); ms < Date.parse(end) && dates.length <= 31; ms += 86400000) {
    dates.push(new Date(ms).toISOString().slice(0,10));
  }
  return dates;
}
const qualifications = shift => JSON.parse(shift.qualifications);
export function candidates(task, shifts, active) {
  const ids = shifts.filter(shift =>
    active.has(shift.staff_id) && shift.day === task.day &&
    shift.start <= task.time && task.time < shift.end && qualifications(shift).includes(task.qualification)
  ).map(shift => shift.staff_id);
  return [...new Set(ids)].sort();
}
export function leadCoverage(bookingId,tasks,shifts,active) {
  const coverage=new Map();
  for (const task of tasks.filter(task=>task.booking_id===bookingId && task.status==='open')) {
    for (const id of candidates(task,shifts,active)) {
      if (!task.locked || task.assigned_to===id) coverage.set(id,(coverage.get(id)||0)+1);
    }
  }
  return coverage;
}
export function planAssignments({bookings, tasks, shifts, previousShifts, active, bookingId, refreshTaskId, refreshLeadId}) {
  const open = task => task.status === 'open';
  const dailyLoad = new Map();
  const leadLoad = new Map();
  const addLoad = (map, key) => map.set(key, (map.get(key) || 0) + 1);
  const key = (task, staff) => task.day + '/' + staff;
  const affected = tasks.filter(task => {
    if (!open(task) || (bookingId && task.booking_id !== bookingId)) return false;
    if (refreshTaskId || refreshLeadId) return task.id===refreshTaskId;
    if (bookingId) return true;
    return candidates(task, shifts, active).join(',') !== candidates(task, previousShifts, active).join(',');
  });
  const movable = affected.filter(task => !task.locked);
  const moving = new Set(movable.map(task => task.id));
  const affectedBookings = new Set(refreshLeadId?[refreshLeadId]:refreshTaskId?[]:affected.map(task=>task.booking_id));
  tasks.filter(task => task.assigned_to && !moving.has(task.id))
    .forEach(task => addLoad(dailyLoad,key(task,task.assigned_to)));
  bookings.filter(booking => booking.lead_id && (booking.lead_locked || !affectedBookings.has(booking.id)))
    .forEach(booking => addLoad(leadLoad,booking.lead_id));

  const leads = [];
  const leadByBooking = new Map(bookings.map(booking => [booking.id, booking.lead_id]));
  for (const booking of bookings.filter(item => affectedBookings.has(item.id) && !item.lead_locked)) {
    const coverage = leadCoverage(booking.id,tasks,shifts,active);
    const id = [...coverage.keys()].sort((a,b) => coverage.get(b)-coverage.get(a) ||
      (leadLoad.get(a)||0)-(leadLoad.get(b)||0) || a.localeCompare(b))[0] || null;
    if (id) addLoad(leadLoad,id);
    leadByBooking.set(booking.id,id);
    leads.push({booking, id, reason:id ? '符合班次與資格，可覆蓋 ' + coverage.get(id) + ' 筆未完成工作，並考量主責工作量' : '待處理：目前無符合班次與資格的主責人'});
  }

  return {leads, assignments:movable.map(task => {
    const lead = leadByBooking.get(task.booking_id);
    const load = id => dailyLoad.get(key(task,id)) || 0;
    const id = candidates(task,shifts,active).sort((a,b) => load(a)-load(b) ||
      Number(b === lead)-Number(a === lead) || a.localeCompare(b))[0] || null;
    const reason = id ? '符合班次與 ' + task.qualification + ' 資格，分派前當日工作 ' + load(id) + ' 筆'
      + (id === lead ? '，由主責人執行' : '') : '待處理：無符合班次、時段與資格的人員';
    if (id) addLoad(dailyLoad,key(task,id));
    return {task,id,reason};
  })};
}
export const bookingText = booking => [
  'PAWCARE 住宿預約確認單', '毛孩：' + booking.pet, '飼主：' + booking.owner_name,
  '入住：' + booking.checkin, '退房：' + booking.checkout, '房間：' + booking.room_id,
  '預約編號：' + booking.id
].join('\n');
export function careText(booking, records, kind, day, order) {
  const title = kind === 'daily' ? day + ' 住宿照護日報' : '退房照護摘要';
  const header = ['PAWCARE｜' + title, '毛孩：' + booking.pet, '飼主：' + booking.owner_name,
    '住宿期間：' + booking.checkin + ' 至 ' + booking.checkout];
  return [...header, ...records.map(row => {
    const facts=JSON.parse(row.facts);
    return row.day+' '+row.time+'\n'+order.filter(label=>Object.hasOwn(facts,label))
      .map(label=>label+'：'+facts[label]).join('\n');
  })].join('\n\n');
}
export function extractBookingText(text) {
  const input = text.normalize('NFKC');
  const dates = [...input.matchAll(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/g)]
    .map(([,y,m,d]) => y + '-' + m.padStart(2,'0') + '-' + d.padStart(2,'0'));
  const singleCheckout = dates.length === 1 && /退房|離店|離宿/.test(input);
  const pet = input.match(/(?:毛孩(?:姓名|名字)?|寵物(?:姓名|名字)?|貓咪叫|狗狗叫|叫做)\s*[:：]?\s*([^\s,，。;；、]{1,30})/)?.[1];
  const owner = input.match(/(?:飼主(?:姓名|名字)?|主人(?:姓名|名字)?|我叫)\s*[:：]?\s*([^\s,，。;；、]{1,30})/)?.[1];
  const species = input.match(/(?:種類|物種)\s*[:：]?\s*(貓|狗)/)?.[1] ||
    (/(?:貓咪|貓旅館|是貓|^貓$)/.test(input) ? '貓' : /(?:狗狗|狗旅館|是狗|^狗$)/.test(input) ? '狗' : undefined);
  return {pet,owner_name:owner,species,checkin:singleCheckout ? undefined : dates[0],checkout:singleCheckout ? dates[0] : dates[1]};
}
