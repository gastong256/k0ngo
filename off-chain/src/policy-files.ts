// JSON quantities are decimal strings at all public file boundaries.
import { deploymentData, eventData, termsData, type DeploymentV1, type EventV1 } from "./protocol.js";
import type { Release } from "./settlement-network.js";
import { makePolicy, type Certificate, type Quote } from "./transactions.js";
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
  if (!["preprod", "yaci"].includes(file.settlement?.name)) {
    throw new Error("Invalid release network");
  }
  return { ...file, deployment };
}
export function parsePolicy(release: Release, file: {
  seed: SeedUtxo; quote: Omit<Quote, "epoch" | "quoteUntilMs"> & { epoch: string; quoteUntilMs: string };
}) {
  const quote = { ...file.quote, epoch: decimal(file.quote.epoch), quoteUntilMs: decimal(file.quote.quoteUntilMs) };
  const p = makePolicy(release, file.seed, quote);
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
