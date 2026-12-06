import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import {mkdir, readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {localRuntime} from './local-runtime.mjs';

await mkdir(new URL('../.local/',import.meta.url),{recursive:true});
const runtime=await localRuntime(fileURLToPath(new URL('../.local/pawmate-v1.sqlite',import.meta.url)),
  {MOCK_TODAY:process.env.PAWMATE_MOCK_TODAY,MOCK_FAIL_ONCE:process.env.PAWMATE_MOCK_FAIL_ONCE});
const files={
  '/':['../index.html','text/html; charset=utf-8'],
  '/index.html':['../index.html','text/html; charset=utf-8'],
  '/frontend/pawmate.css':['../frontend/pawmate.css','text/css; charset=utf-8'],
  '/frontend/pawmate.mjs':['../frontend/pawmate.mjs','text/javascript; charset=utf-8']
};
const host='127.0.0.1';
const port=Number(process.env.PAWMATE_PORT || 4173);
const server=createServer(async (req,res)=>{
  try {
    const origin='http://'+req.headers.host;
    const url=new URL(req.url,origin);
    const file=Object.hasOwn(files,url.pathname)?files[url.pathname]:null;
    if (file && req.method==='GET') {
      res.writeHead(200,{'Content-Type':file[1],'Cache-Control':'no-store'});
      res.end(await readFile(new URL(file[0],import.meta.url)));
    } else if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/')) {
      const options={method:req.method,headers:req.headers};
      if (!['GET','HEAD'].includes(req.method)) Object.assign(options,{body:Readable.toWeb(req),duplex:'half'});
      const response=await runtime.fetch(new Request(url,options));
      res.writeHead(response.status,Object.fromEntries(response.headers));
      if (response.body) Readable.fromWeb(response.body).pipe(res);
      else res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  } catch (error) {
    console.error(error);
    res.writeHead(500);
    res.end();
  }
});
server.listen(port,host,()=>console.log('Pawmate 本機預覽： http://'+host+':'+port+'/'));
