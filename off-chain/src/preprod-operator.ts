// Node-only Mesh bridge. The Python operator owns the journal and authorizes one
// operation at a time. Signed bytes travel over private stdin/stdout pipes.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BlockfrostProvider, MeshWallet, output, referenceInput, toMeshUtxo, toUtxo, TxBuilder, validity, type BuiltTx, type Utxo } from "@meshsdk/core";
import { deserializeTx } from "@meshsdk/core-cst";
import { launchParts } from "@contracts-library/meshjs";
import { derivePolicyV2, policyTemplateV2 } from "./contract.js";
import { parseCertificateV2, parsePolicy } from "./policy-files.js";
import { readPublicJson } from "./public-json.js";
import { preprodShelleyGenesis, preprodShelleyMs, riskSettingsData } from "./protocol.js";
import { deploymentIdV2, policyWindowsV2, preprodShelleyPoint, type DeploymentV2 } from "./protocol-v2.js";
import { settingsRefFor, settingsScriptFor, type SettingsDeployment } from "./settings.js";
import { readAddressAssets } from "./settlement-network.js";
import { nodeSettlementSources } from "./settlement-files.js";
import { observeSettlementV2, readSettlementV2 } from "./settlement-v2.js";
import { checkManifestV2 } from "./release-v2.js";
import { testWalletWords } from "./test-wallet.js";
import { addressOf, checkConfirmedOutputs, payeeOf, PolicyTransactions } from "./transactions.js";
import { nodeRegistration } from "./underwriting.js";

const encode = (v: unknown) => JSON.stringify(v, (_, x) => typeof x === "bigint" ? x.toString() : x);
const ref = ({ txHash, outputIndex }: { txHash: string; outputIndex: number }) => ({ txHash, outputIndex });
const domain = { name: "preprod" } as const;
const sources = nodeSettlementSources(domain.name);

function ensure(ok: unknown, code: string): asserts ok {
  if (!ok) throw new Error(code);
}

function endpoint() {
  const key = process.env.DEMETER_API_KEY;
  ensure(key && /^[A-Za-z0-9_-]{8,63}$/.test(key), "PREPROD_CREDENTIAL_UNAVAILABLE");
  return `https://${key}.cardano-preprod.blockfrost-m1.dmtr.host/api/v0`;
}

async function wallet(provider: BlockfrostProvider, role: "buyer" | "provider") {
  const path = process.env[role === "buyer" ? "K0NGO_BUYER_WALLET" : "K0NGO_PROVIDER_WALLET"];
  ensure(path?.startsWith("/"), "DEDICATED_WALLET_UNAVAILABLE");
  const w = new MeshWallet({ networkId: 0, fetcher: provider,
    key: { type: "mnemonic", words: testWalletWords(path) } });
  await w.init();
  const payer = await w.getChangeAddress();
  ensure(await w.getNetworkId() === 0, "WRONG_WALLET_NETWORK");
  return { w, payer, payee: payeeOf(payer) };
}

async function funds(provider: BlockfrostProvider, address: string) {
  const assets = await readAddressAssets(provider, address);
  const utxos = (await provider.fetchAddressUTxOs(address)).map(toUtxo);
  const identifiers = new Set(utxos.map(u => `${u.txHash}#${u.outputIndex}`));
  ensure(identifiers.size === utxos.length && utxos.every(u => u.address === address), "INVALID_WALLET_INPUTS");
  const lovelace = utxos.reduce((sum, u) => sum + u.value.lovelace, 0n);
  ensure(lovelace > 0n && lovelace === assets.get("lovelace"), "UNAVAILABLE_WALLET_SNAPSHOT");
  const plain = utxos.filter(u => !u.datum && !u.script && Object.keys(u.value).length === 1);
  return { lovelace, plain };
}

function seedFrom(utxos: Utxo[]) {
  const byRef = (u: Utxo) => `${u.txHash}#${u.outputIndex}`;
  const selected = utxos.filter(u => u.value.lovelace >= 25_000_000n)
    .sort((a, b) => byRef(a).localeCompare(byRef(b)))[0];
  ensure(selected && utxos.some(u => u.value.lovelace >= 5_000_000n && byRef(u) !== byRef(selected)),
    "FUNDING_OR_COLLATERAL_UNAVAILABLE");
  return ref(selected);
}

