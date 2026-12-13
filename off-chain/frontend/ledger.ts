import { deserializeDatum, timeAt, toUtxo, type UTxO } from "@meshsdk/core";
import { fromBuilderToPlutusData } from "@meshsdk/core-cst";
import {
  addressOf, derivePolicyV2, exactFields, parsePolicy, pilotQuote, policyDatumV2, policyWindowsV2,
  readPublicJson, receiptDataV2, receiptLovelace, type DeploymentV2, type PaymentKind,
  type Policy, type PolicyTransactions, type SettlementProvider,
} from "k0ngo-off-chain";
import type { Locator, PolicyView, TxReceipt } from "./model.js";

export const hash = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
export const ref = (u: { txHash: string; outputIndex: number }) => u.txHash + "#" + u.outputIndex;
export const json = (value: unknown) => JSON.stringify(value, (_, x) => typeof x === "bigint" ? String(x) : x);
export function notFound(error: unknown) {
  if (typeof error !== "string") return false;
  try { return JSON.parse(error)?.status === 404; } catch { return false; }
}
export async function getOptional(provider: SettlementProvider, path: string) {
  try { return await provider.get(path); }
  catch (error) { if (!notFound(error)) throw error; }
}
const cbor = (data: Parameters<typeof fromBuilderToPlutusData>[0]) => fromBuilderToPlutusData(data).toCbor().toString();
export const inlineMatches = (source: string | undefined, expected: ReturnType<typeof policyDatumV2>) =>
  !!source && cbor({ type: "JSON", content: deserializeDatum(source) }) === cbor({ type: "Mesh", content: expected });

export function openLocator(client: PolicyTransactions, loc: Locator) {
  exactFields(loc, loc.transactions === undefined ? ["policy", "offerTx"] : ["policy", "offerTx", "transactions"]);
  if (!hash(loc.offerTx) || (loc.transactions !== undefined && (!Array.isArray(loc.transactions) ||
      loc.transactions.length > 8 || !loc.transactions.every(hash)))) throw new Error("Invalid policy locator");
  return parsePolicy(client, readPublicJson(json(loc.policy), "policy"));
}

export async function canonicalReceipt(provider: SettlementProvider, txid: string, expectedValid = true): Promise<TxReceipt | undefined> {
  const tx = await getOptional(provider, "txs/" + txid);
  if (tx === undefined) return;
  if (tx.hash !== txid || typeof tx.valid_contract !== "boolean" || !hash(tx.block) ||
      !Number.isSafeInteger(tx.block_height) || tx.block_height < 0 ||
      !Number.isSafeInteger(tx.slot) || tx.slot < 0 ||
      ((typeof tx.fees !== "string") && !Number.isSafeInteger(tx.fees)) ||
      !/^(0|[1-9][0-9]*)$/.test(String(tx.fees))) throw new Error("Transaction ledger verdict unavailable");
  if (tx.valid_contract !== expectedValid) return;
  const block = await provider.get("blocks/" + tx.block_height);
  if (block.hash !== tx.block || block.height !== tx.block_height || block.slot !== tx.slot ||
      !Number.isSafeInteger(block.tx_count) || block.tx_count < 1 || block.tx_count > 4096) {
    throw new Error("Transaction block differs from canonical height");
  }
  for (let page = 1; page <= Math.ceil(block.tx_count / 100); page++) {
    const rows = await provider.get(`blocks/${block.hash}/txs?count=100&page=${page}&order=asc`);
    if (Array.isArray(rows) && rows.includes(txid)) return { hash: txid, fee: String(tx.fees), slot: tx.slot, block: tx.block };
  }
  throw new Error("Transaction canonical membership unavailable");
}

function stateOutput(u: UTxO, address: string, unit: string, state: "Offer" | "Active", policy: Policy) {
  if (u.output.address !== address || !u.output.amount.some(a => a.unit === unit)) return false;
  const got = toUtxo(u);
  return !got.script && got.value[unit] === 1n && got.value.lovelace === pilotQuote.reserve &&
    Object.keys(got.value).length === 2 && inlineMatches(u.output.plutusData, policyDatumV2(state, policy.terms));
}

type LedgerRow = { tx_hash?: string; output_index: number; address: string; collateral?: boolean; reference?: boolean };
const consumes = (input: LedgerRow, u: UTxO["input"], address: string) => input.tx_hash === u.txHash &&
  input.output_index === u.outputIndex && input.address === address && !input.collateral && !input.reference;

function receiptPays(outputs: UTxO[], policy: Policy, kind: PaymentKind, address: string) {
  return outputs.some(u => {
    if (u.output.address !== address || u.output.amount.length !== 1 || !u.output.plutusData) return false;
    const take = toUtxo(u).value.lovelace;
    const extra = take - receiptLovelace(kind, 0n);
    return extra >= 0n && inlineMatches(u.output.plutusData, receiptDataV2(policy.terms.policyId, kind, extra));
  });
}

async function history(provider: SettlementProvider, address: string): Promise<string[]> {
  // Each script belongs to one unique offer. Some compatible indexers omit this route.
  try {
    const rows = await provider.get(`addresses/${address}/transactions?count=20&page=1&order=desc`);
    if (Array.isArray(rows)) return rows.slice(0, 20).map(row => row?.tx_hash).filter(hash);
  } catch { /* A supplied receipt can still establish the next transition. */ }
  return [];
}

