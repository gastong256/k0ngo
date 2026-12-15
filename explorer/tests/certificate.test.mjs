import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {getOverview} from '../lib/overview.js';
import {verifyClaim,signingBytes} from '../lib/certificate.js';
import {POLICIES} from '../lib/pilot.js';
import {provider,captured} from './provider.mjs';
import vector from './fixtures/vector.json' with {type:'json'};

function redeemer(data) {
  return data.tx_info.find(t=>t.tx_hash===POLICIES[0].transactions.terminal)
    .plutus_contracts.find(c=>c.input.redeemer.purpose==='spend').input.redeemer.datum.value;
}
test('v2 Go/Mesh preprod vector matches exact domain and bytes',()=>{
  assert.equal(signingBytes(vector.event).toString('hex'),vector.messageHex);
});
test('archived contexts and proof streams match their exact checksums',()=>{
  for(const p of POLICIES){
    const read=f=>readFileSync(new URL('../public/evidence/'+p.id+'/'+f,import.meta.url));
    for(const file of ['context.json','proofs.slots']) {
      assert.equal(createHash('sha256').update(read(file)).digest('hex'),JSON.parse(read('sha256.json'))[file]);
    }
    assert.equal(read('proofs.slots').length,52840);
    assert.equal(JSON.parse(read('context.json')).poolId,p.poolId);
  }
});
test('genuine claim Ed25519, no signed expiry or browser replay',async()=>{
  const [a,b]=(await getOverview(provider())).policies;
  assert.equal(a.evidence.status,'certificate_signature_verified');
  assert.equal(a.evidence.certificate.signature,redeemer(captured).fields[1].bytes);
  assert.equal(a.evidence.certificate.event.result,0);
  assert.equal(b.evidence.status,'public_certificate_unavailable');
  assert.equal(b.evidence.certificate,undefined);
  assert.equal(a.nativeReplay,'not_performed');
});
test('reject every changed field including network, K class, key, anchor, reset and proof',()=>{
  for(let i=0;i<16;i++){
    const action=structuredClone(redeemer(captured));
    const field=action.fields[0].fields[i];
    if ('int' in field) field.int++;
    else field.bytes='aa'.repeat(field.bytes.length/2);
    assert.equal(verifyClaim(action,POLICIES[0]).status,'invalid');
  }
  for(const p of [POLICIES[1],{...POLICIES[0],k:126},{...POLICIES[0],policyId:POLICIES[1].policyId}])
    assert.equal(verifyClaim(redeemer(captured),p).status,'invalid');
});
test('signature, payload, and malformed event fail closed in API',async()=>{
  for(const change of [a=>a.fields[1].bytes='00'.repeat(64),a=>a.fields[0].fields.pop(),
    a=>a.fields[0].fields[10].bytes='00'.repeat(32),a=>a.fields[1].bytes+='a',a=>a.fields[0].extra=0]){
    const [p]=(await getOverview(provider(data=>change(redeemer(data))))).policies;
    assert.deepEqual(p.evidence,{status:'invalid'});
    assert.equal(p.financialOutputs,'verification_unavailable');
    assert.equal(p.transactions[2].observed,false);
  }
});