// The canonical block supplies the lower bound. A quiet period on preprod
// must not consume the inclusion budget before the transaction is built.
export function settingsWindow(tipSlot: number, wallSlot: number) {
  ensure(Number.isSafeInteger(tipSlot) && Number.isSafeInteger(wallSlot) &&
    tipSlot >= 0 && wallSlot >= tipSlot - 2 && wallSlot - tipSlot <= 300, "PREPROD_TIP_UNAVAILABLE");
  return { first: tipSlot, end: Math.max(tipSlot, wallSlot) + 600 };
}

export function hasSubmissionMargin(action: string, lower: number, upper: number, tip: number, wall: number) {
  const margin = action === "settings" ? 90 : 30;
  return tip >= lower && Math.max(tip, wall) + margin < upper;
}

function buildSettings(builder: TxBuilder, settings: SettingsDeployment, picked: Utxo, payer: string,
    deploymentId: string, attestorKey: string, { first, end }: { first: number; end: number }) {
  const launch = launchParts({ script: settingsScriptFor(settings), seedUtxo: toMeshUtxo(picked),
    datum: { current: riskSettingsData(false, deploymentId, attestorKey), next: null, nextApply: null },
    applyAuth: { kind: "key", hash: settings.authKeyHash }, minUtxoLovelace: 4_000_000n });
  return builder.build([launch, validity({ invalidBefore: first, invalidHereafter: end })], { payer });
}

export function envelope(body: Pick<BuiltTx, "fee" | "txHash" | "outputs" | "validity">,
    inputs: Pick<BuiltTx, "inputs" | "referenceInputs" | "collateral" | "change">, signed: string, payer: string) {
  ensure(body.validity?.invalidBefore !== undefined && body.validity.invalidHereafter !== undefined,
    "MISSING_VALIDITY");
  // Account conservatively for locked outputs, every collateral input and the
  // fee. Returning ADA never credits the scenario's gross spend authorization.
  const changes = new Set(inputs.change.map(u => u.outputIndex));
  const gross = body.fee + body.outputs.filter(u => !changes.has(u.outputIndex))
    .reduce((sum, u) => sum + u.value.lovelace, 0n) +
    (inputs.collateral?.inputs ?? []).reduce((sum, u) => sum + u.value.lovelace, 0n);
  const rows = (xs: readonly Utxo[]) => xs.map(u => ({ ...ref(u), address: u.address }));
  return { txid: body.txHash, signed, payer, grossLovelace: gross, feeLovelace: body.fee,
    invalidBefore: body.validity.invalidBefore, invalidHereafter: body.validity.invalidHereafter,
    inputs: rows(inputs.inputs), collateral: rows(inputs.collateral?.inputs ?? []),
    references: rows(inputs.referenceInputs),
    outputs: body.outputs.map(u => ({ ...ref(u), address: u.address, value: u.value, datum: u.datum })) };
}

function inputRefs(signed: string) {
  const body = deserializeTx(signed).body();
  const rows = (xs: ReturnType<typeof body.inputs> | undefined) =>
    (xs?.values() ?? []).map(u => ({ txHash: u.transactionId(), outputIndex: Number(u.index()) }));
  return { inputs: rows(body.inputs()), collateral: rows(body.collateral()), references: rows(body.referenceInputs()) };
}

export function checkInputRefs(signed: string, journal: Record<string, { txHash: string; outputIndex: number }[]>) {
  const key = (u: { txHash: string; outputIndex: number }) => `${u.txHash}#${u.outputIndex}`;
  const all = new Set<string>();
  for (const [kind, members] of Object.entries(inputRefs(signed))) {
    const recorded = journal[kind];
    ensure(Array.isArray(recorded) && recorded.length === members.length &&
      members.map(key).sort().join() === recorded.map(key).sort().join(), "SIGNED_INPUTS_DIFFER");
    for (const u of members) {
      const k = key(u);
      ensure(!all.has(k), "DUPLICATE_INPUT");
      all.add(k);
    }
  }
}

function httpStatus(err: unknown) {
  try { return typeof err === "string" ? JSON.parse(err).status : undefined; }
  catch { return undefined; }
}

