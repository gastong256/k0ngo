import {
  deserializeAddress, deserializeDatum, guard, minCoin, mint, output, pubKeyAddress,
  referenceInput, serializeAddressObj, spend, toUtxo, TxBuilder, validity,
  type BuiltTx, type Data, type Signer, type TxPart,
} from "@meshsdk/core";
import { deserializeTx, toTxUnspentOutput } from "@meshsdk/core-cst";
import { derivePolicy, derivePolicyV2, policyTemplateV2, type SeedUtxo } from "./contract.js";
import {
  mintRedeemer, pilotQuote, policyDatum, policyWindows, qualifiesZero, receiptData,
  receiptLovelace, riskSettingsData, spendRedeemer, stateTokenName,
  type DeploymentV1, type EventV1, type Payee, type PaymentKind, type PolicyTermsV1, type SpendActionV1,
} from "./protocol.js";
import { settingsRefFor } from "./settings.js";
import { dataCbor } from "./wire.js";
import { readSettlement, verifyRelease, type Release, type SettlementProvider } from "./settlement-network.js";

import {
  policyDatumV2, policyWindowsV2, qualifiesZeroV2, receiptDataV2, spendRedeemerV2,
  type DeploymentV2, type EventV2,
} from "./protocol-v2.js";
import { checkManifestV2, type ManifestV2, type ReleasePinsV2 } from "./release-v2.js";
import { readSettlementV2, type SettlementSourcesV2 } from "./settlement-v2.js";

export type Quote = Omit<PolicyTermsV1, "policyId" | "deploymentId">;
export type Policy = { seed: SeedUtxo; terms: PolicyTermsV1 };
export type RegistrationReader = (deployment: Pick<DeploymentV1, "checkpointSlot" | "checkpointHash" | "coveredReset" | "systemStartMs">, pool: string) => Promise<{ pointSlot: bigint; pointHash: string }>;
export type Certificate = { event: EventV1; signature: string };
export type CertificateV2 = { event: EventV2; signature: string };
function v2Event(event: EventV1): event is EventV2 {
  return event.version === 2 && "profile" in event;
}
type Action = "Issue" | SpendActionV1["kind"];
type Identity = ReturnType<typeof derivePolicy>;

export function addressOf(p: Payee) {
  return serializeAddressObj(pubKeyAddress(p.paymentKey, p.stake?.hash, p.stake?.kind === "script"), 0);
}

export function payeeOf(address: string): Payee {
  const { pubKeyHash, stakeCredentialHash, stakeScriptCredentialHash } = deserializeAddress(address);
  const p: Payee = { paymentKey: pubKeyHash, stake: stakeCredentialHash ? { kind: "key", hash: stakeCredentialHash }
    : stakeScriptCredentialHash ? { kind: "script", hash: stakeScriptCredentialHash } : null };
  if (!pubKeyHash || addressOf(p) !== address) throw new Error("Expected a testnet enterprise or base key address");
  return p;
}

export function makePolicy(release: Release, seed: SeedUtxo, quote: Quote): Policy {
  const { policyId } = derivePolicy(release.deployment, seed, release.templateHash);
  return { seed, terms: { ...quote, policyId, deploymentId: release.deploymentId } };
}

function sameData(actual: string, expected: Data) {
  return dataCbor({ type: "JSON", content: deserializeDatum(actual) }) === dataCbor({ type: "Mesh", content: expected });
}

async function singleton(provider: SettlementProvider, address: string, unit: string) {
  const candidates = (await provider.fetchAddressUTxOs(address)).filter(u =>
    u.output.amount.some(a => a.unit === unit));
  const u = candidates[0]?.output;
  if (candidates.length !== 1 || !u || u.address !== address || u.scriptRef || u.scriptHash ||
      u.amount.length !== 2 || !u.amount.some(a => a.unit === unit && a.quantity === "1") ||
      !u.amount.some(a => a.unit === "lovelace" && /^[1-9][0-9]*$/.test(a.quantity)) || !u.plutusData) {
    throw new Error("Unique funded state UTxO unavailable or malformed");
  }
  return { utxo: candidates[0]!, datum: u.plutusData };
}

