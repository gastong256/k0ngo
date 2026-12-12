// JSON quantities are decimal strings at all public file boundaries.
import { eventDataV2, exactFields, type EventV2 } from "./protocol-v2.js";
import { hex } from "./wire.js";
import { deploymentData, eventData, termsData, type DeploymentV1, type EventV1 } from "./protocol.js";
import { assertV1Settlement, type Release } from "./settlement-network.js";
import { makePolicy, type Certificate, type PolicyTransactions, type Quote } from "./transactions.js";
import type { SeedUtxo } from "./contract.js";

function decimal(s: unknown) {
  if (typeof s !== "string" || !/^(0|[1-9][0-9]{0,18})$/.test(s)) throw new Error("Expected a canonical decimal string");
  return BigInt(s);
}
type PublicDeployment = Omit<DeploymentV1, "checkpointSlot" | "systemStartMs"> & {
  checkpointSlot: string; systemStartMs: string;
};
export function parseRelease(file: Omit<Release, "deployment"> & { deployment: PublicDeployment }): Release {
  const d = file.deployment;
  const deployment = { ...d, systemStartMs: decimal(d.systemStartMs), checkpointSlot: decimal(d.checkpointSlot) };
  deploymentData(deployment);
  assertV1Settlement(file.settlement);
  return { ...file, deployment };
}
export function parsePolicy(release: Release | PolicyTransactions, file: {
  seed: SeedUtxo; quote: Omit<Quote, "epoch" | "quoteUntilMs"> & { epoch: string; quoteUntilMs: string };
}) {
  exactFields(file, ["seed", "quote"]);
  exactFields(file.seed, ["txHash", "outputIndex"]);
  exactFields(file.quote, ["provider", "buyer", "beneficiary", "pool", "epoch", "quoteUntilMs", "attestorKey"]);
  const quote = { ...file.quote, epoch: decimal(file.quote.epoch), quoteUntilMs: decimal(file.quote.quoteUntilMs) };
  const p = "makePolicy" in release ? release.makePolicy(file.seed, quote) : makePolicy(release, file.seed, quote);
  termsData(p.terms);
  return p;
}
export function parseCertificate(file: {
  event: Omit<EventV1, "firstSlot" | "endExclusive" | "epoch"> & { firstSlot: string; endExclusive: string; epoch: string };
  signature: string;
}): Certificate {
  const e = file.event;
  const expected = ["version", "deploymentId", "settlementGenesis", "coveredReset", "pool", "epoch", "firstSlot",
    "endExclusive", "vrfKeyHash", "contextDigest", "evidenceDigest", "anchorHash", "verifierVersion", "attestorKey", "result"];
  if (Object.keys(file).length !== 2 || Object.keys(e).length !== expected.length ||
      !expected.every(k => Object.hasOwn(e, k)) || !/^[a-f0-9]{128}$/.test(file.signature)) {
    throw new Error("Invalid certificate format");
  }
  const event = { ...e, firstSlot: decimal(e.firstSlot), endExclusive: decimal(e.endExclusive), epoch: decimal(e.epoch) };
  eventData(event);
  return { event, signature: file.signature };
}

type EventFileV2 = Omit<EventV2, "firstSlot" | "endExclusive" | "epoch"> & {
  firstSlot: string; endExclusive: string; epoch: string;
};

export function parseCertificateV2(file: { event: EventFileV2; signature: string }) {
  exactFields(file, ["event", "signature"]);
  const e = file.event;
  const event: EventV2 = { ...e, firstSlot: decimal(e.firstSlot), endExclusive: decimal(e.endExclusive),
    epoch: decimal(e.epoch) };
  eventDataV2(event);
  return { event, signature: hex(file.signature, 64) };
}
