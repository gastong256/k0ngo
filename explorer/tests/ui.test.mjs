import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {POLICIES,CODE_SHA} from '../public/pilot.js';
import {slotsFor, checkOverview} from '../public/view.js';
import schedule from '../public/evidence/schedules.json' with {type:'json'};
import {provider} from './provider.mjs';
import {getOverview} from '../lib/overview.js';

test('archived schedules tied to exact policies, transaction IDs and slot range',()=>{
  assert.equal(slotsFor(schedule,POLICIES[0]).size,0);
  assert.equal(slotsFor(schedule,POLICIES[1]).size,126);
  for(const value of [28805,28799,29400]){
    const copy=structuredClone(schedule);
    copy.pools.large.eligibleSlotsHaskell[0]=value;
    assert.throws(()=>slotsFor(copy,POLICIES[1]));
  }
});
test('browser rejects incomplete or mismatched API success',async()=>{
  const valid=checkOverview(await getOverview(provider()));
  for(const change of [d=>d.policies.reverse(),d=>d.readOnly=false,d=>d.codeSha='wrong',
    d=>d.policies[0].transactions.pop(),d=>d.policies[1].transactions[2].blockHeight++,
    d=>d.policies[0].transactions[1].observed=false,d=>d.policies[0].evidence.status='invalid',
    d=>d.policies[0].transactions[2].outputs.payments[0].lovelace='19999999',
    d=>d.policies[0].transactions[1].hash='wrong',d=>d.policies[0].financialOutputs='invalid']){
    const doc=structuredClone(valid);
    change(doc);
    assert.throws(()=>checkOverview(doc));
  }
});
test('plain text rendering and prominent publication scope',()=>{
  const source=readFileSync('public/app.js','utf8');
  const html=readFileSync('public/index.html','utf8');
  assert.doesNotMatch(source,/innerHTML|insertAdjacentHTML|document\.write|eval\(/);
  assert.ok(html.includes(CODE_SHA));
  assert.ok(html.includes('Post-submission · public read-only explorer'));
  assert.match(html,/href="#main"/);
  assert.match(html,/aria-live="polite"/);
  assert.doesNotMatch(html,/<form|<iframe|onclick=/);
});
test('brand text pairs meet WCAG AA contrast for normal text',()=>{
  function luminance(hex){
    return hex.match(/../g).map(v=>parseInt(v,16)/255)
      .map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4)
      .reduce((sum,v,i)=>sum+v*[0.2126,0.7152,0.0722][i],0);
  }
  for(const [light,dark] of [['8a93ad','121522'],['b9c1d8','191d2c'],['c3f77d','222739'],
    ['f0f2ff','191d2c'],['c3f77d','151e13'],['f4f5fa','3e6b10'],['eceef5','121522']])
    assert.ok((luminance(light)+0.05)/(luminance(dark)+0.05)>=4.5);
});