async function main() {
  const { action, ...req } = JSON.parse(readFileSync(0, "utf8"));
  const url = endpoint();
  const provider = new BlockfrostProvider(url);
  const builder = new TxBuilder({ provider, network: "preprod" });
  const clock = await observeSettlementV2(provider, domain, sources);
  ensure(clock.slot === builder.slotAt(clock.ms) && clock.ms <= BigInt(Date.now()) + 2000n &&
    BigInt(Date.now()) - clock.ms <= 300000n, "PREPROD_TIP_UNAVAILABLE");

  if (action === "preflight" || action === "release") {
    const [p, b] = await Promise.all([wallet(provider, "provider"), wallet(provider, "buyer")]);
    ensure(p.payee.paymentKey !== b.payee.paymentKey, "TEST_ROLES_SHARE_PAYMENT_KEY");
    const [pf, bf, pp] = await Promise.all([funds(provider, p.payer), funds(provider, b.payer),
      provider.fetchProtocolParameters(Number.NaN)]);
    const roles = { provider: p.payer, buyer: b.payer };
    const excluded: ReturnType<typeof ref>[] = req.exclude ?? [];
    const availableSeeds = pf.plain.filter(u => !excluded.some(x => x.txHash === u.txHash && x.outputIndex === u.outputIndex));
    const readiness = { roles, balances: { provider: pf.lovelace, buyer: bf.lovelace },
      collateralCandidates: { provider: pf.plain.filter(u => u.value.lovelace >= 5_000_000n).length,
        buyer: bf.plain.filter(u => u.value.lovelace >= 5_000_000n).length },
      settingsSeed: seedFrom(availableSeeds), maxTxSize: pp.maxTxSize, coinsPerUtxoSize: pp.coinsPerUtxoSize, tip: clock.slot };
    ensure(pf.lovelace >= 70_000_000n && bf.lovelace >= 20_000_000n &&
      readiness.collateralCandidates.buyer >= 1 && bf.plain.length >= 2 &&
      readiness.maxTxSize === 16384 && readiness.coinsPerUtxoSize > 0, "PREPROD_FUNDING_OR_PARAMETERS_UNAVAILABLE");
    const settings = { seedUtxo: readiness.settingsSeed, authKeyHash: p.payee.paymentKey, applyDelay: 0 };
    if (action === "preflight") {
      // Local evaluation against current preprod parameters. The placeholder datum
      // is solely for unsigned sizing and never leaves this process.
      const picked = pf.plain.find(u => u.txHash === settings.seedUtxo.txHash &&
        u.outputIndex === settings.seedUtxo.outputIndex)!;
      const preview = await buildSettings(builder, settings, picked, p.payer,
        "00".repeat(32), "11".repeat(32), settingsWindow(clock.slot, builder.slotAt(Date.now())));
      const ref = settingsRefFor(settings, 0);
      ensure(preview.outputs.filter(u => u.address === ref.address && u.value[ref.policyId + ref.tokenName] === 1n)
        .length === 1, "SETTINGS_PREVIEW_OUTPUT_DIFFERS");
      return { ...readiness, settingsPreview: { bytes: preview.tx.length / 2, feeLovelace: preview.fee,
        collateralLovelace: preview.collateral?.total, submitted: false, signed: false } };
    }
    const settingsRef = settingsRefFor(settings, 0);
    const covered = req.covered;
    const d: DeploymentV2 = { version: 2, profile: 2, templateHash: policyTemplateV2().hash,
      coveredReset: covered.coveredReset, checkpointHash: covered.checkpointHash,
      checkpointSlot: BigInt(covered.checkpointSlot), systemStartMs: BigInt(covered.systemStartMs),
      attestorKey: req.attestorKey, settlementGenesis: preprodShelleyGenesis,
      settlementOriginMs: preprodShelleyMs, settlementCheckpointHash: preprodShelleyPoint,
      settingsPolicy: settingsRef.policyId, feeAddress: p.payee };
    const deploymentId = await deploymentIdV2(d);
    const release = { deployment: JSON.parse(encode(d)), deploymentId, settlement: domain, settings };
    const pins = { profile: d.profile, templateHash: d.templateHash, attestorKey: d.attestorKey, deploymentId };
    await readSettlementV2(provider, domain, await checkManifestV2(release, pins), sources);
    return { release, pins, settingsRef, readiness };
  }

  const release = readPublicJson(encode(req.release), "release");
  const pins = readPublicJson(encode(req.pins), "pins");
  const deployment = await checkManifestV2(release, pins);
  ensure(deployment.profile === 2 && policyTemplateV2().hash === pins.templateHash, "PREPROD_RELEASE_REQUIRED");
  await readSettlementV2(provider, domain, deployment, sources);
  if (action === "status" || action === "submit") {
    const p = req.pending;
    const tx = await builder.fromCbor(p.signed, { blind: true });
    ensure(tx.txHash === p.txid && tx.validity?.invalidBefore === p.invalidBefore &&
      tx.validity?.invalidHereafter === p.invalidHereafter && tx.fee.toString() === p.feeLovelace &&
      tx.signedKeyHashes.includes(payeeOf(p.payer).paymentKey), "SIGNED_BODY_DIFFERS");
    checkInputRefs(p.signed, p);
    let indexed;
    try { indexed = await provider.get("txs/" + tx.txHash); }
    catch (err) { if (httpStatus(err) !== 404) throw err; }
    if (indexed !== undefined) {
      const { info } = await checkConfirmedOutputs(provider, tx, indexed);
      return { status: "confirmed", ...info };
    }
    if (action === "status") return { status: "missing", tip: clock.slot };
    const stillValid = (slot: number) => hasSubmissionMargin(p.action, p.invalidBefore, p.invalidHereafter,
      slot, builder.slotAt(Date.now()));
    if (!stillValid(clock.slot)) return { status: "deferred", reason: "window" };
    for (const [address, members] of Object.entries(Object.groupBy(
      [...p.inputs, ...p.collateral, ...p.references] as (ReturnType<typeof ref> & { address: string })[], u => u.address))) {
      ensure(members?.length && members.every(u => u.address === address), "INVALID_INPUT_ADDRESS");
      const unspent = await provider.fetchAddressUTxOs(address);
      if (!members.every(u => unspent.some(v => v.output.address === address &&
        v.input.txHash === u.txHash && v.input.outputIndex === u.outputIndex))) {
        return { status: "deferred", reason: "inputs" };
      }
    }
    const fresh = await readSettlementV2(provider, domain, deployment, sources);
    if (!stillValid(fresh.slot)) return { status: "deferred", reason: "window" };
    const res = await fetch(url + "/tx/submit", { method: "POST", redirect: "error",
      headers: { "Content-Type": "application/cbor" }, body: Buffer.from(p.signed, "hex"),
      signal: AbortSignal.timeout(12000) });
    ensure(res.ok && await res.json() === tx.txHash, "SUBMIT_RESULT_UNCERTAIN");
    return { status: "submitted", txid: tx.txHash };
  }

  if (action === "publish-references") {
    // The publisher pays only the fees and the recoverable minimum ADA for
    // these CIP-33 outputs. The referenced provider inputs remain unspent.
    const publisher = await wallet(provider, "buyer");
    ensure(publisher.payer === req.roles.buyer && publisher.payer !== req.roles.provider, "WRONG_PUBLISHER");
    const live = await funds(provider, req.roles.provider);
    const watched: ReturnType<typeof ref>[] = req.referenceInputs;
    ensure(Array.isArray(watched) && watched.length >= 1 && watched.length <= 8, "REFERENCE_INPUTS_REQUIRED");
    const refs = watched.map(row => {
      const u = live.plain.find(x => x.txHash === row.txHash && x.outputIndex === row.outputIndex);
      ensure(u, "REFERENCE_INPUT_SPENT");
      return referenceInput({ utxo: toMeshUtxo(u) });
    });
    const seed = seedFrom(live.plain.filter(u => !watched.some(x => x.txHash === u.txHash && x.outputIndex === u.outputIndex)));
    const policy = derivePolicyV2(deployment, seed, pins.templateHash);
    const settings = settingsRefFor(release.settings, 0);
    const holder = addressOf({ paymentKey: publisher.payee.paymentKey, stake: null });
    const spendable = await funds(provider, publisher.payer);
    const range = settingsWindow(clock.slot, builder.slotAt(Date.now()));
    const scripts = [policy.script, settingsScriptFor(release.settings)];
    const built = await builder.build([
      ...refs, ...scripts.map(scriptRef => output({ address: holder, value: {}, scriptRef })),
      validity({ invalidBefore: range.first, invalidHereafter: range.end }),
    ], { payer: { changeAddress: publisher.payer, utxos: spendable.plain } });
    const scriptOutputs = built.outputs.filter(u => u.script);
    ensure(scriptOutputs.length === 2 && scriptOutputs[0].script?.hash === policy.policyId &&
      scriptOutputs[1].script?.hash === settings.policyId && built.inputs.every(u => u.address === publisher.payer) &&
      !built.collateral?.inputs.length && built.fee < 2000000n &&
      scriptOutputs.every(u => u.address === holder && Object.keys(u.value).length === 1) &&
      scriptOutputs.reduce((sum, u) => sum + u.value.lovelace, 0n) < 80000000n, "REFERENCE_PUBLICATION_DIFFERS");
    await readSettlementV2(provider, domain, deployment, sources, range);
    await built.sign({ signers: publisher.w });
    ensure(built.signedTx, "MISSING_PUBLISHER_SIGNATURE");
    return { ...envelope(built, built, built.signedTx, publisher.payer), seed, holder,
      scripts: scriptOutputs.map((u, i) => ({ index: u.outputIndex, policyId: u.script!.hash,
        address: i === 0 ? policy.address : settings.address, lovelace: u.value.lovelace })) };
  }

  const role = action === "accept" || action === "claim" ? "buyer" : "provider";
  const { w, payer, payee } = await wallet(provider, role);
  ensure(payer === req.roles[role], "WALLET_PAYER_DIFFERS");
  if (action === "quote") {
    const epoch = BigInt(req.epoch);
    const used = req.exclude as ReturnType<typeof ref>[];
    const seed = seedFrom((await funds(provider, payer)).plain.filter(u =>
      !used.some(v => v.txHash === u.txHash && v.outputIndex === u.outputIndex)));
    return { seed, quote: { provider: payee, buyer: payeeOf(req.roles.buyer), beneficiary: payeeOf(req.roles.buyer),
      pool: req.pool, epoch, quoteUntilMs: policyWindowsV2(deployment, epoch).cutoff, attestorKey: pins.attestorKey } };
  }
  if (action === "settings") {
    const settings = release.settings;
    const candidates = await funds(provider, payer);
    const selected = candidates.plain.find(u => u.txHash === settings.seedUtxo.txHash &&
      u.outputIndex === settings.seedUtxo.outputIndex);
    ensure(selected && payee.paymentKey === settings.authKeyHash, "SETTINGS_SEED_OR_AUTH_DIFFERS");
    const tip = await readSettlementV2(provider, domain, deployment, sources);
    const end = settingsWindow(tip.slot, builder.slotAt(Date.now()));
    await readSettlementV2(provider, domain, deployment, sources, end);
    const built = await buildSettings(builder, settings, selected, payer, pins.deploymentId, pins.attestorKey, end);
    await readSettlementV2(provider, domain, deployment, sources, end);
    await built.sign({ signers: w });
    ensure(built.signedTx, "MISSING_SETTINGS_SIGNATURE");
    return envelope(built, built, built.signedTx, payer);
  }

  const client = await PolicyTransactions.forV2(provider, release, pins, sources,
    nodeRegistration(req.native, String(req.bootSlot)));
  const policy = parsePolicy(client, readPublicJson(encode(req.policy), "policy"));
  const windows = policyWindowsV2(deployment, policy.terms.epoch);
  if (action === "expire") ensure(clock.ms >= windows.claimUntil, "LIVE_WINDOW_NOT_OPEN");
  if (action === "claim") ensure(clock.ms >= windows.claimFrom, "LIVE_WINDOW_NOT_OPEN");
  if (action === "offer" || action === "accept") ensure(clock.ms >= windows.opens, "LIVE_WINDOW_NOT_OPEN");
  let prepared;
  switch (action) {
    case "offer": prepared = await client.buildOffer(payer, policy); break;
    case "accept": prepared = await client.buildAccept(payer, policy); break;
    case "cancel": prepared = await client.buildCancel(payer, policy); break;
    case "claim": prepared = await client.buildClaim(payer, policy,
      parseCertificateV2(readPublicJson(encode(req.certificate), "certificate"))); break;
    case "expire": prepared = await client.buildExpiry(payer, policy); break;
    default: throw new Error("UNKNOWN_OPERATION");
  }
  const signed = await prepared.sign(w);
  return { ...envelope(prepared.body, prepared, signed, payer), terms: prepared.policy.terms };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().then(v => process.stdout.write(encode(v) + "\n")).catch(err => {
  const code = err instanceof Error && /^[A-Z_]+$/.test(err.message) ? err.message : "MESH_OPERATION_UNAVAILABLE";
  process.stdout.write(encode({ error: code }) + "\n");
  process.exitCode = 1;
});