/** Require the entire inline state and the one-shot asset at the independently derived address. */
async function liveState(provider: SettlementProvider, id: Identity, policy: Policy, state: "Offer" | "Active", datumFor: typeof policyDatum) {
  const { utxo, datum } = await singleton(provider, id.address, id.unit);
  if (toUtxo(utxo).value.lovelace !== pilotQuote.reserve || !sameData(datum, datumFor(state, policy.terms))) {
    throw new Error("Live policy state differs from the approved terms or reserve");
  }
  return utxo;
}

async function permittingSettings(provider: SettlementProvider, release: Release, terms: PolicyTermsV1) {
  const ref = settingsRefFor(release.settings, 0);
  const { utxo, datum } = await singleton(provider, ref.address, ref.policyId + ref.tokenName);
  const decoded = deserializeDatum(datum);
  if (Number(decoded.constructor) !== 0 || decoded.fields?.length !== 3 ||
      dataCbor({ type: "JSON", content: decoded.fields[0] }) !==
        dataCbor({ type: "Mesh", content: riskSettingsData(false, release.deploymentId, terms.attestorKey) })) {
    throw new Error("Active Settings do not permit these terms");
  }
  return utxo;
}

export function taggedPayment(id: string, kind: PaymentKind, payee: Payee, coinsPerUtxoSize: number, version: 1 | 2 = 1) {
  const receipt = version === 2 ? receiptDataV2 : receiptData;
  let topUp = 0n;
  for (;;) {
    const amount = receiptLovelace(kind, topUp);
    const part = output({ address: addressOf(payee), value: { lovelace: amount },
      datum: { type: "inline", data: receipt(id, kind, topUp) } });
    const minimum = minCoin(part, { coinsPerUtxoSize });
    if (amount >= minimum) return part;
    topUp += minimum - amount;
  }
}

function windowFor(w: { opens: bigint; cutoff: bigint; claimFrom: bigint; claimUntil: bigint },
    t: PolicyTermsV1, kind: Action, now: bigint) {
  if (t.quoteUntilMs % 1000n !== 0n || t.quoteUntilMs <= w.opens || t.quoteUntilMs > w.cutoff) {
    throw new Error("Invalid quote deadline");
  }
  let end = now + 120000n;
  if (kind === "Issue" || kind === "Accept") {
    if (now < w.opens) throw new Error("Purchase window has not opened");
    if (end > t.quoteUntilMs) end = t.quoteUntilMs;
  } else if (kind === "Claim") {
    if (now < w.claimFrom) throw new Error("Claim window has not opened");
    if (end > w.claimUntil) end = w.claimUntil;
  } else if (kind === "Expire" && now < w.claimUntil) {
    // An unsigned expiry may be prepared at the first lawful slot. Signing and
    // submission independently require a live tip inside this same interval.
    now = w.claimUntil;
    end = now + 120000n;
  }
  const maxTime = ((1n << 63n) - 1n) / 1000n * 1000n;
  if (end > maxTime) end = maxTime;
  if (now >= end) throw new Error("Transaction window has ended");
  return { from: now, until: end };
}

export type Prepared = Awaited<ReturnType<PolicyTransactions["buildOffer"]>>;
export type PolicySigner = Signer & { getNetworkId(): Promise<number>; getChangeAddress(): Promise<string> };

/** No keys are required. Each build uses live address UTxOs on the same provider used for submission. */
export class PolicyTransactions {
  private readonly release: Release;
  private v2?: { deployment: DeploymentV2; sources: SettlementSourcesV2 };
  constructor(readonly provider: SettlementProvider, release: Release, private readonly registration?: RegistrationReader) {
    this.release = structuredClone(release);
  }

  /** Admit independent operator pins, the central blueprint and the live settlement before funding. */
  static async forV2(provider: SettlementProvider, manifest: ManifestV2, pins: ReleasePinsV2,
      sources: SettlementSourcesV2, registration?: RegistrationReader) {
    manifest = structuredClone(manifest);
    pins = structuredClone(pins);
    const deployment = await checkManifestV2(manifest, pins);
    if (policyTemplateV2().hash !== pins.templateHash) throw new Error("Unexpected v2 template hash");
    await readSettlementV2(provider, manifest.settlement, deployment, sources);
    const release = { deployment, deploymentId: pins.deploymentId, templateHash: pins.templateHash,
      settings: manifest.settings, settlement: manifest.settlement };
    const client = new PolicyTransactions(provider, release, registration);
    client.v2 = { deployment, sources };
    return client;
  }

