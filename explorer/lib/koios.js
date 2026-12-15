import { verifyClaim } from './certificate.js';
import { ALLOWLIST, POLICIES } from './pilot.js';
import { timeAt, checkOutputs } from './ledger.js';
import pins from './receipts.json' with { type:'json' };

const BASE = 'https://preprod.koios.rest/api/v1/';
const positive = n => Number.isSafeInteger(n) && n > 0;
export class ProviderFailure extends Error {
  constructor(message = 'Provider data unavailable.', status = 503) {
    super(message);
    this.status = status;
  }
}

async function read(fetchImpl, path, limit) {
  let response;
  try {
    response = await fetchImpl(BASE+path, {method:'GET', redirect:'error', cache:'no-store',
      headers:{accept:'application/json'}, signal:AbortSignal.timeout(12000)});
  } catch { throw new ProviderFailure('Preprod provider is temporarily unreachable.'); }
  if (response.status !== 200 || !/^application\/json\b/i.test(response.headers.get('content-type')) ||
      Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new ProviderFailure();
  }
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > limit) throw new ProviderFailure();
    parts.push(part);
  }
  const rows = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));
  if (!Array.isArray(rows)) throw new ProviderFailure();
  return rows;
}

function index(rows, key, expected) {
  const result = new Map();
  for (const row of rows) {
    if (!row || !expected.includes(row[key]) || result.has(row[key])) throw new ProviderFailure();
    result.set(row[key],row);
  }
  return result;
}
export async function fetchTransactions(hashes, fetchImpl=fetch) {
  if (!Array.isArray(hashes) || !hashes.length || hashes.length > 6 ||
      new Set(hashes).size !== hashes.length || hashes.some(h => !ALLOWLIST.has(h))) {
    throw new ProviderFailure('Unsupported transaction query.',400);
  }
  const heights = hashes.map(h => pins[h].height);
  const list = ids => encodeURIComponent('{'+ids.join(',')+'}');
  const [rows,blocks,members] = await Promise.all([
    read(fetchImpl,'tx_info?_tx_hashes='+list(hashes)+'&_inputs=true&_assets=true&_scripts=true',256*1024),
    read(fetchImpl,'blocks?block_height=in.('+heights+')&select=hash,block_height,abs_slot,tx_count',8192),
    read(fetchImpl,'block_txs?_block_hashes='+list(hashes.map(h => pins[h].block))+'&tx_hash=in.('+hashes+')',8192),
  ]);
  const byHeight = index(blocks,'block_height',heights);
  const membership = index(members,'tx_hash',hashes);
  const result = new Map();
  for (const [hash,t] of index(rows,'tx_hash',hashes)) {
    const pin = pins[hash], b = byHeight.get(pin.height), m = membership.get(hash);
    const policy = POLICIES.find(p => Object.values(p.transactions).includes(hash));
    const phase = Object.keys(policy.transactions).find(k => policy.transactions[k] === hash);
    if (!b || !m || b.hash !== pin.block || b.abs_slot !== pin.slot ||
        !positive(b.tx_count) || b.tx_count > 4096 || !Number.isSafeInteger(t.tx_block_index) ||
        t.tx_block_index < 0 || t.tx_block_index >= b.tx_count ||
        m.block_hash !== pin.block || m.block_height !== pin.height || m.block_time !== timeAt(pin.slot) ||
        t.block_hash !== pin.block || t.block_height !== pin.height || t.absolute_slot !== pin.slot ||
        t.tx_timestamp !== timeAt(pin.slot) || t.epoch_no !== 331 || m.epoch_no !== 331 ||
        t.fee !== pin.fee || (phase === 'terminal' && pin.height !== policy.expectedBlock)) {
      result.set(hash,{hash,status:'metadata_mismatch'});
      continue;
    }
    let outputs = checkOutputs(t,policy,phase);
    let evidence;
    if (phase === 'terminal' && policy.id === 'small') {
      const spend = Array.isArray(t.plutus_contracts) &&
        t.plutus_contracts.find(c => c?.input?.redeemer?.purpose === 'spend');
      evidence = verifyClaim(spend?.input?.redeemer?.datum?.value,policy);
      if (evidence.status === 'invalid') outputs = {status:'verification_unavailable',payments:[]};
      else if (outputs.status !== 'indexed_outputs_match') evidence = undefined;
    }
    result.set(hash,{hash,blockHeight:pin.height,blockHash:pin.block,slot:pin.slot,
      timestamp:t.tx_timestamp,fee:t.fee,outputs,evidence,
      status:outputs.status === 'indexed_outputs_match' ? 'transaction_inclusion_confirmed' : 'verification_unavailable'});
  }
  return result;
}

export async function fetchTip(fetchImpl=fetch) {
  const rows = await read(fetchImpl,'tip',4096);
  const t = rows[0];
  if (rows.length !== 1 || !positive(t.abs_slot) || !positive(t.block_no) ||
      t.block_height !== t.block_no || t.block_time !== timeAt(t.abs_slot) ||
      t.block_no < 5528812 || t.abs_slot < 141580660) throw new ProviderFailure();
  return {slot:t.abs_slot,height:t.block_no};
}
