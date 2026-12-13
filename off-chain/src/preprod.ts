// Provider adapter for the v1 settlement clock. The caller selects the trusted
// service/transport and uses the same connection for UTxOs and submission.
import type { IFetcher } from "@meshsdk/core";
import { preprodShelleyMs } from "./protocol.js";

const checkpointSlot = 86400;
const checkpointTime = Number(preprodShelleyMs / 1000n);
const checkpointHash = "c971bfb21d2732457f9febf79d9b02b20b9a3bef12c561a78b818bcb8b35a574";
const systemStart = 1654041600;

type Era = {
  start: { slot: number; time: number };
  end: { slot: number; time: number };
  parameters: { slot_length: number };
};

function supportedSegment(era: Era, first: bigint, end: bigint): boolean {
  const safe = (value: number) => Number.isSafeInteger(value) && value >= 0;
  if (!era?.start || !era.end || era.parameters?.slot_length !== 1 ||
      ![era.start.slot, era.end.slot, era.start.time, era.end.time].every(safe)) return false;
  return era.start.slot >= checkpointSlot && BigInt(era.start.slot) <= first && end <= BigInt(era.end.slot) &&
    systemStart + era.start.time === checkpointTime + era.start.slot - checkpointSlot &&
    systemStart + era.end.time === checkpointTime + era.end.slot - checkpointSlot;
}

// Index replicas can briefly disagree on availability even for a known block.
// A retry must return the same requested locator and pass all caller checks.
export async function preprodBlock(provider: Pick<IFetcher, "get">, ref: string | number) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await provider.get("blocks/" + ref); }
    catch {
      if (attempt === 2) throw new Error("Preprod block unavailable");
      await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 200));
    }
  }
}

/** Check a Blockfrost-compatible provider's canonical point and actual tx horizon. */
export async function readPreprodTip(provider: Pick<IFetcher, "get">, range?: { first: bigint; end: bigint }) {
  if (range && (typeof range.first !== "bigint" || typeof range.end !== "bigint" ||
      range.first < 86400n || range.first >= range.end)) throw new Error("Invalid settlement slot range");
  // Provider errors can contain credential-bearing URLs.
  const [genesis, point, tip, eras] = await Promise.all([provider.get("genesis"),
    preprodBlock(provider, "slot/86400"), preprodBlock(provider, "latest"), provider.get("network/eras")])
    .catch(() => { throw new Error("Preprod chain identity or era history unavailable"); });
  if (genesis?.network_magic !== 1 || genesis.system_start !== systemStart ||
      point?.hash !== checkpointHash || point.slot !== checkpointSlot || point.time !== checkpointTime ||
      !Number.isSafeInteger(tip?.slot) || tip.slot < checkpointSlot || typeof tip.hash !== "string" ||
      !/^[a-f0-9]{64}$/.test(tip.hash) || tip.time !== checkpointTime + tip.slot - checkpointSlot ||
      !Array.isArray(eras)) throw new Error("Provider does not establish preprod identity and the required clock segment");
  const first = range?.first ?? BigInt(tip.slot);
  const end = range?.end ?? first + 1n;
  if (BigInt(tip.slot) >= end || !eras.some((era) => supportedSegment(era, first, end))) {
    throw new Error("Provider does not establish preprod identity and the required clock segment");
  }
  return { slot: Number(tip.slot), time: Number(tip.time), hash: tip.hash as string };
}

export async function verifyPreprodProvider(provider: Pick<IFetcher, "get">, first: bigint, end: bigint): Promise<void> {
  await readPreprodTip(provider, { first, end });
}
