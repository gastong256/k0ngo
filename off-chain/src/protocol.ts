// K0NGO v1 data bindings. All hashes and keys are lowercase raw hex.
import { mConStr, mConStr0, mConStr1, serializeData, type Data } from "@meshsdk/core";

export const stateTokenName = "4b30";
export const pilotQuote = { reserve: 20_000_000n, premium: 5_000_000n, serviceFee: 2_000_000n } as const;

export const preprodShelleyGenesis = "162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86";
export const preprodShelleyMs = 1655769600000n;
const maxInt = (1n << 63n) - 1n;

export type Payee = {
  paymentKey: string;
  stake: { kind: "key" | "script"; hash: string } | null;
};

export type DeploymentV1 = {
  version: number;
  settlementGenesis: string;
  settingsPolicy: string;
  coveredReset: string;
  systemStartMs: bigint;
  checkpointSlot: bigint;
  checkpointHash: string;
  feeAddress: Payee;
};

export type PolicyTermsV1 = {
  policyId: string;
  deploymentId: string;
  provider: Payee;
  buyer: Payee;
  beneficiary: Payee;
  pool: string;
  epoch: bigint;
  quoteUntilMs: bigint;
  attestorKey: string;
};

export type EventV1 = {
  version: number;
  deploymentId: string;
  settlementGenesis: string;
  coveredReset: string;
  pool: string;
  epoch: bigint;
  firstSlot: bigint;
  endExclusive: bigint;
  vrfKeyHash: string;
  contextDigest: string;
  evidenceDigest: string;
  anchorHash: string;
  verifierVersion: number;
  attestorKey: string;
  result: 0 | 1;
};

function hex(value: string, size: number): string {
  if (typeof value !== "string" || value.length !== 2 * size || /[^a-f0-9]/.test(value)) {
    throw new Error(`Expected ${size} bytes of lowercase hex`);
  }
  return value;
}

function uint(value: bigint, max = maxInt): bigint {
  if (typeof value !== "bigint" || value < 0n || value > max) throw new Error("Integer outside v1 bounds");
  return value;
}

function epochNumber(epoch: bigint): bigint {
  if (epoch < 3n) throw new Error("Epoch has no purchase window");
  return uint(epoch, 0xffffffffn);
}

function payeeData(p: Payee): Data {
  const payment = mConStr0([hex(p.paymentKey, 28)]);
  if (p.stake === null) return mConStr0([payment, mConStr1([])]);
  const { kind, hash } = p.stake;
  if (kind !== "key" && kind !== "script") throw new Error("Unsupported stake credential");
  const credential = mConStr(kind === "key" ? 0 : 1, [hex(hash, 28)]);
  return mConStr0([payment, mConStr0([mConStr0([credential])])]);
}

export function deploymentData(d: DeploymentV1): Data {
  if (d.version !== 1 || d.settlementGenesis !== preprodShelleyGenesis || d.systemStartMs < preprodShelleyMs) {
    throw new Error("Unsupported deployment or settlement clock");
  }
  return mConStr0([1, d.settlementGenesis, hex(d.settingsPolicy, 28), hex(d.coveredReset, 32),
    uint(d.systemStartMs), uint(d.checkpointSlot), hex(d.checkpointHash, 32), payeeData(d.feeAddress)]);
}

function taggedBytes(prefix: string, data: Data): Uint8Array<ArrayBuffer> {
  const cbor = serializeData(data);
  const bytes = new Uint8Array(prefix.length + cbor.length / 2);
  bytes.set(new TextEncoder().encode(prefix));
  bytes.set(rawBytes(cbor), prefix.length);
  return bytes;
}

function rawBytes(raw: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(raw.match(/../g) ?? [], (pair) => parseInt(pair, 16));
}

export async function deploymentId(d: DeploymentV1): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", taggedBytes("K0NGO/DEPLOY/1", deploymentData(d)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function termsData(t: PolicyTermsV1): Data {
  return mConStr0([hex(t.policyId, 28), hex(t.deploymentId, 32), payeeData(t.provider),
    payeeData(t.buyer), payeeData(t.beneficiary), hex(t.pool, 28), epochNumber(t.epoch),
    uint(t.quoteUntilMs), hex(t.attestorKey, 32)]);
}

export function policyDatum(state: "Offer" | "Active", t: PolicyTermsV1): Data {
  if (state !== "Offer" && state !== "Active") throw new Error("Unknown policy state");
  return mConStr(state === "Offer" ? 0 : 1, [termsData(t)]);
}

export const paymentKinds = ["ProviderPremium", "ServiceFee", "Payout", "ReserveReturn"] as const;
export type PaymentKind = typeof paymentKinds[number];

