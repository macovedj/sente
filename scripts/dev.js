import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname,resolve,sep } from 'node:path';
import { build } from './build.js';
import worker, { FriendCalls } from '../worker.js';

await build();
const explicitPort=process.argv.indexOf('--port');
const port=Number(explicitPort>=0?process.argv[explicitPort+1]:process.env.PORT||5173);
const root=resolve('dist');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.webmanifest':'application/manifest+json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.txt':'text/plain; charset=utf-8'};
const assets={async fetch(req){
  try {
    const path=decodeURIComponent(new URL(req.url).pathname);
    const file=resolve(root,`.${path==='/'?'/index.html':path}`);
    if (!file.startsWith(root+sep)) return new Response('Not found',{status:404});
    const extra=path==='/sw.js'||path==='/manifest.webmanifest'?{'cache-control':'no-cache'}:{};
    return new Response(await readFile(file),{headers:{'content-type':types[extname(file)]||'application/octet-stream',...extra}});
  } catch { return new Response('Not found',{status:404}); }
}};
const localCalls=new FriendCalls();
const friendCallsBinding={idFromName:name=>name,get:()=>({fetch:(input,init)=>localCalls.fetch(new Request(input,init))})};
createServer(async (req,res)=>{
  try {
    const url=new URL(req.url,`http://${req.headers.host}`);
    const chunks=[];
    if(req.method!=='GET'&&req.method!=='HEAD') for await (const chunk of req) chunks.push(chunk);
    const body=chunks.length?Buffer.concat(chunks):undefined;
    const result=await worker.fetch(new Request(url,{method:req.method,headers:req.headers,body}),{...process.env,ASSETS:assets,FRIEND_CALLS:friendCallsBinding});
    for(const [name,value] of result.headers) if(name!=='set-cookie') res.setHeader(name,value);
    const cookies=result.headers.getSetCookie();
    if(cookies.length) res.setHeader('set-cookie',cookies);
    res.statusCode=result.status;
    res.end(req.method==='HEAD'?undefined:Buffer.from(await result.arrayBuffer()));
  } catch { res.writeHead(500); res.end('Preview error'); }
}).listen(port,'0.0.0.0',()=>console.log(`GoTogether preview: http://localhost:${port} (restart to rebuild)`));