export async function inspectPolicy(provider: SettlementProvider, deployment: DeploymentV2,
    policy: Policy, loc: Locator, now: bigint, ready: boolean): Promise<PolicyView> {
  const { terms: t } = policy;
  const { address, unit } = derivePolicyV2(deployment, policy.seed, deployment.templateHash);
  const providerAddress = addressOf(t.provider), buyer = addressOf(t.buyer), beneficiary = addressOf(t.beneficiary);
  const { opens, cutoff, claimFrom, claimUntil } = policyWindowsV2(deployment, t.epoch);
  const view: PolicyView = { id: t.policyId, address, locator: loc, pool: t.pool, epoch: String(t.epoch),
    provider: providerAddress, buyer, beneficiary, service: addressOf(deployment.feeAddress),
    reserve: String(pilotQuote.reserve), premium: String(pilotQuote.premium),
    providerPremium: String(pilotQuote.premium - pilotQuote.serviceFee), serviceFee: String(pilotQuote.serviceFee),
    opens: Number(opens), cutoff: Number(cutoff), quoteUntil: Number(t.quoteUntilMs),
    claimFrom: Number(claimFrom), claimUntil: Number(claimUntil), status: "History unavailable", actions: [], receipts: [] };
  if (t.attestorKey !== deployment.attestorKey) throw new Error("Offer attestor differs from this release");
  const issue = await canonicalReceipt(provider, loc.offerTx);
  if (!issue) return view;
  const [outputs, issueRows, live] = await Promise.all([
    provider.fetchUTxOs(issue.hash), provider.get("txs/" + issue.hash + "/utxos"),
    provider.fetchAddressUTxOs(address, unit),
  ]);
  const issued = outputs.filter(u => stateOutput(u, address, unit, "Offer", policy));
  if (issued.length !== 1 || !issueRows.inputs.some((i: LedgerRow) => consumes(i, policy.seed, providerAddress))) {
    throw new Error("Locator differs from the confirmed offer");
  }
  view.receipts.push({ label: "Offer funded", tx: issue });
  const offer = issued[0]!;
  const current = live.filter(u => u.output.amount.some(a => a.unit === unit));
  if (current.length > 1) throw new Error("Ambiguous policy state");
  if (current[0] && ref(current[0].input) === ref(offer.input) && stateOutput(current[0], address, unit, "Offer", policy)) {
    const open = opens <= now && now < t.quoteUntilMs && now < cutoff;
    view.status = open ? "Available" : "Purchase closed";
    view.actions = open && ready ? ["accept", "cancel"] : ["cancel"];
    return view;
  }

  const candidates = new Set([...(loc.transactions ?? []), ...(current[0] ? [current[0].input.txHash] : []),
    ...await history(provider, address)]);
  candidates.delete(issue.hash);
  const observations = [];
  for (const txid of candidates) {
    const tx = await canonicalReceipt(provider, txid);
    if (!tx) continue;
    const rows = await provider.get("txs/" + txid + "/utxos");
    observations.push({ tx, inputs: rows.inputs as LedgerRow[], outputs: await provider.fetchUTxOs(txid) });
  }
  const next = observations.find(o => o.inputs.some(i => consumes(i, offer.input, address)));
  if (!next) return view;
  const active = next.outputs.find(u => stateOutput(u, address, unit, "Active", policy));
  if (!active && receiptPays(next.outputs, policy, "ReserveReturn", providerAddress)) {
    view.status = "Cancelled";
    view.receipts.push({ label: "Offer cancelled", tx: next.tx });
    return view;
  }
  if (!active || !receiptPays(next.outputs, policy, "ProviderPremium", providerAddress) ||
      !receiptPays(next.outputs, policy, "ServiceFee", view.service)) return view;
  view.receipts.push({ label: "Policy accepted", tx: next.tx });
  if (current[0] && ref(current[0].input) === ref(active.input) && stateOutput(current[0], address, unit, "Active", policy)) {
    view.status = now < claimFrom ? "Active" : now < claimUntil ? "Claim window" : "Expiry available";
    view.actions = now < claimFrom ? [] : now < claimUntil ? ["claim"] : ["expire"];
    return view;
  }
  const terminal = observations.find(o => o.inputs.some(i => consumes(i, active.input, address)));
  const settledAt = terminal ? BigInt(timeAt("preprod", terminal.tx.slot)) : null;
  if (terminal && settledAt !== null && claimFrom <= settledAt && settledAt < claimUntil &&
      receiptPays(terminal.outputs, policy, "Payout", beneficiary)) {
    view.status = "Paid";
    view.receipts.push({ label: "Claim paid", tx: terminal.tx });
  } else if (terminal && settledAt !== null && settledAt >= claimUntil &&
      receiptPays(terminal.outputs, policy, "ReserveReturn", providerAddress)) {
    view.status = "Expired";
    view.receipts.push({ label: "Reserve returned", tx: terminal.tx });
  }
  return view;
}
