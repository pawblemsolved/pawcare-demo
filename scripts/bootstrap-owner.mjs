import {accountId,id,passwordHash} from '../worker/store.mjs';

const [user,name]=process.argv.slice(2);
const password=(await new Response(process.stdin).text()).trim();
if (!accountId.test(user || '') || !name?.trim() || name.length>80 || password.length<12 || password.length>128) {
  console.error('使用方式：從標準輸入提供 12–128 字元密碼，執行 node scripts/bootstrap-owner.mjs OWNER_ID "NAME"');
  process.exit(1);
}
const quoted=value=>"'"+value.replaceAll("'","''")+"'";
const salt=id();
const hash=await passwordHash(password,salt);
console.log("INSERT INTO staff (id,name,role,salt,password,active) SELECT "+[user,name.trim(),'owner',salt,hash].map(quoted).join(',')+",1 WHERE NOT EXISTS (SELECT 1 FROM staff WHERE role='owner' AND active=1);");