  private identity(seed: SeedUtxo) {
    return this.v2 ? derivePolicyV2(this.v2.deployment, seed, this.release.templateHash)
      : derivePolicy(this.release.deployment, seed, this.release.templateHash);
  }

  makePolicy(seed: SeedUtxo, quote: Quote): Policy {
    return { seed, terms: { ...quote, policyId: this.identity(seed).policyId, deploymentId: this.release.deploymentId } };
  }

  private clock(range?: { first: number; end: number }, futureBuild = false) {
    return this.v2 ? readSettlementV2(this.provider, this.release.settlement, this.v2.deployment, this.v2.sources, range, futureBuild)
      : readSettlement(this.provider, this.release.settlement, range, futureBuild);
  }

  private async build(payer: string, policy: Policy, requested: { kind: "Issue" } | SpendActionV1) {
    const p = structuredClone(policy);
    const action = structuredClone(requested);
    const provider = this.provider;
    payeeOf(payer);
    if (!this.v2) await verifyRelease(this.release);
    const { deployment } = this.release;
    const datumFor = this.v2 ? policyDatumV2 : policyDatum;
    const t = p.terms;
    const id = this.identity(p.seed);
    if (id.policyId !== t.policyId || this.release.deploymentId !== t.deploymentId) {
      throw new Error("Policy locator belongs to a different seed or deployment");
    }
    const { network, ms } = await this.clock();
    const builder = new TxBuilder({ network, provider });
    const windows = this.v2 ? policyWindowsV2(this.v2.deployment, t.epoch) : policyWindows(deployment, t.epoch);
    const { from, until } = windowFor(windows, t, action.kind, ms);
    const interval = { first: builder.slotAt(from), end: builder.slotAt(until) };
    await this.clock(interval, action.kind === "Expire");
    const parts: TxPart[] = [validity({ invalidBefore: interval.first, invalidHereafter: interval.end })];
    const { coinsPerUtxoSize } = await provider.fetchProtocolParameters(Number.NaN);
    const payment = (kind: PaymentKind, who: Payee) => taggedPayment(id.policyId, kind, who, coinsPerUtxoSize, this.v2 ? 2 : 1);
    const newRisk = action.kind === "Issue" || action.kind === "Accept";
    if (newRisk || action.kind === "Cancel") {
      const owner = action.kind === "Accept" ? t.buyer : t.provider;
      if (addressOf(owner) !== payer) throw new Error("Funding wallet differs from the required party");
      parts.push(guard.pubKey({ keyHash: owner.paymentKey }));
    }
    if (newRisk) {
      if (this.v2 && t.attestorKey !== this.v2.deployment.attestorKey) throw new Error("Quote differs from the release attestor");
      parts.push(referenceInput({ utxo: await permittingSettings(provider, this.release, t) }));
      const continuation = output({ address: id.address, value: { lovelace: pilotQuote.reserve, [id.unit]: 1n },
        datum: { type: "inline", data: datumFor(action.kind === "Issue" ? "Offer" : "Active", t) } });
      if (pilotQuote.reserve < minCoin(continuation, { coinsPerUtxoSize })) throw new Error("Reserve below ledger minimum");
      parts.push(continuation);
    }
    if (action.kind === "Issue") {
      if (!this.registration) throw new Error("A covered-node registration reader is required for funding");
      const point = await this.registration(structuredClone(deployment), t.pool);
      const observedMs = deployment.systemStartMs + point.pointSlot * 100n;
      if (point.pointSlot < deployment.checkpointSlot || !/^[a-f0-9]{64}$/.test(point.pointHash) ||
          observedMs >= until || observedMs + 120000n < from) {
        throw new Error("Pool registration point is outside the live quote horizon");
      }
      const seed = (await provider.fetchAddressUTxOs(payer)).find(u =>
        u.output.address === payer && u.input.txHash === p.seed.txHash && u.input.outputIndex === p.seed.outputIndex);
      if (!seed) throw new Error("Provider seed has been spent or is unavailable");
      parts.push(spend.pubKey({ utxo: seed }), mint.plutus({ script: id.script, assets: { [stateTokenName]: 1n },
        redeemer: { data: mintRedeemer("Issue") } }));
    } else {
      const state = action.kind === "Accept" || action.kind === "Cancel" ? "Offer" : "Active";
      const utxo = await liveState(provider, id, p, state, datumFor);
      let redeemer: Data;
      if (action.kind === "Claim" && this.v2) {
        if (!v2Event(action.event) || !await qualifiesZeroV2(this.v2.deployment, t, action.event, action.signature)) {
          throw new Error("Certificate does not authorize this zero claim");
        }
        redeemer = spendRedeemerV2({ ...action, event: action.event });
      } else {
        if (action.kind === "Claim" && !await qualifiesZero(deployment, t, action.event, action.signature)) {
          throw new Error("Certificate does not authorize this zero claim");
        }
        redeemer = spendRedeemer(action);
      }
      parts.push(spend.plutus({ utxo, script: id.script, redeemer: { data: redeemer } }));
      if (action.kind === "Accept") {
        parts.push(payment("ProviderPremium", t.provider), payment("ServiceFee", deployment.feeAddress));
      } else {
        parts.push(mint.plutus({ script: id.script, assets: { [stateTokenName]: -1n },
          redeemer: { data: mintRedeemer("Burn") } }));
        parts.push(action.kind === "Claim" ? payment("Payout", t.beneficiary) : payment("ReserveReturn", t.provider));
      }
    }
    const built = await builder.build(parts, { payer });
    const funding = [...built.selectedInputs, ...(built.collateral?.inputs ?? [])];
    if (action.kind === "Issue") {
      const seed = built.inputs.find(u => u.txHash === p.seed.txHash && u.outputIndex === p.seed.outputIndex);
      if (!seed) throw new Error("Balanced transaction omitted the provider seed");
      funding.push(seed);
    }
    if (funding.some(u => u.address !== payer)) throw new Error("Selected funding input belongs to a different address");
    const ensureCurrent = () => this.clock(interval);
    const body = structuredClone({ tx: built.tx, txHash: built.txHash, validity: built.validity,
      fee: built.fee, outputs: built.outputs, exUnits: built.exUnits });
    return { body, policy: p, inputs: built.inputs, referenceInputs: built.referenceInputs,
      collateral: built.collateral, change: built.change, sign: async (signer: PolicySigner) => {
      if (await signer.getNetworkId() !== 0 || await signer.getChangeAddress() !== payer) {
        throw new Error("Signing wallet does not match the selected funding address and network");
      }
      const live = await provider.fetchAddressUTxOs(payer);
      if (!funding.every(u => live.some(v => v.output.address === payer &&
          v.input.txHash === u.txHash && v.input.outputIndex === u.outputIndex))) {
        throw new Error("Selected funding input is no longer available");
      }
      await ensureCurrent();
      await built.sign({ signers: signer });
      if (!built.signedTx) throw new Error("Missing required policy witnesses");
      return built.signedTx;
    }, submit: async () => {
      await ensureCurrent();
      await built.submit();
      return built.txHash;
    }, confirm: async () => {
      await this.clock();
      const confirmed = await confirmOutputs(provider, built);
      await this.clock();
      return confirmed;
    } };
  }

