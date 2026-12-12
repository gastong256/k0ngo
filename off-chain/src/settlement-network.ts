// The release is installed independently of a quote and of the connected wallet.
import {
  customNetwork, timeAt, type IFetcher, type ISubmitter, type NetworkInput,
} from "@meshsdk/core";
import { policyTemplate } from "./contract.js";
import { deploymentId, type DeploymentV1 } from "./protocol.js";
import { readPreprodTip } from "./preprod.js";
import { settingsRefFor, type SettingsDeployment } from "./settings.js";

export type SettlementProvider = IFetcher & ISubmitter & {
  getGenesisByEra?(era: string): Promise<unknown>;
};
export type SettlementDomain = { name: "preprod" } | { name: "yaci"; blockOneHash: string };
export type Release = {
  settlement: SettlementDomain;
  deployment: DeploymentV1;
  deploymentId: string;
  templateHash: string;
  settings: SettingsDeployment;
};

export function assertV1Settlement(domain: SettlementDomain) {
  if (domain?.name !== "preprod" || Object.keys(domain).length !== 1) {
    throw new Error("V1 deployment requires canonical preprod settlement");
  }
}

export function assertSettingsPolicy(settings: SettingsDeployment, expected: string) {
  if (!settings || !/^[0-9a-f]{56}$/.test(settings.authKeyHash) ||
      !/^[0-9a-f]{64}$/.test(settings.seedUtxo?.txHash) ||
      !Number.isInteger(settings.seedUtxo.outputIndex) || settings.seedUtxo.outputIndex < 0 ||
      settings.seedUtxo.outputIndex > 65535 || !Number.isSafeInteger(settings.applyDelay) ||
      settings.applyDelay < 0 || settingsRefFor(settings, 0).policyId !== expected) {
    throw new Error("Release disagrees with the authenticated Settings instance");
  }
}

export async function verifyRelease(release: Release) {
  assertV1Settlement(release.settlement);
  assertSettingsPolicy(release.settings, release.deployment.settingsPolicy);
  if (release.deploymentId !== await deploymentId(release.deployment) ||
      policyTemplate().hash !== release.templateHash) {
    throw new Error("Release pins disagree with the blueprint or deployment");
  }
}

type ShelleyClock = { networkMagic: number; systemStart: string; slotLength: number; epochLength: number };
export async function readSettlement(
  provider: SettlementProvider, domain: SettlementDomain, interval?: { first: number; end: number },
  allowFutureBuild = false,
) {
  const tip = domain.name === "preprod"
    ? await readPreprodTip(provider, interval && { first: BigInt(interval.first), end: BigInt(interval.end) })
    : await provider.get("blocks/latest");
  if (!Number.isSafeInteger(tip?.slot) || tip.slot < 0 || !Number.isSafeInteger(tip.time) ||
      !/^[0-9a-f]{64}$/.test(tip.hash)) throw new Error("Settlement tip unavailable");
  let network: NetworkInput;
  if (domain.name === "preprod") {
    network = "preprod";
  } else if (domain.name === "yaci") {
    const [genesis, block] = await Promise.all([provider.getGenesisByEra?.("shelley"), provider.get("blocks/1")]);
    const g = genesis as Partial<ShelleyClock> | undefined;
    if (g?.networkMagic !== 42 || g.slotLength !== 1 || !g.systemStart || !Number.isSafeInteger(g.epochLength) ||
        !/^[0-9a-f]{64}$/.test(domain.blockOneHash) || block?.height !== 1 || block.hash !== domain.blockOneHash) {
      throw new Error("Yaci genesis or deployment checkpoint mismatch");
    }
    network = customNetwork({ name: "yaci", magic: 42, systemStart: g.systemStart,
      slotLengthMs: 1000, epochLength: g.epochLength! });
    if (timeAt(network, block.slot) !== block.time * 1000) throw new Error("Yaci checkpoint clock mismatch");
  } else {
    throw new Error("Select preprod or a pinned Yaci reset");
  }
  if (timeAt(network, tip.slot) !== tip.time * 1000) throw new Error("Settlement slot clock mismatch");
  if (interval && (tip.slot >= interval.end || (!allowFutureBuild && tip.slot < interval.first))) {
    throw new Error("Transaction is outside its settlement window");
  }
  return { network, slot: Number(tip.slot), hash: tip.hash as string, ms: BigInt(tip.time) * 1000n };
}

