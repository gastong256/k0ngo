import test from 'node:test';
import assert from 'node:assert/strict';
import {getOverview} from '../lib/overview.js';
import {fetchTransactions} from '../lib/koios.js';
import {ALLOWLIST,POLICIES} from '../lib/pilot.js';
const all=[...ALLOWLIST];
import {provider} from './provider.mjs';
test('all six fixed public hashes are included in query',()=>assert.equal(all.length,6));
test('API models published outcomes separately from queried inclusion',async()=>{
 const r=await getOverview(provider());assert.equal(r.policies.length,2);assert.equal(r.policies[0].status,'transaction_inclusion_confirmed');assert.equal(r.policies[1].publishedOutcome,'Reserve returned');assert.equal(r.policies[1].transactions.length,3);
});
test('block mismatch never becomes confirmed',async()=>{const r=await getOverview(provider(d=>d.tx_info.find(t=>t.tx_hash===POLICIES[0].transactions.terminal).block_height=1));assert.equal(r.policies[0].status,'metadata_mismatch')});
test('unknown transaction hash rejected at boundary',async()=>await assert.rejects(()=>fetchTransactions(['a'.repeat(64)],provider()),/Unsupported/));
test('provider outage fails closed',async()=>await assert.rejects(()=>getOverview(async()=>{throw new Error('down')}),/unreachable/));
