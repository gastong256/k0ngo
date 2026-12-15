import { isDeepStrictEqual as equal } from 'node:util';
import { POLICIES } from './pilot.js';
import pins from './receipts.json' with { type: 'json' };
import { fingerprint } from './pins.js';

export const deployment = '0b42f816f5043a9556f5758f240a023b758f4ac7abc6d99d21ec947054914454';
export const attestor = 'ff161427a453305afeb41fbc2f81464c69f06cb1bb72801e41d1ab7345b9a6eb';
const settings = '38e2a3faaf94410b2f4de695e73dd1c7a1925ac7ae4d6dadbc9e1b5fed80c5ab';
const settingsPolicy = 'ff80e29ea8eac97f3921335d32f696f630717e93798e899d21210553';
const provider = {
  address: 'addr_test1qpzvef2074mu0ey26hk0xwrud2e2pv6gcnsk09pmhnut074fujmrrddgy4x74demqajfgrea227rqpe4rlgn2q7t788qmfa00n',
  key: '44cca54ff577c7e48ad5ecf3387c6ab2a0b348c4e167943bbcf8b7fa',
  stake: 'a9e4b631b5a8254deab73b0764940f3d52bc3007351fd13503cbf1ce',
};
const buyer = {
  address: 'addr_test1qzfdhmtcszv8nnww3xq0kqrastd5qedfj828s77enju49khlje5vfhf5sfm40yy6u0x0yxj8cytthvj4hmlcvdwwwq3qtsnths',
  key: '92dbed78809879cdce8980fb007d82db4065a991d4787bd99cb952da',
  stake: 'ff9668c4dd34827757909ae3ccf21a47c116bbb255beff8635ce7022',
};
const scripts = {
  small: 'addr_test1wr5e9ja74xddhs4paa7vanaehwjygd02h3suvx4jdg38rnc2cywz8',
  large: 'addr_test1wqrk9m4mwtzuvmgnty7mrvxc90pv9ld5akmxr97wrk04fygs63tfj',
};
export const timeAt = slot => 1655769600 + slot - 86400;
const con = (constructor, ...fields) => ({constructor, fields});
const bytes = value => ({bytes:value});
const int = value => ({int:value});
const payee = p => con(0,con(0,bytes(p.key)),con(0,con(0,con(0,bytes(p.stake)))));
const cutoff = 1797176420;
const claimUntil = 1797263012;

function requireMatch(condition) {
  if (!condition) throw new Error('Receipt mismatch');
}
function amount(s) {
  requireMatch(typeof s === 'string' && /^[1-9][0-9]{0,15}$/.test(s));
  return BigInt(s);
}
function token(list, policy, quantity, name = '4b30') {
  requireMatch(Array.isArray(list) && list.length === 1 && list[0].policy_id === policy &&
    list[0].asset_name === name && list[0].quantity === quantity);
}
function address(u, p) {
  requireMatch(u.payment_addr.bech32 === p.address && u.payment_addr.cred === p.key &&
    u.reference_script === null);
}
function state(u, p, active) {
  const terms = con(0, bytes(p.policyId), bytes(deployment), payee(provider), payee(buyer),
    payee(buyer), bytes(p.poolId), int(48), int(cutoff*1000), bytes(attestor));
  address(u, {address:scripts[p.id], key:p.policyId});
  token(u.asset_list,p.policyId,'1');
  requireMatch(u.value === '20000000' && equal(u.inline_datum.value, con(active ? 1 : 0, terms)));
}
function receipt(u, p, kind, recipient, value) {
  address(u, recipient);
  requireMatch(equal(u.asset_list,[]) && u.value === value &&
    equal(u.inline_datum.value,con(0,int(2),bytes(p.policyId),con(kind),int(0))));
  return {kind:['Provider premium','Service fee','Payout','Reserve return'][kind],
    index:u.tx_index, address:recipient.address, lovelace:value};
}