export function receiptLovelace(kind: PaymentKind, topUp: bigint): bigint {
  const principal = {
    ProviderPremium: pilotQuote.premium - pilotQuote.serviceFee,
    ServiceFee: pilotQuote.serviceFee,
    Payout: pilotQuote.reserve,
    ReserveReturn: pilotQuote.reserve,
  }[kind];
  if (principal === undefined) throw new Error("Unknown receipt kind");
  return uint(principal + uint(topUp));
}

export function receiptData(policyId: string, kind: PaymentKind, topUp: bigint): Data {
  const index = paymentKinds.indexOf(kind);
  receiptLovelace(kind, topUp);
  return mConStr0([1, hex(policyId, 28), mConStr(index, []), topUp]);
}

export function riskSettingsData(paused: boolean, domain: string, attestorKey: string): Data {
  if (typeof paused !== "boolean") throw new Error("Missing or invalid pause flag");
  return mConStr0([mConStr0([mConStr(paused ? 1 : 0, []), hex(domain, 32), hex(attestorKey, 32)])]);
}

export function eventData(e: EventV1): Data {
  const epoch = epochNumber(e.epoch);
  if (e.version !== 1 || e.verifierVersion !== 1 || e.settlementGenesis !== preprodShelleyGenesis ||
      e.firstSlot !== epoch * 600n || e.endExclusive !== e.firstSlot + 600n || (e.result !== 0 && e.result !== 1)) {
    throw new Error("Unsupported event or incomplete interval");
  }
  return mConStr0([1, hex(e.deploymentId, 32), e.settlementGenesis, hex(e.coveredReset, 32), hex(e.pool, 28),
    epoch, e.firstSlot, e.endExclusive, hex(e.vrfKeyHash, 32), hex(e.contextDigest, 32),
    hex(e.evidenceDigest, 32), hex(e.anchorHash, 32), 1, hex(e.attestorKey, 32), e.result]);
}

export function eventMessage(event: EventV1): Uint8Array<ArrayBuffer> {
  return taggedBytes("K0NGO/EVENT/1", eventData(event));
}

export function mintRedeemer(action: "Issue" | "Burn"): Data {
  switch (action) {
    case "Issue": return mConStr0([]);
    case "Burn": return mConStr1([]);
    default: throw new Error("Unknown mint action");
  }
}

export type SpendActionV1 = { kind: "Accept" | "Cancel" | "Expire" } |
  { kind: "Claim"; event: EventV1; signature: string };

export function spendRedeemer(a: SpendActionV1): Data {
  switch (a.kind) {
    case "Accept": return mConStr0([]);
    case "Cancel": return mConStr1([]);
    case "Claim": return mConStr(2, [eventData(a.event), hex(a.signature, 64)]);
    case "Expire": return mConStr(3, []);
    default: throw new Error("Unknown spend action");
  }
}

export async function qualifiesZero(
  deployment: DeploymentV1, terms: PolicyTermsV1, event: EventV1, signature: string,
): Promise<boolean> {
  try {
    if (event.result !== 0 || event.pool !== terms.pool || event.epoch !== terms.epoch ||
        event.attestorKey !== terms.attestorKey || event.coveredReset !== deployment.coveredReset ||
        event.deploymentId !== terms.deploymentId || event.deploymentId !== await deploymentId(deployment)) {
      return false;
    }
    const key = await crypto.subtle.importKey("raw", rawBytes(hex(terms.attestorKey, 32)), "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, rawBytes(hex(signature, 64)), eventMessage(event));
  } catch {
    return false;
  }
}

export function policyWindows(d: DeploymentV1, epoch: bigint) {
  deploymentData(d);
  const first = epochNumber(epoch) * 600n;
  const ceilSecond = (ms: bigint) => ((ms + 999n) / 1000n) * 1000n;
  const opens = ceilSecond(d.systemStartMs + d.checkpointSlot * 100n);
  const cutoff = ((d.systemStartMs + (first - 1320n) * 100n) / 1000n) * 1000n;
  const claimFrom = ceilSecond(d.systemStartMs + (first + 600n) * 100n);
  const claimUntil = uint(claimFrom + 172800000n);
  uint(claimUntil + 1000n); // The first finite expiry interval must also fit.
  if (opens >= cutoff) throw new Error("Checkpoint leaves no purchase window");
  const invalidHereafter = 86400n + (cutoff - preprodShelleyMs) / 1000n;
  return { opens, cutoff, invalidHereafter, anchorSlot: invalidHereafter + 1n, claimFrom, claimUntil };
}
