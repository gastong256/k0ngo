import {POLICIES,CODE_SHA} from './pilot.js';

function checkPayments(payments,policy,phase) {
  const expected = phase === 'purchase' ? [['Provider premium','3000000'],['Service fee','2000000']] :
    phase === 'terminal' ? [[policy.id === 'small' ? 'Payout' : 'Reserve return','20000000']] : [];
  if (!Array.isArray(payments) || payments.length !== expected.length) throw Error('Missing payment');
  for (const [i,[kind,value]] of expected.entries()) {
    const entry = payments[i];
    if (entry.kind !== kind || entry.lovelace !== value || entry.index !== (phase==='terminal'?0:i+1) ||
        typeof entry.address !== 'string' || !/^addr_test1[a-z0-9]{98}$/.test(entry.address))
      throw Error('Invalid payment');
  }
}

export function checkOverview(data) {
  if (data?.network !== 'cardano-preprod' || data.schemaVersion !== 1 || data.readOnly !== true ||
      data.codeSha !== CODE_SHA || !Number.isFinite(Date.parse(data.checkedAt)) ||
      !Array.isArray(data.policies) || data.policies.length !== 2) throw Error('Invalid overview');
  for (const [i,p] of POLICIES.entries()) {
    const live = data.policies[i];
    if (live.id !== p.id || live.poolId !== p.poolId || live.policyId !== p.policyId ||
        live.epoch !== 48 || live.k !== p.k || live.slots !== 600 || live.amountTestAda !== 20 ||
        !Array.isArray(live.transactions) || live.transactions.length !== 3) throw Error('Unknown policy');
    const complete = live.status === 'transaction_inclusion_confirmed';
    for (const [j,[phase,hash]] of Object.entries(p.transactions).entries()) {
      const t = live.transactions[j];
      if (t.observed) checkPayments(t.outputs.payments,p,phase);
      if (t.phase !== phase || t.hash !== hash || typeof t.observed !== 'boolean' ||
          (complete && !t.observed) || (t.observed && (t.status !== 'transaction_inclusion_confirmed' ||
          t.outputs.status !== 'indexed_outputs_match' || !Number.isSafeInteger(t.blockHeight) ||
          !Number.isSafeInteger(t.slot) || t.slot <= 0 || t.blockHeight <= 0 ||
          typeof t.feeLovelace !== 'string' || !Number.isSafeInteger(t.time) || t.time !== 1655769600+t.slot-86400 ||
          !/^[a-f0-9]{64}$/.test(t.blockHash) || !/^[1-9][0-9]{0,8}$/.test(t.feeLovelace) ||
          (phase === 'terminal' && t.blockHeight !== p.expectedBlock)))) throw Error('Receipt mismatch');
    }
    if (complete && (live.financialOutputs !== 'indexed_outputs_match' ||
        (p.id === 'small' && (live.evidence.status !== 'certificate_signature_verified' ||
        live.evidence.domain !== 'K0NGO/EVENT/2' || live.evidence.source !== p.transactions.terminal || live.evidence.certificate.event.pool !== p.poolId ||
        live.evidence.certificate.event.result !== 0 || live.evidence.certificate.event.epoch !== '48' ||
        !/^[a-f0-9]{128}$/.test(live.evidence.certificate.signature))))) throw Error('Invalid result');
  }
  return data;
}

export function slotsFor(schedule,p) {
  const row = schedule.pools[p.id], slots = row.eligibleSlotsHaskell;
  if (schedule.epoch !== 48 || row.policyId !== p.policyId || row.acceptanceTx !== p.transactions.purchase ||
      !Array.isArray(slots) || slots.length !== p.k || slots.some((s,i) =>
        !Number.isInteger(s) || s < 28800 || s >= 29400 || (i && s <= slots[i-1]))) throw Error('Invalid slots');
  return new Set(slots);
}
