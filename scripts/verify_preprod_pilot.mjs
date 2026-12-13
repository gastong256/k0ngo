// Verify the recorded prospective transactions using public chain data and a built checkout.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  addressOf, derivePolicyV2, exactFields, parsePolicy, permitsIntervalV2, pilotQuote, policyDatumV2,
  policyWindowsV2, preprodShelleyMs, readPublicJson, receiptDataV2, receiptLovelace,
  riskSettingsData, settingsRefFor, settingsScriptFor,
} from "../off-chain/dist/index.js";
import { authenticateRelease, canonicalTransactions, koios, mesh, one, releaseDir } from "./verify_preprod_deployment.mjs";

const require = createRequire(new URL("../off-chain/package.json", import.meta.url));
const library = "@contracts-library/meshjs/package.json";
const { settingsDatumToData } = await import(new URL(require(library).exports["."].import, pathToFileURL(require.resolve(library))));
const { blake2bHex } = require("blakejs");
const cbor = data => mesh.fromBuilderToPlutusData({ type: "Mesh", content: data }).toCbor();
const ref = (id, index) => `${id}#${index}`;
const inputRef = input => ref(input.txId, input.index);
const timeAtSlot = slot => preprodShelleyMs + (BigInt(slot) - 86400n) * 1000n;
const load = name => readFile(new URL(`${name}.json`, releaseDir), "utf8");

function scriptWitness(tx, instance) {
  const wanted = mesh.toScriptRef(instance.script).asPlutusV3();
  const actual = one((tx.witnessSet().plutusV3Scripts()?.values() ?? []).filter(s => s.hash() === instance.policyId),
    "applied Plutus V3 witness");
  assert.ok(actual.toCbor() === wanted.toCbor(), "Applied script bytes differ from the built script");
}

async function signer(tx, paymentKey) {
  assert.ok(tx.body().toCore().requiredExtraSignatures?.includes(paymentKey), "Missing required payment signer");
  const witness = one((tx.witnessSet().vkeys()?.values() ?? []).filter(w =>
    blake2bHex(Buffer.from(w.vkey(), "hex"), undefined, 28) === paymentKey), "payment key witness");
  const key = await crypto.subtle.importKey("raw", Buffer.from(witness.vkey(), "hex"), "Ed25519", false, ["verify"]);
  assert.ok(await crypto.subtle.verify("Ed25519", key, Buffer.from(witness.signature(), "hex"),
    Buffer.from(tx.body().hash(), "hex")), "Payment signature differs from the transaction body");
}

function validity({ tx, block }) {
  const { invalidBefore: lo, invalidHereafter: hi } = tx.body().toCore().validityInterval;
  assert.ok(Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && lo <= block.abs_slot && block.abs_slot < hi,
    "Canonical inclusion falls outside the finite signed transaction window");
  return [timeAtSlot(lo), timeAtSlot(hi)];
}

function stateOutput(tx, address, unit, expectedDatum, reserve) {
  const index = one(tx.body().outputs().flatMap((out, i) => out.amount().multiasset()?.has(unit) ? [i] : []), "state NFT output");
  const out = tx.body().outputs()[index];
  assert.equal(mesh.addressToBech32(out.address()), address);
  assert.deepEqual(out.amount().multiasset(), new Map([[unit, 1n]]));
  assert.ok(out.amount().coin() > 0n && !out.scriptRef());
  if (reserve !== undefined) assert.equal(out.amount().coin(), reserve);
  assert.ok(out.datum()?.asInlineData()?.toCbor() === cbor(expectedDatum), "Inline state differs from the release and fixed terms");
  return ref(tx.body().hash(), index);
}

function paymentOutput(tx, terms, kind, payee) {
  const principal = receiptLovelace(kind, 0n);
  const out = one(tx.body().outputs().filter(o => {
    const extra = o.amount().coin() - principal;
    return extra >= 0n && mesh.addressToBech32(o.address()) === addressOf(payee) && !o.amount().multiasset()?.size &&
      !o.scriptRef() && o.datum()?.asInlineData()?.toCbor() === cbor(receiptDataV2(terms.policyId, kind, extra));
  }), `attributed ${kind} receipt`);
  return out.amount().coin();
}

