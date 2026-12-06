import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext,runInContext} from 'node:vm';
import {test} from 'node:test';

const source=readFileSync(new URL('../examples/Code.gs',import.meta.url),'utf8');
test('Apps Script 驗證密鑰、選取指定月份，並遞交排程同步結果',()=>{
  const pushed=[];
  const values=[
    ['員工 ID','日期','班次開始','班次結束','照護資格'],
    ['amy','2026/12/6','8:00','24:00','basic、medication'],
    ['bo','2027-01-02','09:00','18:00','basic']
  ];
  const properties={SPREADSHEET_ID:'mock-sheet',SHEETS_SECRET:'mock-secret',PAWMATE_IMPORT_URL:'https://example.test/api/sheets/import'};
  const context=createContext({
    Date:class extends Date { static now() { return 1_796_486_400_000; } },
    Utilities:{formatDate:()=> '2026-12'},
    ContentService:{MimeType:{JSON:'json'},createTextOutput:text=>({setMimeType:()=>text})},
    PropertiesService:{getScriptProperties:()=>({
      getProperty:key=>properties[key] || null,
      setProperty:(key,value)=>{properties[key]=value;}
    })},
    LockService:{getScriptLock:()=>({waitLock:()=>{},releaseLock:()=>{}})},
    SpreadsheetApp:{openById:id=>{
      assert.equal(id,'mock-sheet');
      return {getSpreadsheetTimeZone:()=> 'Asia/Taipei',getSheetByName:name=>{
        assert.equal(name,'排班');
        return {getDataRange:()=>({getValues:()=>values,getDisplayValues:()=>values})};
      }};
    }},
    UrlFetchApp:{fetch:(url,options)=>{
      assert.equal(options.headers.Authorization,'Bearer mock-secret');
      pushed.push({url,body:JSON.parse(options.payload)});
      return {getResponseCode:()=>200};
    }}
  });
  runInContext(source,context);
  const response=secret=>JSON.parse(context.doPost({postData:{contents:JSON.stringify({month:'2026-12',secret})}}));
  assert.equal(response('wrong').ok,false);
  assert.deepEqual(response('mock-secret'),{ok:true,month:'2026-12',source_version:1_796_486_400_000,rows:[
    {staff_id:'amy',day:'2026-12-06',start:'08:00',end:'24:00',qualifications:['basic','medication']}
  ]});
  context.syncScheduled();
  assert.deepEqual(pushed.map(item=>item.body.month),['2026-12','2027-01']);
  assert.deepEqual(pushed.map(item=>item.body.rows[0].staff_id),['amy','bo']);
  assert.deepEqual(pushed.map(item=>item.body.source_version),[1_796_486_400_001,1_796_486_400_002]);
});
