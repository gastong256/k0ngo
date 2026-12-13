// A release selects the chain. The operator supplies its genesis and the same node's era service.
import blake from "blakejs";
import { preprodBlock } from "./preprod.js";
import { readSettlement, type SettlementDomain, type SettlementProvider } from "./settlement-network.js";
import { checkSettlementV2, type SettlementObservationV2 } from "./release-v2.js";
import { type DeploymentV2 } from "./protocol-v2.js";
import { preprodShelleyMs } from "./protocol.js";

export type SettlementSourcesV2 =
  | { name: "yaci"; readGenesis(): Promise<Uint8Array>; queryOgmios(method: string): Promise<unknown> }
  | { name: "preprod"; readConfig(): Promise<{ ShelleyGenesisHash: string; ByronGenesisHash: string }> };
type Interval = { first: number; end: number };
type Bound = { slot: number; time: { seconds: number } };
type Era = { start: Bound; end?: Bound; parameters: { slotLength: { milliseconds: number } } };

function natural(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

function localEraCovers(eras: unknown, { first, end }: Interval) {
  if (!Array.isArray(eras) || eras.length === 0 || eras.length > 32 ||
      !natural(first) || !natural(end) || first >= end) return false;
  let previous: Bound | undefined;
  let covered = false;
  for (const [i, era] of (eras as Era[]).entries()) {
    const a = era?.start, b = era?.end, ms = era?.parameters?.slotLength?.milliseconds;
    if (!natural(a?.slot) || !natural(a?.time?.seconds) || !natural(ms) || ms === 0 ||
        (previous && (a.slot !== previous.slot || a.time.seconds !== previous.time.seconds))) return false;
    if (Object.hasOwn(era, "end")) {
      if (!b || !natural(b.slot) || !natural(b.time?.seconds) || b.slot < a.slot ||
          BigInt(b.slot - a.slot) * BigInt(ms) !== BigInt(b.time.seconds - a.time.seconds) * 1000n) return false;
    } else if (i !== eras.length - 1) return false;
    if (a.slot <= first && (!b || end <= b.slot) && ms === 1000 && a.time.seconds === a.slot) covered = true;
    previous = b;
  }
  return covered;
}

// Ogmios can see the newest block just before Store indexes it. Hold the observed point fixed.
async function indexedPoint(provider: SettlementProvider, hash: string) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const block = await provider.get("blocks/" + hash).catch(() => undefined);
    if (block?.hash === hash) return block;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error("Ogmios point unavailable on settlement index");
}

export async function observeSettlementV2(provider: SettlementProvider, domain: SettlementDomain,
    sources: SettlementSourcesV2, range?: Interval, futureBuild = false) {
  if (domain.name !== sources.name) throw new Error("Release and settlement sources disagree");
  const tip = await readSettlement(provider, domain, range, futureBuild);
  const interval = range ?? { first: tip.slot, end: tip.slot + 1 };
  let observed: SettlementObservationV2;
  if (sources.name === "yaci") {
    const [raw, start, eras, nodeTip, genesis, cp] = await Promise.all([
      sources.readGenesis(), sources.queryOgmios("queryNetwork/startTime"),
      sources.queryOgmios("queryLedgerState/eraSummaries"), sources.queryOgmios("queryNetwork/tip"),
      provider.getGenesisByEra?.("shelley"), provider.get("blocks/1"),
    ]);
    if (raw.length > 2 * 1024 * 1024) throw new Error("Genesis exceeds supported size");
    const g = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    const live = genesis as typeof g;
    const point = nodeTip as { slot?: number; id?: string } | null;
    const origin = Date.parse(g.systemStart);
    if (typeof start !== "string" || Date.parse(start) !== origin || origin % 1000 !== 0 ||
        ["networkMagic", "slotLength", "securityParam", "epochLength"].some(k => g[k] !== live?.[k]) ||
        origin !== Date.parse(live.systemStart) || !point || !natural(point.slot) ||
        typeof point.id !== "string" || !/^[a-f0-9]{64}$/.test(point.id) ||
        domain.name !== "yaci" || cp.hash !== domain.blockOneHash || !natural(cp.slot) ||
        !localEraCovers(eras, interval)) throw new Error("Yaci genesis, checkpoint or era mismatch");
    if (point.slot < tip.slot) throw new Error("Ogmios and settlement index disagree");
    if (range && (point.slot >= range.end || (!futureBuild && point.slot < range.first))) {
      throw new Error("Transaction is outside its settlement window on Ogmios");
    }
    const indexed = await indexedPoint(provider, point.id);
    const [canonical, tipBlock] = await Promise.all([provider.get("blocks/" + indexed.height), indexedPoint(provider, tip.hash)]);
    const indexedTip = await provider.get("blocks/" + tipBlock.height);
    if (tipBlock.slot !== tip.slot || indexedTip.hash !== tip.hash || indexedTip.slot !== tip.slot ||
        !natural(indexed.height) || indexed.slot !== point.slot || indexed.time * 1000 !== origin + point.slot * 1000 ||
        canonical.hash !== point.id || canonical.slot !== point.slot || canonical.height !== indexed.height) {
      throw new Error("Ogmios and settlement index disagree");
    }
    observed = { networkMagic: g.networkMagic, shelleyGenesis: blake.blake2bHex(raw, undefined, 32),
      systemStartMs: BigInt(origin), segmentOriginMs: BigInt(origin), slotLengthMs: BigInt(g.slotLength * 1000),
      securityParam: g.securityParam, checkpoint: { height: BigInt(cp.height), slot: BigInt(cp.slot),
        hash: cp.hash, timeMs: BigInt(cp.time) * 1000n } };
  } else {
    const [config, genesis, cp] = await Promise.all([sources.readConfig(), provider.get("genesis"), preprodBlock(provider, 46)]);
    const tipBlock = await preprodBlock(provider, tip.hash);
    const canonical = await preprodBlock(provider, tipBlock.height);
    if (!natural(tipBlock.height) || tipBlock.slot !== tip.slot || tipBlock.hash !== tip.hash ||
        canonical.hash !== tip.hash || canonical.slot !== tip.slot) throw new Error("Preprod tip differs from canonical height");
    observed = { networkMagic: genesis.network_magic, shelleyGenesis: config.ShelleyGenesisHash,
      byronGenesis: config.ByronGenesisHash, systemStartMs: BigInt(genesis.system_start) * 1000n,
      segmentOriginMs: preprodShelleyMs, slotLengthMs: 1000n, securityParam: genesis.security_param,
      checkpoint: { height: BigInt(cp.height), slot: BigInt(cp.slot), hash: cp.hash, timeMs: BigInt(cp.time) * 1000n } };
  }
  return { ...tip, observed };
}

export async function readSettlementV2(provider: SettlementProvider, domain: SettlementDomain, deployment: DeploymentV2,
    sources: SettlementSourcesV2, range?: Interval, futureBuild = false) {
  const result = await observeSettlementV2(provider, domain, sources, range, futureBuild);
  checkSettlementV2(deployment, result.observed);
  return result;
}