async function main() {
  const [release, pins, pilot, catalog] = await Promise.all([
    load("release").then(s => readPublicJson(s, "release")), load("pins").then(s => readPublicJson(s, "pins")),
    load("pilot").then(s => readPublicJson(s, "deployment")),
    load("catalog").then(s => {
      const envelope = readPublicJson(`{"locators":${s}}`, "release");
      exactFields(envelope, ["locators"]);
      return envelope.locators;
    }),
  ]);
  exactFields(pilot, ["settingsTx", "epoch", "cutoffMs", "claimUntilMs", "pools"]);
  exactFields(pilot.pools, ["small", "large"]);
  const pools = Object.values(pilot.pools);
  assert.ok(pools.every(p => typeof p === "string" && /^[a-f0-9]{56}$/.test(p)) && new Set(pools).size === 2);
  assert.ok(Array.isArray(catalog) && catalog.length >= 1 && catalog.length <= 2);
  const ids = [pilot.settingsTx];
  for (const loc of catalog) {
    exactFields(loc, ["policy", "offerTx", "transactions"]);
    assert.ok(Array.isArray(loc.transactions) && loc.transactions.length <= 1, "Expected at most one acceptance per offer");
    ids.push(loc.offerTx, ...loc.transactions);
  }
  const [d, transactions] = await Promise.all([authenticateRelease(release, pins), canonicalTransactions(ids)]);
  const epoch = BigInt(pilot.epoch), windows = policyWindowsV2(d, epoch);
  assert.equal(windows.cutoff, BigInt(pilot.cutoffMs));
  assert.equal(windows.claimUntil, BigInt(pilot.claimUntilMs));
  const inputRefs = [...new Set([...transactions.values()].flatMap(({ tx }) => tx.body().toCore().inputs.map(inputRef)))];
  const rows = await koios("utxo_info?select=tx_hash,tx_index,address,value", { _utxo_refs: inputRefs });
  const inputs = new Map(rows.map(row => [ref(row.tx_hash, row.tx_index), row]));
  assert.ok(inputs.size === inputRefs.length && inputRefs.every(r => inputs.has(r)), "Input provenance unavailable");

  const launch = transactions.get(pilot.settingsTx);
  validity(launch);
  const settings = { ...settingsRefFor(release.settings, 0), script: settingsScriptFor(release.settings) };
  const nft = settings.policyId + settings.tokenName;
  scriptWitness(launch.tx, settings);
  await signer(launch.tx, release.settings.authKeyHash);
  assert.deepEqual(launch.tx.body().mint(), new Map([[nft, 1n]]));
  const settingsSeed = release.settings.seedUtxo;
  assert.ok(launch.tx.body().toCore().inputs.some(i => inputRef(i) === ref(settingsSeed.txHash, settingsSeed.outputIndex)));
  const settingsRef = stateOutput(launch.tx, settings.address, nft, settingsDatumToData({
    current: riskSettingsData(false, pins.deploymentId, d.attestorKey), next: null, nextApply: null,
  }));

  const result = [], seen = new Set();
  for (const loc of catalog) {
    const instance = derivePolicyV2(d, loc.policy.seed, pins.templateHash);
    const { terms, seed } = parsePolicy({ makePolicy: (seed, quote) => ({ seed,
      terms: { ...quote, policyId: instance.policyId, deploymentId: release.deploymentId } }) }, loc.policy);
    assert.ok(pools.includes(terms.pool) && !seen.has(terms.pool), "Wrong or repeated covered pool");
    seen.add(terms.pool);
    assert.equal(terms.epoch, epoch);
    assert.equal(terms.attestorKey, d.attestorKey);
    const offer = transactions.get(loc.offerTx);
    const buyer = addressOf(terms.buyer), provider = addressOf(terms.provider);
    assert.notEqual(terms.provider.paymentKey, terms.buyer.paymentKey);
    function admission(record, action) {
      assert.ok(permitsIntervalV2(d, epoch, terms.quoteUntilMs, action, ...validity(record)), "Purchase window differs from protocol rules");
      const core = record.tx.body().toCore();
      assert.ok(core.referenceInputs?.some(i => inputRef(i) === settingsRef), "Missing authenticated Settings reference");
      scriptWitness(record.tx, instance);
      return core;
    }
    const issue = admission(offer, "Issue");
    assert.ok(issue.inputs.some(i => inputRef(i) === ref(seed.txHash, seed.outputIndex)) &&
      issue.inputs.every(i => inputs.get(inputRef(i)).address === provider), "Offer funding differs from the provider and seed");
    await signer(offer.tx, terms.provider.paymentKey);
    assert.deepEqual(issue.mint, new Map([[instance.unit, 1n]]));
    const offerRef = stateOutput(offer.tx, instance.address, instance.unit, policyDatumV2("Offer", terms), pilotQuote.reserve);
    const summary = { pool: terms.pool, policyId: instance.policyId, address: instance.address, offerRef,
      offerSlot: offer.block.abs_slot, reserveLovelace: pilotQuote.reserve.toString() };
    const [acceptId] = loc.transactions;
    if (acceptId) {
      const accept = transactions.get(acceptId), core = admission(accept, "Accept");
      assert.ok(!core.mint?.size && core.inputs.some(i => inputRef(i) === offerRef), "Acceptance must consume the funded offer");
      const payerInputs = core.inputs.map(inputRef).filter(r => r !== offerRef).map(r => inputs.get(r));
      assert.ok(payerInputs.length && payerInputs.every(u => u.address === buyer), "Acceptance funding differs from the named buyer");
      await signer(accept.tx, terms.buyer.paymentKey);
      const activeRef = stateOutput(accept.tx, instance.address, instance.unit, policyDatumV2("Active", terms), pilotQuote.reserve);
      const providerPayment = paymentOutput(accept.tx, terms, "ProviderPremium", terms.provider);
      const servicePayment = paymentOutput(accept.tx, terms, "ServiceFee", d.feeAddress);
      Object.assign(summary, { acceptanceTx: acceptId, acceptanceSlot: accept.block.abs_slot, activeRef,
        providerPaymentLovelace: providerPayment.toString(), servicePaymentLovelace: servicePayment.toString() });
    }
    result.push(summary);
  }
  console.log(JSON.stringify({ network: "preprod", verifiedAt: new Date().toISOString(), deploymentId: pins.deploymentId,
    epoch: pilot.epoch, purchaseCutoffUtc: new Date(pilot.cutoffMs).toISOString(),
    settings: { output: settingsRef, address: settings.address, policyId: settings.policyId }, policies: result,
    scope: "Canonical Settings launch, funded offers and listed prospective acceptances" }, null, 2));
}

main().catch(error => { console.error("Preprod pilot verification failed.", error.message); process.exitCode = 1; });
