import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import worker from '../worker/index.mjs';
import {businessDate} from '../worker/domain.mjs';
import {passwordHash, id} from '../worker/store.mjs';

export const example=JSON.parse(readFileSync(new URL('../examples/schedule.json',import.meta.url),'utf8'));
export const accounts=[
  {id:'owner',name:'旅館老闆',role:'owner',password:'pawcare-owner-2026'},
  {id:'manager',name:'林店長',role:'manager',password:'pawcare-manager-2026'},
  {id:'amy',name:'Amy',role:'staff',password:'pawcare-amy-2026'},
  {id:'bo',name:'Bo',role:'staff',password:'pawcare-bo-2026'}
];

function d1(db) {
  function prepare(sql, params=[]) {
    return {
      bind:(...values)=>prepare(sql,values),
      first:async()=>db.prepare(sql).get(...params) || null,
      all:async()=>({results:db.prepare(sql).all(...params)}),
      run:async()=>({success:true,meta:{changes:Number(db.prepare(sql).run(...params).changes)}}),
      perform:()=>db.prepare(sql).run(...params)
    };
  }
  return {
    prepare,
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const results=statements.map(stmt=>({success:true,meta:{changes:Number(stmt.perform().changes)}}));
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
  };
}
function media(db) {
  db.exec('CREATE TABLE IF NOT EXISTS local_media (key TEXT PRIMARY KEY, body BLOB NOT NULL, content_type TEXT NOT NULL)');
  return {
    async put(key,body,{httpMetadata}) {
      db.prepare('INSERT INTO local_media VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET body=excluded.body,content_type=excluded.content_type').run(key,body,httpMetadata.contentType);
    },
    async get(key) {
      const row=db.prepare('SELECT * FROM local_media WHERE key=?').get(key);
      return row?{body:row.body,httpMetadata:{contentType:row.content_type}}:null;
    },
    async delete(key) { db.prepare('DELETE FROM local_media WHERE key=?').run(key); }
  };
}
let sampleVersion=0;
export function sampleFor(month) {
  const last=new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).getUTCDate();
  sampleVersion=Math.max(Date.now(),sampleVersion+1);
  return {month,source_version:sampleVersion,rows:Array.from({length:last},(_,index)=>example.rows.map(row=>({
    ...row,day:month+'-'+String(index+1).padStart(2,'0')
  }))).flat()};
}
export async function localRuntime(filename=':memory:',options={}) {
  const db=new DatabaseSync(filename);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
  db.exec('CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY)');
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='staff'").get()) {
    db.prepare('INSERT OR IGNORE INTO local_migrations VALUES (?)').run('0001.sql');
  }
  const migrations=new URL('../worker/migrations/',import.meta.url);
  for (const name of readdirSync(migrations).filter(name=>name.endsWith('.sql')).sort()) {
    if (db.prepare('SELECT 1 FROM local_migrations WHERE name=?').get(name)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(readFileSync(new URL(name,migrations),'utf8'));
      db.prepare('INSERT INTO local_migrations VALUES (?)').run(name);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  for (const staff of accounts) {
    if (db.prepare('SELECT 1 FROM staff WHERE id=?').get(staff.id)) continue;
    const salt=id();
    const password=await passwordHash(staff.password,salt);
    db.prepare('INSERT OR IGNORE INTO staff VALUES (?,?,?,?,?,1)').run(staff.id,staff.name,staff.role,salt,password);
  }
  const env={DB:d1(db),MEDIA:media(db),MODE:'mock',
    LINE_CHANNEL_SECRET:'local-only-line-secret',
    SHEETS_SECRET:'local-only-sheets-secret',
    MEDIA_SIGNING_SECRET:'local-only-media-secret',
    MOCK_SHEETS:async month=>sampleFor(month),
    ...options};
  return {db,env,fetch:req=>worker.fetch(req,env),today:()=>businessDate(env)};
}
