// V2 wire values and admission predicates. Slots, timestamps and amounts always use bigint.
import { mConStr, mConStr0, type Data } from "@meshsdk/core";
import {
  mintRedeemer, paymentKinds, preprodShelleyGenesis, preprodShelleyMs, receiptLovelace,
  spendRedeemer, termsData, type EventV1, type PaymentKind, type PolicyTermsV1,
} from "./protocol.js";
import { epochNumber, hex, payeeData, rawBytes, taggedBytes, uint, type Payee } from "./wire.js";

export type ProfileV2 = 1 | 2;
export const preprodShelleyPoint = "c971bfb21d2732457f9febf79d9b02b20b9a3bef12c561a78b818bcb8b35a574";

export function profileRulesV2(profile: ProfileV2) {
  switch (profile) {
    case 1: return { settlement: "yaci", firstSlot: 0n, successors: 6, claimMs: 900000n } as const;
    case 2: return { settlement: "preprod", firstSlot: 86400n, successors: 2160, claimMs: 86400000n } as const;
    default: throw new Error("Unknown v2 settlement profile");
  }
}

export type DeploymentV2 = {
  version: 2;
  profile: ProfileV2;
  templateHash: string;
  settingsPolicy: string;
  attestorKey: string;
  settlementGenesis: string;
  settlementOriginMs: bigint;
  settlementCheckpointHash: string;
  coveredReset: string;
  systemStartMs: bigint;
  checkpointSlot: bigint;
  checkpointHash: string;
  feeAddress: Payee;
};
export type PolicyTermsV2 = PolicyTermsV1;
export type EventV2 = EventV1 & { profile: ProfileV2; version: 2; verifierVersion: 2 };

export function exactFields(value: unknown, fields: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== fields.length ||
      !fields.every(k => Object.hasOwn(value, k))) throw new Error("Missing or unexpected protocol field");
}

function checkPayeeShape(payee: Payee) {
  exactFields(payee, ["paymentKey", "stake"]);
  if (payee.stake !== null) exactFields(payee.stake, ["kind", "hash"]);
}

export function termsDataV2(t: PolicyTermsV2): Data {
  exactFields(t, ["policyId", "deploymentId", "provider", "buyer", "beneficiary", "pool", "epoch", "quoteUntilMs", "attestorKey"]);
  for (const payee of [t.provider, t.buyer, t.beneficiary]) checkPayeeShape(payee);
  return termsData(t);
}

export function policyDatumV2(state: "Offer" | "Active", t: PolicyTermsV2): Data {
  if (state !== "Offer" && state !== "Active") throw new Error("Unknown policy state");
  return mConStr(state === "Offer" ? 0 : 1, [termsDataV2(t)]);
}

function settlementGenesis(profile: ProfileV2, genesis: string) {
  profileRulesV2(profile);
  if ((profile === 2) !== (hex(genesis, 32) === preprodShelleyGenesis)) {
    throw new Error("Settlement genesis disagrees with the profile");
  }
  return genesis;
}

export function deploymentDataV2(d: DeploymentV2): Data {
  exactFields(d, ["version", "profile", "templateHash", "settingsPolicy", "attestorKey", "settlementGenesis",
    "settlementOriginMs", "settlementCheckpointHash", "coveredReset", "systemStartMs", "checkpointSlot",
    "checkpointHash", "feeAddress"]);
  checkPayeeShape(d.feeAddress);
  const origin = uint(d.settlementOriginMs);
  const point = hex(d.settlementCheckpointHash, 32);
  if (d.version !== 2 || origin % 1000n !== 0n || origin < preprodShelleyMs ||
      (d.profile === 2) !== (point === preprodShelleyPoint) ||
      (d.profile === 2 && origin !== preprodShelleyMs) || uint(d.systemStartMs) < preprodShelleyMs) {
    throw new Error("Unsupported deployment version, checkpoint or clock");
  }
  return mConStr0([2, d.profile, hex(d.templateHash, 28), hex(d.settingsPolicy, 28), hex(d.attestorKey, 32),
    settlementGenesis(d.profile, d.settlementGenesis), origin, point, hex(d.coveredReset, 32), d.systemStartMs,
    uint(d.checkpointSlot), hex(d.checkpointHash, 32), payeeData(d.feeAddress)]);
}

