import assert from 'node:assert/strict';
import {checkOverview} from '../public/view.js';
import {POLICIES} from '../public/pilot.js';
const base=process.argv[2] || 'http://127.0.0.1:4174';
assert.match(base,/^(?:http:\/\/127\.0\.0\.1:\d{4,5}|https:\/\/k0ngo-explorer-[a-z0-9-]+\.vercel\.app)$/);
async function get(path,status=200){
  const r=await fetch(base+path,{method:'GET',redirect:'error',signal:AbortSignal.timeout(20000)});
  console.log(path.split('?')[0],r.status);
  assert.equal(r.status,status);
  if(status===404) return;
  assert.match(r.headers.get('content-type'),/^application\/json/);
  assert.match(r.headers.get('cache-control'),/no-store/);
  return r.json();
}
const health=await get('/api/health');
assert.ok(health.ok && health.readOnly);
await get('/api/tx?hash='+'a'.repeat(64),400);
for(const name of ['wallet','prepare','submit','claim','fund','accept','expire','cancel','unknown'])
  await get('/api/'+name,404);
const overview=checkOverview(await get('/api/overview'));
for(const [i,p] of overview.policies.entries()){
  assert.equal(p.status,'transaction_inclusion_confirmed');
  assert.ok(p.transactions.every(t=>t.observed));
  assert.equal(p.evidence.status,i?'public_certificate_unavailable':'certificate_signature_verified');
  console.log(p.id,p.transactions.length,p.transactions[2].blockHeight,p.financialOutputs,p.evidence.status);
  const single=await get('/api/tx?hash='+POLICIES[i].transactions.terminal);
  assert.equal(single.observed,true);
  assert.equal(single.tx.hash,POLICIES[i].transactions.terminal);
  assert.equal(single.tx.blockHeight,POLICIES[i].expectedBlock);
}
console.log('Pilot reads OK',overview.checkedAt);
