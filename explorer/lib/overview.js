import {POLICIES,ALLOWLIST,EPOCH,COVERED_SLOTS,CODE_SHA,REPO_URL,PITCH_URL,TRUST,EXPLORER_BASE} from './pilot.js';
import {fetchTransactions,fetchTip} from './koios.js';

export async function getOverview(fetchImpl=fetch) {
  const [txs,tip] = await Promise.all([fetchTransactions([...ALLOWLIST],fetchImpl),fetchTip(fetchImpl)]);
  const policies = POLICIES.map(policy => {
    const transactions = Object.entries(policy.transactions).map(([phase,hash]) => {
      const tx = txs.get(hash);
      const status = tx?.status ?? 'not_confirmed_by_provider';
      return {phase,hash,receiptUrl:EXPLORER_BASE+hash,status,
        observed:status === 'transaction_inclusion_confirmed',blockHeight:tx?.blockHeight??null,
        blockHash:tx?.blockHash??null,slot:tx?.slot??null,time:tx?.timestamp??null,feeLovelace:tx?.fee??null,
        outputs:tx?.outputs ?? {status:'verification_unavailable',payments:[]}};
    });
    const failure = transactions.find(t => !t.observed);
    const claim = txs.get(policy.transactions.terminal)?.evidence;
    let evidence = {status:'public_certificate_unavailable'};
    if (policy.id === 'small') {
      evidence = failure && claim?.status !== 'invalid' ? {status:'verification_unavailable'} : claim;
    }
    return {id:policy.id,label:policy.label,epoch:EPOCH,k:policy.k,slots:COVERED_SLOTS,
      policyId:policy.policyId,poolId:policy.poolId,publishedOutcome:policy.outcome,
      amountTestAda:20,destinationRole:policy.destination,expectedBlock:policy.expectedBlock,
      expectedTime:policy.expectedTime,status:failure?.status ?? 'transaction_inclusion_confirmed',
      financialOutputs:failure ? 'verification_unavailable' : 'indexed_outputs_match',
      evidence,
      financialSettlement:'not_independently_verified',nativeReplay:'not_performed',
      caveat:'Koios supplies decoded ledger data and script verdicts. No independent ledger or native Praos replay.',
      transactions};
  });
  return {schemaVersion:1,network:'cardano-preprod',readOnly:true,checkedAt:new Date().toISOString(),tip,
    source:'Koios Preprod /tx_info, /blocks, /block_txs',sourceUrl:'https://preprod.koios.rest/api/v1/tx_info',
    codeSha:CODE_SHA,repository:REPO_URL,pitch:PITCH_URL,trust:TRUST,policies};
}