export async function deploymentIdV2(d: DeploymentV2) {
  const hash = await crypto.subtle.digest("SHA-256", taggedBytes("K0NGO/DEPLOY/2", deploymentDataV2(d)));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

export function eventDataV2(e: EventV2): Data {
  exactFields(e, ["version", "profile", "deploymentId", "settlementGenesis", "coveredReset", "pool", "epoch",
    "firstSlot", "endExclusive", "vrfKeyHash", "contextDigest", "evidenceDigest", "anchorHash", "verifierVersion",
    "attestorKey", "result"]);
  const first = epochNumber(e.epoch) * 600n;
  if (e.version !== 2 || e.verifierVersion !== 2 || e.firstSlot !== first || e.endExclusive !== first + 600n ||
      (e.result !== 0 && e.result !== 1)) throw new Error("Unsupported event or incomplete interval");
  return mConStr0([2, e.profile, hex(e.deploymentId, 32), settlementGenesis(e.profile, e.settlementGenesis),
    hex(e.coveredReset, 32), hex(e.pool, 28), e.epoch, first, e.endExclusive, hex(e.vrfKeyHash, 32),
    hex(e.contextDigest, 32), hex(e.evidenceDigest, 32), hex(e.anchorHash, 32), 2, hex(e.attestorKey, 32), e.result]);
}

export function eventMessageV2(e: EventV2) {
  return taggedBytes("K0NGO/EVENT/2", eventDataV2(e));
}

export async function qualifiesZeroV2(d: DeploymentV2, t: PolicyTermsV2, e: EventV2, signature: string) {
  try {
    termsDataV2(t);
    if (e.result !== 0 || e.profile !== d.profile || e.settlementGenesis !== d.settlementGenesis ||
        e.coveredReset !== d.coveredReset || e.pool !== t.pool || e.epoch !== t.epoch ||
        e.attestorKey !== t.attestorKey || e.attestorKey !== d.attestorKey || e.deploymentId !== t.deploymentId) return false;
    // Capture the exact checked fields before WebCrypto yields to a browser caller.
    const domain = e.deploymentId;
    const message = eventMessageV2(e);
    const keyBytes = rawBytes(hex(d.attestorKey, 32));
    if (domain !== await deploymentIdV2(d)) return false;
    const key = await crypto.subtle.importKey("raw", keyBytes, "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, rawBytes(hex(signature, 64)), message);
  } catch {
    return false;
  }
}

export function receiptDataV2(policyId: string, kind: PaymentKind, topUp: bigint): Data {
  receiptLovelace(kind, topUp);
  return mConStr0([2, hex(policyId, 28), mConStr(paymentKinds.indexOf(kind), []), topUp]);
}

export function spendRedeemerV2(action: { kind: "Claim"; event: EventV2; signature: string } |
    { kind: "Accept" | "Cancel" | "Expire" }): Data {
  if (action.kind === "Claim") return mConStr(2, [eventDataV2(action.event), hex(action.signature, 64)]);
  return spendRedeemer(action);
}

export { mintRedeemer as mintRedeemerV2 };

export function policyWindowsV2(d: DeploymentV2, epoch: bigint) {
  deploymentDataV2(d);
  const first = epochNumber(epoch) * 600n;
  const rules = profileRulesV2(d.profile);
  const ceilSecond = (ms: bigint) => (ms + 999n) / 1000n * 1000n;
  const checkpoint = ceilSecond(d.systemStartMs + d.checkpointSlot * 100n);
  const opens = checkpoint > d.settlementOriginMs ? checkpoint : d.settlementOriginMs;
  const cutoff = (d.systemStartMs + (first - 1320n) * 100n) / 1000n * 1000n;
  if (opens >= cutoff) throw new Error("Deployment leaves no purchase window");
  const claimFrom = ceilSecond(d.systemStartMs + (first + 600n) * 100n);
  const claimUntil = claimFrom + rules.claimMs;
  uint(claimUntil + 1000n);
  const settlementCutoffSlot = rules.firstSlot + (cutoff - d.settlementOriginMs) / 1000n;
  const entropyTargetSlot = 86400n + (cutoff - preprodShelleyMs) / 1000n + 1n;
  return { opens, cutoff, settlementCutoffSlot, entropyTargetSlot, claimFrom, claimUntil };
}

export function permitsIntervalV2(d: DeploymentV2, epoch: bigint, quoteUntil: bigint,
  action: "Issue" | "Accept" | "Claim" | "Expire" | "Cancel", lo: bigint, hi: bigint) {
  const w = policyWindowsV2(d, epoch);
  if (typeof lo !== "bigint" || typeof hi !== "bigint" || lo < d.settlementOriginMs || hi > (1n << 63n) - 1n ||
      lo % 1000n !== 0n || hi % 1000n !== 0n || lo >= hi) return false;
  switch (action) {
    case "Issue":
    case "Accept":
      return typeof quoteUntil === "bigint" && quoteUntil % 1000n === 0n && w.opens <= lo &&
        hi <= quoteUntil && quoteUntil <= w.cutoff;
    case "Claim": return w.claimFrom <= lo && hi <= w.claimUntil;
    case "Expire": return w.claimUntil <= lo;
    case "Cancel": return true;
    default: return false;
  }
}
