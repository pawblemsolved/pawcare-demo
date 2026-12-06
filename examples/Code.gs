// Script Properties: SPREADSHEET_ID, SHEET_NAME, SHEETS_SECRET, PAWMATE_IMPORT_URL.
const HEADERS = ['員工 ID', '日期', '班次開始', '班次結束', '照護資格'];

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
function secretMatches_(configured, incoming) {
  if (!configured || typeof incoming !== 'string') return false;
  let difference = configured.length ^ incoming.length;
  for (let i = 0; i < configured.length; i++) difference |= configured.charCodeAt(i) ^ (incoming.charCodeAt(i) || 0);
  return difference === 0;
}
function doPost(e) {
  try {
    const input = JSON.parse(e.postData.contents);
    const config = PropertiesService.getScriptProperties();
    if (!secretMatches_(config.getProperty('SHEETS_SECRET'), input.secret)) {
      return json_({ok:false, error:'同步密鑰錯誤'});
    }
    return json_({ok:true, ...versionedMonth_(input.month, config)});
  } catch (error) {
    return json_({ok:false, error:error.message});
  }
}
function versionedMonth_(month, config) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const snapshot = readMonth_(month, config);
    const key = 'PAWMATE_LAST_SOURCE_VERSION';
    const source_version = Math.max(Date.now(), Number(config.getProperty(key) || 0) + 1);
    config.setProperty(key, String(source_version));
    return {...snapshot, source_version};
  } finally {
    lock.releaseLock();
  }
}
function readMonth_(month, config) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('月份格式應為 YYYY-MM');
  const spreadsheet = SpreadsheetApp.openById(config.getProperty('SPREADSHEET_ID'));
  const sheet = spreadsheet.getSheetByName(config.getProperty('SHEET_NAME') || '排班');
  if (!sheet) throw new Error('找不到排班工作表');
  const rows = sheet.getDataRange().getValues();
  const displayed = sheet.getDataRange().getDisplayValues();
  const zone = spreadsheet.getSpreadsheetTimeZone();
  const columns = HEADERS.map(header => displayed[0].map(value => value.trim()).indexOf(header));
  if (columns.includes(-1)) throw new Error('缺少排班欄位，請核對表頭');
  const normalized = [];
  for (let i = 1; i < rows.length; i++) {
    const row = columns.map(index => rows[i][index]);
    const labels = columns.map(index => displayed[i][index].trim());
    if (labels.every(text => !text)) continue;
    const day = date_(row[1], labels[1], zone);
    if (!day) throw new Error('第 ' + (i + 1) + ' 列日期格式錯誤');
    if (!day.startsWith(month + '-')) continue;
    normalized.push({
      staff_id:labels[0], day,
      start:time_(row[2], labels[2], zone), end:time_(row[3], labels[3], zone),
      qualifications:labels[4].split(/[,，、]/).map(value => value.trim()).filter(Boolean)
    });
  }
  return {month, rows:normalized};
}
function date_(value, label, zone) {
  if (value instanceof Date) return Utilities.formatDate(value, zone, 'yyyy-MM-dd');
  const match = label.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (!match) return '';
  return match[1] + '-' + match[2].padStart(2, '0') + '-' + match[3].padStart(2, '0');
}
function time_(value, label, zone) {
  if (/^24:00(?::00)?$/.test(label)) return '24:00';
  const match = label.match(/^(\d{1,2}):(\d{2})(?::00)?$/);
  if (match) return match[1].padStart(2, '0') + ':' + match[2];
  if (value instanceof Date) return Utilities.formatDate(value, zone, 'HH:mm');
  return label;
}
function syncScheduled() {
  const config = PropertiesService.getScriptProperties();
  const url = config.getProperty('PAWMATE_IMPORT_URL');
  const secret = config.getProperty('SHEETS_SECRET');
  if (!url || !secret) throw new Error('缺少 PAWMATE_IMPORT_URL 或 SHEETS_SECRET');
  const stamp = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
  const [year, month] = stamp.split('-').map(Number);
  const next = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 7);
  const errors = [];
  for (const target of [stamp, next]) {
    try {
      let data;
      try { data = versionedMonth_(target, config); }
      catch (error) { data = {month:target, source_error:error.message}; }
      const response = UrlFetchApp.fetch(url, {
        method:'post', contentType:'application/json', headers:{Authorization:'Bearer ' + secret},
        payload:JSON.stringify(data), muteHttpExceptions:true
      });
      if (response.getResponseCode() >= 300) errors.push(target + '：' + response.getContentText());
    } catch (error) {
      errors.push(target + '：' + error.message);
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
}
function installDailyTrigger() {
  if (!ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === 'syncScheduled')) {
    ScriptApp.newTrigger('syncScheduled').timeBased().inTimezone('Asia/Taipei').atHour(5).everyDays(1).create();
  }
}
