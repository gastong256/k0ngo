import test from 'node:test';
import assert from 'node:assert/strict';
import {getOverview} from '../lib/overview.js';
import {POLICIES,ALLOWLIST} from '../lib/pilot.js';
import {provider} from './provider.mjs';

test('GET-only fixed upstream, two captured histories and four receipt kinds',async()=>{
  const mock=provider();
  const r=await getOverview((url,init)=>{
    assert.equal(new URL(url).origin,'https://preprod.koios.rest');
    assert.equal(init.method,'GET');
    assert.equal(init.redirect,'error');
    assert.ok(init.signal instanceof AbortSignal);
    if(url.includes('/tx_info')) for(const hash of ALLOWLIST) assert.ok(url.includes(hash));
    return mock(url);
  });
  for(const [i,p] of r.policies.entries()){
    assert.equal(p.financialOutputs,'indexed_outputs_match');
    assert.equal(p.financialSettlement,'not_independently_verified');
    assert.ok(p.transactions.every(t=>t.observed));
    const [,purchase,terminal]=p.transactions;
    const [premium,fee]=purchase.outputs.payments;
    const [payment]=terminal.outputs.payments;
    assert.deepEqual([premium.lovelace,fee.lovelace,payment.lovelace],['3000000','2000000','20000000']);
    assert.equal(premium.address,fee.address);
    assert.equal(payment.address===premium.address,i===1);
    assert.equal(payment.kind,i?'Reserve return':'Payout');
    assert.equal(terminal.blockHeight,[5528131,5528812][i]);
  }
});
const output=(t,n=0)=>t.outputs.find(u=>u.tx_index===n);
const mutations={
  'metadata height':t=>t.block_height++,
  'metadata block':t=>t.block_hash='a'.repeat(64),
  'metadata slot':t=>t.absolute_slot++,
  'metadata time':t=>t.tx_timestamp++,
  'metadata index':t=>t.tx_block_index=-1,
  'fee':t=>t.fee='1',
  'script failed':t=>t.plutus_contracts[0].valid_contract=false,
  'unknown verdict':t=>delete t.plutus_contracts[0].valid_contract,
  'missing purpose':t=>t.plutus_contracts.pop(),
  'wrong action':t=>t.plutus_contracts[0].input.redeemer.datum.value.constructor=9,
  'address':t=>output(t).payment_addr.bech32+='a',
  'quantity':t=>output(t).value='19999999',
  'unsafe quantity':t=>output(t).value=1e19,
  'duplicate payment':t=>t.outputs.push(output(t)),
  'datum version or terms':t=>output(t).inline_datum.value.fields[0]={int:1},
  'input':t=>t.inputs[0].tx_index++,
  'collateral':t=>t.collateral_output.value='2',
  'time window':t=>t.invalid_before=t.invalid_after,
  'mint or burn':t=>t.assets_minted=[{quantity:'0'}],
};
for (const [label,change] of Object.entries(mutations)) test('reject '+label+' in every phase',async()=>{
  for(const phase of ['funding','purchase','terminal']){
    const r=await getOverview(provider(d=>{
      for(const p of POLICIES) change(d.tx_info.find(t=>t.tx_hash===p.transactions[phase]));
    }));
    for(const p of r.policies) {
      assert.equal(p.financialOutputs,'verification_unavailable');
      assert.equal(p.transactions.find(t=>t.phase===phase).observed,false);
    }
  }
});
test('tag swaps, wrong top-up, token name, and substituted payment or policy fail',async()=>{
  for(const change of [
    t=>output(t,1).inline_datum.value.fields[2].constructor=1,
    t=>output(t,2).inline_datum.value.fields[3].int=1,
    t=>output(t,1).value='2999999',
    t=>output(t,2).payment_addr=output(t,3).payment_addr,
    t=>output(t).asset_list[0].asset_name='00',
    t=>output(t,1).inline_datum.value.fields[1].bytes=POLICIES[1].policyId,
  ]) {
    const r=await getOverview(provider(d=>change(d.tx_info[1])));
    assert.equal(r.policies[0].financialOutputs,'verification_unavailable');
  }
});
test('missing records, inconsistent membership and empty endpoint cannot confirm',async()=>{
  for(const change of [d=>d.tx_info=[],d=>d.blocks=[],d=>d.block_txs=[],
    d=>d.block_txs.forEach(m=>m.block_height++),d=>d.blocks.forEach(b=>b.abs_slot++)]) {
    const r=await getOverview(provider(change));
    assert.ok(r.policies.every(p=>p.transactions.every(t=>!t.observed)));
  }
});
test('duplicate, substituted hash or inconsistent tip abort batch',async()=>{
  for(const change of [d=>d.tx_info.push(d.tx_info[0]),d=>d.tx_info[0].tx_hash='a'.repeat(64),
    d=>d.tip[0].block_no=2,d=>d.tip=[]]) await assert.rejects(getOverview(provider(change)));
});
for(const [label,reply] of Object.entries({
  '429':()=>new Response(null,{status:429}),
  '404':()=>new Response(null,{status:404}),
  'timeout':()=>{throw new DOMException('Timed out','TimeoutError')},
  'invalid JSON':()=>new Response('[',{headers:{'Content-Type':'application/json'}}),
  'oversize stream':()=>Response.json(['a'.repeat(300000)]),
  'object':()=>Response.json({}),
})) test('provider fails closed on '+label,async()=>assert.rejects(getOverview(async()=>reply())));

// Decode the fixed Cardano base and enterprise address payloads separately
// from the provider's payment_addr.cred. Equal strings alone cannot establish
// that a recorded address matches both credentials in the release.
test('receipt Bech32 payloads match catalog and release credentials',async()=>{
  function payload(address) {
    assert.ok(address.startsWith('addr_test1'));
    const bits=Array.from(address.slice(10,-6),c=>{
      const n='qpzry9x8gf2tvdw0s3jn54khce6mua7l'.indexOf(c);
      assert.ok(n>=0);
      return n.toString(2).padStart(5,'0');
    }).join('');
    return Buffer.from(bits.match(/.{8}/g).map(byte=>parseInt(byte,2))).toString('hex');
  }
  const buyer='00'+'92dbed78809879cdce8980fb007d82db4065a991d4787bd99cb952da'+'ff9668c4dd34827757909ae3ccf21a47c116bbb255beff8635ce7022';
  const providerBase='00'+'44cca54ff577c7e48ad5ecf3387c6ab2a0b348c4e167943bbcf8b7fa'+'a9e4b631b5a8254deab73b0764940f3d52bc3007351fd13503cbf1ce';
  const {captured}=await import('./provider.mjs');
  const r=await getOverview(provider());
  for(const p of r.policies) {
    const active=output(captured.tx_info.find(t=>t.tx_hash===p.transactions[1].hash));
    assert.equal(payload(active.payment_addr.bech32),'70'+p.policyId);
    for(const t of p.transactions) for(const u of t.outputs.payments)
      assert.equal(payload(u.address),u.kind==='Payout'?buyer:providerBase);
  }
});
