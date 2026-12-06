import {candidates, clockPattern, leadCoverage, monthPattern, nights, planAssignments, validDate} from './domain.mjs';
import {id, isConflict, now, requireThat, Problem, accountId, clean, settings} from './store.mjs';

export const qualificationPattern = /^[\p{L}\p{N}_-]{1,30}$/u;
export function validRules(input) {
  requireThat(Array.isArray(input?.slots) && input.slots.length > 0 && input.slots.length <= 8,400,'請設定 1 至 8 個照護時間');
  const slots = input.slots.map(slot => {
    requireThat(slot && clockPattern.test(slot.time) && qualificationPattern.test(slot.qualification || ''),400,'照護時間或資格格式不正確');
    return {time:slot.time,qualification:slot.qualification};
  }).sort((a,b) => a.time.localeCompare(b.time));
  requireThat(new Set(slots.map(slot => slot.time)).size === slots.length,400,'照護時間重複');
  return {slots};
}
export async function availability(store, booking) {
  return store.all('SELECT id FROM rooms r WHERE r.species=? AND NOT EXISTS (SELECT 1 FROM room_nights n WHERE n.room_id=r.id AND n.day>=? AND n.day<?) ORDER BY id',
    booking.species,booking.checkin,booking.checkout);
}
async function snapshot(store) {
  // Read the revision before the data. The write checks it again inside the D1 batch.
  const {version} = await store.one('SELECT version FROM scheduling_revision WHERE id=1');
  const [staff, shifts, bookings, tasks] = await Promise.all([
    store.all('SELECT id FROM staff WHERE active=1'),
    store.all('SELECT * FROM shifts ORDER BY day,start,staff_id'),
    store.all("SELECT * FROM bookings WHERE status='confirmed' ORDER BY checkin,id"),
    store.all("SELECT t.* FROM tasks t JOIN bookings b ON b.id=t.booking_id WHERE b.status='confirmed' ORDER BY day,time,id")
  ]);
  return {active:new Set(staff.map(row => row.id)),shifts,bookings,tasks,version};
}
export const bump = store => store.stmt('UPDATE scheduling_revision SET version=version+1 WHERE id=1');
async function changeSchedule(store, build) {
  for (let attempt=0; attempt<4; attempt++) {
    const state = await snapshot(store);
    const changes = await build(state);
    if (!changes) return false;
    try {
      await store.batch([store.guard('SELECT 1 FROM scheduling_revision WHERE id=1 AND version=?',state.version),
        ...changes, bump(store),store.resetGuard()]);
      return true;
    } catch (error) {
      if (!/CHECK constraint failed: ok/.test(error.message)) throw error;
    }
  }
  throw new Problem(409,'有其他人正在更新房務或班表，請重新整理後重試');
}
function assignmentChanges(store, actor, plan) {
  return [
    ...plan.leads.flatMap(({booking,id,reason}) => [
      store.stmt('UPDATE bookings SET lead_id=?,lead_reason=? WHERE id=?',id,reason,booking.id),
      store.audit(actor,'assign_lead',booking.id,JSON.stringify({assignee:id,reason}))
    ]),
    ...plan.assignments.flatMap(({task,id,reason}) => [
      store.stmt('UPDATE tasks SET assigned_to=?,reason=? WHERE id=?',id,reason,task.id),
      store.audit(actor,'assign_task',task.id,JSON.stringify({assignee:id,reason}))
    ])
  ];
}
export async function confirmBooking(store, actor, bookingId, roomId) {
  const ready = await store.one('SELECT status,room_id FROM bookings WHERE id=?',bookingId);
  if (ready?.status === 'confirmed' && ready.room_id === roomId) return;
  try {
    await changeSchedule(store, async state => {
      const booking = await store.one('SELECT * FROM bookings WHERE id=?',bookingId);
      requireThat(booking,404,'找不到預約');
      if (booking.status === 'confirmed' && booking.room_id === roomId) return [];
      requireThat(booking.status === 'pending',409,'此預約已處理');
      requireThat((await availability(store,booking)).some(room => room.id === roomId),409,'此房間於住宿期間無法確認，請改選可用房間');
      const rules = JSON.parse((await settings(store)).rules);
      const dates = nights(booking.checkin,booking.checkout);
      const tasks = dates.flatMap(day => rules.slots.map(slot => ({
        ...slot,id:id(),booking_id:booking.id,day,status:'open',locked:0,assigned_to:null
      })));
      const plan = planAssignments({...state,bookings:[...state.bookings,booking],tasks:[...state.tasks,...tasks],bookingId});
      return [
        ...dates.map(day => store.stmt('INSERT INTO room_nights VALUES (?,?,?)',roomId,day,bookingId)),
        store.stmt("UPDATE bookings SET status='confirmed',room_id=? WHERE id=?",roomId,bookingId),
        ...tasks.map(task => store.stmt('INSERT INTO tasks(id,booking_id,day,time,qualification) VALUES (?,?,?,?,?)',
          task.id,bookingId,task.day,task.time,task.qualification)),
        ...assignmentChanges(store,actor.id,plan),
        store.audit(actor.id,'confirm_booking',bookingId)
      ];
    });
  } catch (error) {
    if (isConflict(error)) throw new Problem(409,'此房間已被確認，請重新選擇房間');
    throw error;
  }
}
function shiftsFor(month, rows) {
  requireThat(Array.isArray(rows) && rows.length <= 1900,400,'每月最多匯入 1900 筆班次');
  const keys = new Set();
  return rows.map((row,index) => {
    const error = '第 '+(index+1)+' 筆：';
    requireThat(row && accountId.test(row.staff_id) && validDate(row.day) && row.day.startsWith(month+'-') &&
      clockPattern.test(row.start) && (clockPattern.test(row.end) || row.end==='24:00') && row.start < row.end,400,error+'員工 ID、月份或班次時間不正確，跨午夜請拆為兩天');
    requireThat(Array.isArray(row.qualifications) && row.qualifications.length <= 20 &&
      row.qualifications.every(value => typeof value === 'string' && qualificationPattern.test(value)),400,error+'照護資格格式不正確');
    const key = [row.staff_id,row.day,row.start].join('/');
    requireThat(!keys.has(key),400,error+'班次重複');
    keys.add(key);
    return {...row,qualifications:JSON.stringify([...new Set(row.qualifications)].sort())};
  });
}
export async function importShifts(store, actor, month, rows, sourceVersion) {
  requireThat(monthPattern.test(month),400,'月份格式應為 YYYY-MM');
  requireThat(Number.isSafeInteger(sourceVersion) && sourceVersion>0,400,'班表缺少有效的來源版本');
  const applied=await changeSchedule(store, async state => {
    const previous=await store.one('SELECT source_version FROM sync_status WHERE month=?',month);
    if (sourceVersion<=previous?.source_version) return null;
    const shifts=shiftsFor(month,rows);
    const known = new Set((await store.all('SELECT id FROM staff')).map(row => row.id));
    for (const shift of shifts) requireThat(known.has(shift.staff_id),400,'班表含未知員工 ID：'+shift.staff_id);
    const combined = [...state.shifts.filter(row => row.month !== month),...shifts];
    const plan = planAssignments({...state,shifts:combined,previousShifts:state.shifts});
    // Group rows to leave headroom under D1's per-statement bound parameter limit.
    const insertions = [];
    for (let i=0;i<shifts.length;i+=15) {
      const group = shifts.slice(i,i+15);
      insertions.push(store.stmt('INSERT INTO shifts VALUES '+group.map(() => '(?,?,?,?,?,?)').join(','),
        ...group.flatMap(row => [month,row.staff_id,row.day,row.start,row.end,row.qualifications])));
    }
    return [
      store.stmt('DELETE FROM shifts WHERE month=?',month),
      ...insertions,
      ...assignmentChanges(store,actor,plan),
      store.stmt(`INSERT INTO sync_status(month,imported_at,error,source_version) VALUES (?,?,NULL,?)
        ON CONFLICT(month) DO UPDATE SET imported_at=excluded.imported_at,error=NULL,source_version=excluded.source_version`,
        month,now(),sourceVersion),
      store.audit(actor,'import_shifts',month,JSON.stringify({rows:shifts.length,source_version:sourceVersion}))
    ];
  });
  return {month,rows:applied?rows.length:0,ignored:!applied};
}
export async function syncError(store, month, error) {
  if (!monthPattern.test(month)) return;
  await store.run('INSERT INTO sync_status(month,imported_at,error) VALUES (?,NULL,?) ON CONFLICT(month) DO UPDATE SET error=excluded.error',
    month,error instanceof Problem ? error.message : '同步服務沒有回應，請查看 Workers 紀錄');
}
export async function changeAssignment(store, actor, type, subject, body) {
  const isLead = type === 'lead';
  const reassign = Object.hasOwn(body,'staff_id');
  const changeLock = Object.hasOwn(body,'locked');
  requireThat(reassign || changeLock,400,'請提供改派人員或鎖定狀態');
  requireThat(!changeLock || typeof body.locked === 'boolean',400,'鎖定狀態須為布林值');
  if (reassign) requireThat(body.staff_id===null || typeof body.staff_id==='string' && accountId.test(body.staff_id),400,'員工 ID 格式不正確');
  const why = clean(body.reason,160);
  if (reassign) requireThat(why,400,'請填寫改派理由');
  await changeSchedule(store, async state => {
    const row = isLead ? state.bookings.find(item => item.id===subject) : state.tasks.find(item => item.id===subject && item.status==='open');
    requireThat(row,404,'找不到可改派的住宿或工作');
    const assigned = isLead ? row.lead_id : row.assigned_to;
    const locked = isLead ? row.lead_locked : row.locked;
    requireThat(!reassign || !locked || body.locked===false,409,'請先解除鎖定');
    const next = reassign ? body.staff_id : assigned;
    requireThat(!reassign || next === null || state.active.has(next),400,'請選擇有效的員工帳號');
    requireThat(!body.locked || next,400,'請先指定人員再鎖定');
    const updates = [];
    if (reassign) {
      const reason = (next ? '店長改派：' : '待處理：')+why;
      updates.push(isLead ? store.stmt('UPDATE bookings SET lead_id=?,lead_reason=? WHERE id=?',next,reason,subject) :
        store.stmt('UPDATE tasks SET assigned_to=?,reason=? WHERE id=?',next,reason,subject));
      updates.push(store.audit(actor,'reassign_'+type,subject,JSON.stringify({assignee:next,reason})));
    }
    if (changeLock) {
      updates.push(isLead ? store.stmt('UPDATE bookings SET lead_locked=? WHERE id=?',Number(body.locked),subject) :
        store.stmt('UPDATE tasks SET locked=? WHERE id=?',Number(body.locked),subject));
      updates.push(store.audit(actor,body.locked?'lock_'+type:'unlock_'+type,subject));
    }
    if (locked && body.locked===false && !reassign) {
      const stillEligible=isLead ? leadCoverage(subject,state.tasks,state.shifts,state.active).has(assigned) :
        candidates(row,state.shifts,state.active).includes(assigned);
      if (!stillEligible) {
        const target=isLead ? {refreshLeadId:subject,bookings:state.bookings.map(item=>item.id===subject?{...item,lead_locked:0}:item)} :
          {refreshTaskId:subject,tasks:state.tasks.map(item=>item.id===subject?{...item,locked:0}:item)};
        updates.push(...assignmentChanges(store,actor,planAssignments({...state,...target})));
      }
    }
    return updates;
  });
}
