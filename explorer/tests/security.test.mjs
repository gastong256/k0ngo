import test from 'node:test';
import assert from 'node:assert/strict';
import {localServer} from '../dev-server.mjs';
import {GET as health} from '../api/health.js';
import {GET as overview} from '../api/overview.js';
import {GET as tx} from '../api/tx.js';
import {readEndpoint} from '../lib/http.js';
import {ALLOWLIST} from '../lib/pilot.js';
import {readdirSync,readFileSync} from 'node:fs';
const request=(path,opts)=>new Request('https://example.org/api/'+path,opts);

test('method, query, and origin boundaries run before any upstream request',async t=>{
  const spy=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected')});
  for(const [name,handler] of Object.entries({health,overview,tx})){
    for(const method of ['HEAD','POST','PUT','PATCH','DELETE','OPTIONS']){
      const res=await handler(request(name,{method}));
      assert.equal(res.status,405);
      assert.equal(res.headers.get('allow'),'GET');
    }
    for(const headers of [{origin:'null'},{origin:'https://unrelated.example'},{'sec-fetch-site':'cross-site'}])
      assert.equal((await handler(request(name,{headers}))).status,403);
    assert.equal((await handler(request(name+'?url=https://unrelated.example'))).status,400);
  }
  const [a,b]=ALLOWLIST;
  for(const search of ['', '?hash='+a+'&hash='+b,'?hash='+a+'&x=1','?hash='+a.repeat(3),
    '?hash='+a.toUpperCase(),'?hash='+a+'%00','?hash='+'a'.repeat(64)])
    assert.equal((await tx(request('tx'+search))).status,400);
  assert.equal(spy.mock.callCount(),0);
});
test('one pending call per key, no stale fallback, bounded traffic',async()=>{
  let calls=0;
  const endpoint=readEndpoint('/api/overview',async()=>{
    if (++calls>1) throw Error('private diagnostic');
    return {ok:true};
  },{limit:2});
  const read=()=>endpoint(request('overview'));
  const pair=await Promise.all([read(),read()]);
  assert.equal(calls,1);
  for(const res of pair) assert.equal((await res.json()).ok,true);
  const failed=await read();
  assert.equal(failed.status,503);
  assert.doesNotMatch(await failed.text(),/private diagnostic|ok/);
  assert.equal(failed.headers.get('cache-control'),'no-store');
  const limited=await read();
  assert.equal(limited.status,429);
  assert.ok(Number(limited.headers.get('retry-after'))>0);
});
test('HTTP 429 upstream yields sanitized 503 from both public reads',async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response('private',{status:429}));
  for(const res of [await overview(request('overview')),await tx(request('tx?hash='+[...ALLOWLIST][0]))]){
    assert.equal(res.status,503);
    assert.equal((await res.json()).providerAvailable,false);
  }
});
test('local HTTP route allowlist and Vercel-equivalent CSP',async t=>{
  const server=localServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const get=(path,headers)=>fetch('http://127.0.0.1:'+server.address().port+path,{headers});
  for(const path of ['/','/api/health','/evidence/small/context.json','/fonts/inter.woff2']){
    const res=await get(path);
    assert.equal(res.status,200);
    assert.match(res.headers.get('content-security-policy'),/default-src 'none'.*connect-src 'self'.*form-action 'none'/);
    assert.equal(res.headers.get('x-content-type-options'),'nosniff');
    await res.arrayBuffer();
  }
  for(const name of ['submit','prepare','wallet','fund','claim','expire','accept','cancel','sign','purchase','import'])
    assert.equal((await get('/api/'+name)).status,404);
  for(const path of ['/.env','/.state','/.codex-runs/','/lib/ledger.js','/tests/fixtures/koios.json','/assets/%2e%2e%2fpackage.json'])
    assert.equal((await get(path)).status,404);
  assert.equal((await get('/api/overview',{origin:'https://evil.example'})).status,403);
});
test('deployment surface, no secrets or transaction APIs',()=>{
  assert.deepEqual(readdirSync('api').sort(),['health.js','overview.js','tx.js']);
  assert.match(readFileSync('.vercelignore','utf8'),/^\/\*\n!\/public\//);
  for(const dir of ['public','lib','api']){
    for(const entry of readdirSync(dir,{recursive:true,withFileTypes:true})){
      assert.doesNotMatch(entry.name,/^\.|\.(?:pem|skey|key|log)$/);
      if (!entry.isFile() || !/\.(js|html|json|svg)$/.test(entry.name)) continue;
      const src=readFileSync(entry.parentPath+'/'+entry.name,'utf8');
      assert.doesNotMatch(src,/PRIVATE KEY|mnemonic|submitTx|signTx|window\.cardano|process\.env|Bearer\s|https?:\/\/[^/\s]+@/i);
    }
  }
});