type AddressIndex = Pick<IFetcher, "get">;

async function indexGet(provider: AddressIndex, path: string) {
  try {
    return await provider.get(path);
  } catch {
    throw new Error("Address UTxO index unavailable");
  }
}

async function addressTip(provider: AddressIndex) {
  const tip = await indexGet(provider, "blocks/latest");
  if (!Number.isSafeInteger(tip?.height) || tip.height < 0 ||
      typeof tip.hash !== "string" || !/^[a-f0-9]{64}$/.test(tip.hash)) {
    throw new Error("Address UTxO index tip unavailable");
  }
  return tip.height + "#" + tip.hash;
}

async function scanAssets(provider: AddressIndex, address: string, count: number, order: "asc" | "desc") {
  const totals = new Map<string, bigint>();
  const outputs = new Map<string, string>();
  const invalid = () => new Error("Malformed address UTxO response");
  const maxOutputs = 99900;
  const maxPages = Math.ceil(maxOutputs / count) + 1; // Includes the closing empty page.
  for (let page = 1; page <= maxPages; page++) {
    const rows = await indexGet(provider, `addresses/${address}/utxos?count=${count}&page=${page}&order=${order}`);
    if (!Array.isArray(rows) || rows.length > count) throw invalid();
    if (rows.length === 0) return { outputs, totals };
    if (outputs.size + rows.length > maxOutputs) throw new Error("Address UTxO pagination limit exceeded");
    for (const row of rows) {
      if (row?.address !== address || typeof row.tx_hash !== "string" || !/^[a-f0-9]{64}$/.test(row.tx_hash) ||
          !Number.isInteger(row.output_index) || row.output_index < 0 || row.output_index > 65535 ||
          !Array.isArray(row.amount)) throw invalid();
      const ref = row.tx_hash + "#" + row.output_index;
      if (outputs.has(ref)) throw invalid();
      const units = new Set<string>();
      const value: string[] = [];
      for (const amount of row.amount) {
        const unit = amount?.unit, quantity = amount?.quantity;
        if (typeof unit !== "string" || (unit !== "lovelace" && !/^(?:[a-f0-9]{2}){28,60}$/.test(unit)) ||
            units.has(unit) || typeof quantity !== "string" || !/^(0|[1-9][0-9]*)$/.test(quantity) ||
            (unit !== "lovelace" && quantity === "0")) throw invalid();
        units.add(unit);
        value.push(unit + ":" + quantity);
        totals.set(unit, (totals.get(unit) ?? 0n) + BigInt(quantity));
      }
      if (!units.has("lovelace")) throw invalid();
      outputs.set(ref, value.sort().join(","));
    }
  }
  throw new Error("Address UTxO pagination limit exceeded");
}

// These REST routes do not acquire a ledger point. Change page boundaries and
// direction so a stale offset page cannot simply corroborate its own contents.
export async function readAddressAssets(provider: AddressIndex, address: string): Promise<Map<string, bigint>> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const tip = await addressTip(provider);
    const first = await scanAssets(provider, address, 100, "asc");
    if (await addressTip(provider) !== tip) continue;
    const second = await scanAssets(provider, address, 99, "desc");
    if (await addressTip(provider) !== tip || second.outputs.size !== first.outputs.size) continue;
    if (Array.from(first.outputs).every(([ref, value]) => second.outputs.get(ref) === value)) {
      return first.totals;
    }
  }
  throw new Error("Consistent address UTxO observation unavailable");
}

export async function readLovelaceBalance(provider: Pick<IFetcher, "get">, address: string) {
  try {
    return (await readAddressAssets(provider, address)).get("lovelace") ?? 0n;
  } catch {
    return null;
  }
}
