import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {GET as overview} from './api/overview.js';
import {GET as tx} from './api/tx.js';
import {GET as health} from './api/health.js';
import config from './vercel.json' with {type:'json'};

const types={'.woff2':'font/woff2','.json':'application/json','.txt':'text/plain',
  '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.svg':'image/svg+xml','.png':'image/png','.slots':'application/octet-stream'};
const routes=new Map([['/api/overview',overview],['/api/tx',tx],['/api/health',health]]);
const assets=/^\/(?:index\.html|styles\.css|(?:app|view|pilot)\.js|assets\/[a-z0-9-]+\.(?:png|svg)|fonts\/[a-z-]+(?:\.woff2|-LICENSE\.txt)|evidence\/(?:schedules\.json|(?:small|large)\/(?:context\.json|sha256\.json|proofs\.slots)))$/;

export function localServer() {
  return createServer({requestTimeout:15000,headersTimeout:10000},async(req,res)=>{
    for (const {key,value} of config.headers[0].headers) res.setHeader(key,value);
    res.setHeader('Cache-Control','no-store');
    const port=req.socket.localPort;
    if (!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host)) return res.writeHead(403).end();
    if (req.method!=='GET') return res.writeHead(405,{Allow:'GET'}).end();
    if (req.url.length>512 || !/^\/(?!\/)/.test(req.url) || req.url.includes('\\'))
      return res.writeHead(400).end();
    try {
      const url=new URL(req.url,'http://'+req.headers.host);
      if (routes.has(url.pathname)) {
        const request=new Request(url,{headers:req.headers});
        const response=await routes.get(url.pathname)(request);
        response.headers.forEach((v,k)=>res.setHeader(k,v));
        return res.writeHead(response.status).end(Buffer.from(await response.arrayBuffer()));
      }
      const path=url.pathname==='/'?'/index.html':url.pathname;
      if (!assets.test(path)) return res.writeHead(404).end('Not found');
      const bytes=await readFile(new URL('./public'+path,import.meta.url));
      res.writeHead(200,{'Content-Type':types[extname(path)],'Cache-Control':'no-cache'}).end(bytes);
    } catch {res.writeHead(404,{'Content-Type':'text/plain'}).end('Not found');}
  });
}
if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const port=Number(process.env.PORT||4174);
  localServer().listen(port,'127.0.0.1',()=>console.log('K0NGO Explorer http://127.0.0.1:'+port));
}
