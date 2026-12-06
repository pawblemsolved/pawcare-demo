import {copyFile,mkdir} from 'node:fs/promises';
const root=new URL('../',import.meta.url);
await mkdir(new URL('dist/frontend/',root),{recursive:true});
for (const file of ['index.html','frontend/pawmate.mjs','frontend/pawmate.css','_worker.js','_headers']) {
  await copyFile(new URL(file,root),new URL('dist/'+file,root));
}
console.log('Cloudflare Pages 靜態輸出：dist/');