  buildOffer(payer: string, policy: Policy) { return this.build(payer, policy, { kind: "Issue" }); }
  buildAccept(payer: string, policy: Policy) { return this.build(payer, policy, { kind: "Accept" }); }
  buildCancel(payer: string, policy: Policy) { return this.build(payer, policy, { kind: "Cancel" }); }
  buildClaim(payer: string, policy: Policy, certificate: Certificate) {
    return this.build(payer, policy, { ...certificate, kind: "Claim" });
  }
  buildExpiry(payer: string, policy: Policy) { return this.build(payer, policy, { kind: "Expire" }); }
}

type ConfirmableBody = Pick<BuiltTx, "network" | "tx" | "txHash" | "fee" | "outputs" | "validity">;

/** Check confirmed outputs and amounts, including change, for this exact balanced body. */
export async function confirmOutputs(provider: SettlementProvider, built: BuiltTx) {
  const deadline = Date.now() + 180000;
  let tx;
  do {
    try { tx = await provider.get("txs/" + built.txHash); } catch { /* index may still be catching up */ }
    if (tx?.hash === built.txHash) break;
    if (Date.now() >= deadline) throw new Error("Transaction inclusion could not be confirmed");
    await new Promise(resolve => setTimeout(resolve, 1500));
  } while (true);
  return checkConfirmedOutputs(provider, built, tx);
}

