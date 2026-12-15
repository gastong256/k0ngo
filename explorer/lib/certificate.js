import {createPublicKey, verify} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {deployment,attestor} from './ledger.js';
import {POLICIES} from './pilot.js';
import schedule from '../public/evidence/schedules.json' with {type:'json'};
import context from '../public/evidence/small/context.json' with {type:'json'};
import sums from '../public/evidence/small/sha256.json' with {type:'json'};

// Protocol v2 EventV2.SigningBytes, restricted to integers used in these epochs.
const fields = ['version','profile','deploymentId','settlementGenesis','coveredReset','pool',
  'epoch','firstSlot','endExclusive','vrfKeyHash','contextDigest','evidenceDigest','anchorHash',
  'verifierVersion','attestorKey','result'];
const numeric = new Set(['version','profile','epoch','firstSlot','endExclusive','verifierVersion','result']);
const decimal = new Set(['epoch','firstSlot','endExclusive']);
function uint(n) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 65535) throw new Error('Unsupported event integer');
  return Buffer.from(n < 24 ? [n] : n < 256 ? [24,n] : [25,n >> 8,n & 255]);
}
export function signingBytes(event) {
  const values = fields.map(name => {
    const value = event[name];
    if (numeric.has(name)) return uint(decimal.has(name) ? Number(value) : value);
    const length = name === 'pool' ? 28 : 32;
    if (typeof value !== 'string' || value.length !== length*2 || /[^a-f0-9]/.test(value))
      throw new Error('Invalid byte string');
    return Buffer.concat([Buffer.from([0x58,length]),Buffer.from(value,'hex')]);
  });
  return Buffer.concat([Buffer.from('K0NGO/EVENT/2'),Buffer.from('d8799f','hex'),...values,Buffer.from([255])]);
}

// An event is reusable. Bind to the allowlisted policy via Active terms and
// the measured acceptance, never append a policy ID to the signed message.
export function verifyClaim(action, policy) {
  const invalid = {status:'invalid'};
  try {
    const measured = schedule.pools.small;
    if (!equal(policy,POLICIES[0]) || measured.policyId !== policy.policyId ||
        measured.acceptanceTx !== policy.transactions.purchase || measured.eligibleSlotsHaskell.length !== 0 ||
        schedule.epoch !== 48 || schedule.deploymentId !== deployment || context.networkMagic !== 731001 ||
        context.poolId !== policy.poolId || context.epoch !== 48 || context.firstSlot !== 28800 ||
        context.endExclusive !== 29400 || context.resetId !== 'e75d2c9f032c4ed1aeb1edf9b09204167c56bbdec2d840b7a754b640ae040ea9') return invalid;
    const event = {
      version:2,profile:2,deploymentId:deployment,
      settlementGenesis:'162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86',
      coveredReset:context.resetId,pool:context.poolId,epoch:'48',firstSlot:'28800',endExclusive:'29400',
      vrfKeyHash:context.registeredVrfHash,contextDigest:sums['context.json'],evidenceDigest:sums['proofs.slots'],
      anchorHash:schedule.preprodAnchor.hash,verifierVersion:2,attestorKey:attestor,result:0,
    };
    const expected = fields.map(k => numeric.has(k) ? {int:Number(event[k])} : {bytes:event[k]});
    const signature = action.fields[1].bytes;
    if (typeof signature !== 'string' || !/^[a-f0-9]{128}$/.test(signature) ||
        !equal(action,{constructor:2,fields:[{constructor:0,fields:expected},{bytes:signature}]})) return invalid;
    const message = signingBytes(event);
    const key = createPublicKey({key:Buffer.from('302a300506032b6570032100'+attestor,'hex'),type:'spki',format:'der'});
    if (!verify(null,message,key,Buffer.from(signature,'hex'))) return invalid;
    return {status:'certificate_signature_verified',certificate:{event,signature},
      source:policy.transactions.terminal,domain:'K0NGO/EVENT/2',messageHex:message.toString('hex')};
  } catch {return invalid;}
}