function inspect(row, p, phase) {
  const issue = phase === 'funding', accept = phase === 'purchase', exit = phase === 'terminal';
  const claim = exit && p.id === 'small';
  const payer = issue || (exit && !claim) ? provider : buyer;
  const lo = Number(amount(row.invalid_before)), hi = Number(amount(row.invalid_after));
  requireMatch(Number.isSafeInteger(hi) && lo <= row.absolute_slot && row.absolute_slot < hi);
  requireMatch(!exit ? timeAt(lo) >= 1797173674 && timeAt(hi) <= cutoff :
    claim ? timeAt(lo) >= claimUntil - 86400 && timeAt(hi) <= claimUntil : timeAt(lo) >= claimUntil);

  const outs = [...row.outputs].sort((a,b) => a.tx_index - b.tx_index);
  requireMatch(outs.length === (accept ? 4 : 2) &&
    outs.every((u,i) => u.tx_hash === row.tx_hash && u.tx_index === i));
  const sum = list => list.reduce((v,u) => v + amount(u.value),0n);
  requireMatch(sum(outs) === amount(row.total_output) && sum(row.inputs) === sum(outs)+amount(row.fee));
  const change = outs.at(-1);
  address(change,payer);
  requireMatch(equal(change.asset_list,[]) && change.inline_datum === null);
  requireMatch(row.inputs.length === (issue ? 1 : 2));
  const funds = row.inputs.find(u => u.payment_addr.bech32 === payer.address);
  address(funds,payer);
  requireMatch(equal(funds.asset_list,[]));
  if (issue) {
    requireMatch(funds.tx_hash === (p.id === 'small' ? settings : POLICIES[0].transactions.funding)
      && funds.tx_index === 1);
  }
  if (!exit) {
    const [ref] = row.reference_inputs;
    requireMatch(row.reference_inputs.length === 1 && ref.tx_hash === settings && ref.tx_index === 0);
    token(ref.asset_list,settingsPolicy,'1','73657474696e6773');
    requireMatch(equal(ref.inline_datum.value,con(0,con(0,con(0,con(0),bytes(deployment),bytes(attestor))),con(1),con(1))));
    state(outs[0],p,accept);
  } else requireMatch(equal(row.reference_inputs,[]));

  const [collateral] = row.collateral_inputs;
  const refund = row.collateral_output;
  address(collateral,payer);
  address(refund,payer);
  requireMatch(row.collateral_inputs.length === 1 && equal(collateral.asset_list,[]) &&
    refund.tx_hash === row.tx_hash && refund.tx_index === outs.length &&
    amount(collateral.value)-amount(refund.value) === (amount(row.fee)*3n+1n)/2n &&
    row.inputs.every(u => u.tx_hash !== collateral.tx_hash || u.tx_index !== collateral.tx_index));

  const contracts = row.plutus_contracts;
  requireMatch(contracts.length === (exit ? 2 : 1) &&
    contracts.every(c => c.valid_contract === true && c.script_hash === p.policyId));
  const purpose = name => contracts.find(c => c.input.redeemer.purpose === name);
  if (accept) requireMatch(equal(row.assets_minted,[]));
  else {
    token(row.assets_minted,p.policyId,issue ? '1' : '-1');
    requireMatch(equal(purpose('mint').input.redeemer.datum.value,con(issue ? 0 : 1)));
  }
  if (!issue) {
    const prior = accept ? p.transactions.funding : p.transactions.purchase;
    const input = row.inputs.find(u => u.tx_hash === prior && u.tx_index === 0);
    state(input,p,exit);
    const spend = purpose('spend');
    requireMatch(spend.address === scripts[p.id] && equal(spend.spends_input,{tx_hash:prior,tx_index:0})
      && equal(spend.input.datum.value,input.inline_datum.value));
    const action = spend.input.redeemer.datum.value;
    if (claim) requireMatch(action.constructor === 2 && action.fields.length === 2);
    else requireMatch(equal(action,con(accept ? 0 : 3)));
  }
  const payments = issue ? [] : accept ?
    [receipt(outs[1],p,0,provider,'3000000'),receipt(outs[2],p,1,provider,'2000000')] :
    [receipt(outs[0],p,claim ? 2 : 3,payer,'20000000')];
  // Any other drift in this fixed historical record requires manual review.
  requireMatch(fingerprint(row) === pins[row.tx_hash].digest);
  return payments;
}

export function checkOutputs(row, policy, phase) {
  try {
    return {status:'indexed_outputs_match',payments:inspect(row,policy,phase)};
  } catch {
    return {status:'verification_unavailable',payments:[]};
  }
}