/** Verify one indexed observation without polling. The caller controls retry and recovery. */
export async function checkConfirmedOutputs(provider: SettlementProvider, built: ConfirmableBody, tx: any) {
  if (tx?.hash !== built.txHash) throw new Error("Transaction inclusion could not be confirmed");
  const yaci = built.network.name === "yaci";
  const height = tx.block_height;
  if ((yaci ? tx.invalid !== false : tx.valid_contract !== true) ||
      !Number.isSafeInteger(height) || height < 0 || !Number.isSafeInteger(tx.slot) || tx.slot < 0 ||
      BigInt(tx.fees) !== built.fee) throw new Error("Confirmed ledger verdict or fee differs");
  const block = await provider.get("blocks/" + height);
  if (!/^[0-9a-f]{64}$/.test(block?.hash) || block.height !== height || block.slot !== tx.slot ||
      (!yaci && block.hash !== tx.block) || !Number.isSafeInteger(block.tx_count) || block.tx_count < 1) {
    throw new Error("Transaction block differs from canonical height");
  }
  let included = false;
  for (let page = 1; !included && page <= Math.ceil(block.tx_count / 100); page++) {
    const rows = await provider.get(`blocks/${block.hash}/txs?count=100&page=${page}&order=asc`);
    included = Array.isArray(rows) && rows.some(row => yaci
      ? row.tx_hash === built.txHash && row.block_number === height && row.slot === block.slot
      : row === built.txHash);
  }
  const info = { hash: built.txHash, block: block.hash as string, slot: String(tx.slot),
    fees: String(tx.fees), invalidBefore: String(yaci ? tx.validity_interval_start : tx.invalid_before),
    invalidAfter: String(yaci ? tx.ttl : tx.invalid_hereafter) };
  const w = built.validity;
  if (!included || (w?.invalidBefore !== undefined && (String(w.invalidBefore) !== info.invalidBefore || block.slot < w.invalidBefore)) ||
      (w?.invalidHereafter !== undefined && (String(w.invalidHereafter) !== info.invalidAfter || block.slot >= w.invalidHereafter))) {
    throw new Error("Transaction membership or confirmed validity interval differs");
  }
  let outputs = await provider.fetchUTxOs(built.txHash);
  // Dolos can include the hypothetical collateral return even when phase 2
  // succeeded. Only remove the extra row if its index and signed output match.
  if (!yaci && outputs.length === built.outputs.length + 1) {
    const extra = outputs.find(u => u.input.txHash === built.txHash && u.input.outputIndex === built.outputs.length);
    const signedReturn = deserializeTx(built.tx).body().collateralReturn();
    if (!extra || !signedReturn || toTxUnspentOutput(extra).output().toCbor() !== signedReturn.toCbor()) {
      throw new Error("Indexed collateral return differs from the signed body");
    }
    outputs = outputs.filter(u => u !== extra);
  }
  if (outputs.length !== built.outputs.length) throw new Error("Confirmed output count differs");
  for (const want of built.outputs) {
    const match = outputs.find(u => u.input.outputIndex === want.outputIndex && u.input.txHash === built.txHash);
    if (!match) throw new Error("Confirmed output unavailable");
    const got = toUtxo(match);
    if (got.address !== want.address || Object.keys(got.value).length !== Object.keys(want.value).length ||
        Object.entries(want.value).some(([unit, quantity]) => got.value[unit] !== quantity) ||
        got.datum?.type !== want.datum?.type ||
        (got.datum?.type === "hash" && want.datum?.type === "hash" && got.datum.hash !== want.datum.hash) ||
        (got.datum?.type === "inline" && want.datum?.type === "inline" &&
         got.datum.data.content !== want.datum.data.content) || got.script?.hash !== want.script?.hash) {
      throw new Error("Confirmed output differs from the balanced body");
    }
  }
  return { info, outputs };
}
