export class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function requireThat(condition,status,message) {
  if (!condition) throw new Problem(status,message);
}
export const json = (data, status=200, headers={}) => Response.json(data, {
  status, headers:{'Cache-Control':'no-store',...headers}
});
export const id = () => crypto.randomUUID();
export const now = () => Date.now();
export const clean = (value, max=120) => typeof value === 'string' ? value.trim().slice(0,max) : '';
export const readJson = async req => {
  try {
    const data = JSON.parse(await readText(req, 200_000));
    requireThat(data && typeof data === 'object' && !Array.isArray(data),400,'請提供 JSON 物件');
    return data;
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(400,'JSON 格式錯誤');
  }
};
export async function readBytes(req, max) {
  requireThat(req.body && Number(req.headers.get('content-length') || 0) <= max,413,'資料超過大小上限');
  const reader = req.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const {done,value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Problem(413,'資料超過大小上限');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.byteLength; }
  return bytes;
}
export const readText = async (req,max) => new TextDecoder().decode(await readBytes(req,max));
export const hex = bytes => [...new Uint8Array(bytes)].map(n => n.toString(16).padStart(2,'0')).join('');
const encode = value => new TextEncoder().encode(value);
export const digest = async value => hex(await crypto.subtle.digest('SHA-256',encode(value)));
export async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw',encode(password),'PBKDF2',false,['deriveBits']);
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2',salt:encode(salt),iterations:100_000,hash:'SHA-256'},key,256));
}
export async function signature(key,value) {
  const secret = await crypto.subtle.importKey('raw',encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC',secret,
    typeof value === 'string' ? encode(value) : value))));
}
export function same(a,b) {
  const left=encode(a), right=encode(b);
  let difference=left.length ^ right.length;
  for (let i=0; i<left.length; i++) difference |= left[i] ^ (right[i] ?? 0);
  return difference === 0;
}
export function database(db) {
  const stmt = (sql,...args) => args.length ? db.prepare(sql).bind(...args) : db.prepare(sql);
  return {
    stmt, one:(sql,...args) => stmt(sql,...args).first(),
    all:async (sql,...args) => (await stmt(sql,...args).all()).results,
    run:(sql,...args) => stmt(sql,...args).run(), batch:items => db.batch(items),
    audit:(actor,action,subject,result='ok') => stmt(
      'INSERT INTO audit(actor,action,subject,at,result) VALUES (?,?,?,?,?)',actor,action,subject,now(),result),
    guard:(sql,...args) => stmt('INSERT INTO write_guard SELECT CASE WHEN EXISTS('+sql+') THEN 1 ELSE 0 END',...args),
    resetGuard:() => stmt('DELETE FROM write_guard')
  };
}
export const isConflict = error => /CHECK constraint failed: ok|UNIQUE constraint failed/.test(error.message);
export const role = (actor, ...roles) => requireThat(actor && roles.includes(actor.role),403,'此帳號無權執行這項操作');
export const accountId = /^[A-Za-z0-9_-]{2,40}$/;
export const settings = store => store.one('SELECT * FROM settings WHERE id=1');
export const manager = actor => role(actor,'owner','manager');
export function supervisor(actor) { return actor.role === 'owner' || actor.role === 'manager'; }
