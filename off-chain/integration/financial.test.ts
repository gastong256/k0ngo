// Each suite shares one provider and creates new wallets. Only the scaffold owns Yaci.
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { config } from "dotenv";
import {
  MeshWallet, TxBuilder, YaciProvider, guard, mint, output, referenceInput, serializeData, spend,
  toMeshUtxo, toUtxo, validity, type BuiltTx, type TxPart, type UTxO,
} from "@meshsdk/core";
import { applyParts, launchParts, proposalTiming, proposeParts, type SettingsDatum } from "@contracts-library/meshjs";
import { describe, expect, it, vi } from "vitest";
import {
  PolicyTransactions, confirmOutputs, deploymentId, derivePolicy, eventMessage, hasBundledBlueprint,
  makePolicy, mintRedeemer, parseCertificate, payeeOf, pilotQuote, policyDatum, policyTemplate, policyWindows,
  preprodShelleyGenesis, readLovelaceBalance, readSettlement, receiptData, riskSettingsData, settingsRefFor, settingsScriptFor,
  spendRedeemer, stateTokenName, taggedPayment, verifyRelease, type Certificate, type DeploymentV1, type Policy,
  type RegistrationReader, type Prepared, type Release,
} from "../src/index.js";

import { nodeRegistration } from "../src/underwriting.js";

config({ path: "../.env", override: false });
const endpoint = process.env.INDEXER_URL?.trim();
const admin = process.env.YACI_ADMIN_URL?.trim();
const strict = !!process.env.CARDANO_INIT_REQUIRE_DEVNET;
// Time budget is selected before genesis and applies to this entire run.
const expiryWait = Number(process.env.K0NGO_EXPIRY_WAIT_SECONDS ?? "0");
if (!Number.isSafeInteger(expiryWait) || expiryWait < 0 || expiryWait > 176400) throw new Error("Expiry wait must be 0..176400 seconds");
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const random = (size: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(size))).toString("hex");
const encode = (v: unknown) => JSON.stringify(v, (_, x) => typeof x === "bigint" ? x.toString() : x, 2);
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const save = (path: string, d: unknown) => writeFileSync(path, encode(d) + "\n", { flag: "wx", mode: 0o600 });
const note = (name: string, d: unknown) => console.log(name, encode(d));
function directory(name: string) {
  const parent = process.env.K0NGO_FINANCIAL_ARTIFACTS;
  if (!parent) return mkdtempSync(join(tmpdir(), "k0ngo-" + name + "-"));
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  return mkdtempSync(join(resolve(parent), name + "-"));
}
async function until<T>(read: () => Promise<T>, ready: (v: T) => boolean, timeout = 45000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (ready(value)) return value;
    await sleep(750);
  } while (Date.now() < end);
  throw new Error("Timed out waiting for indexed financial state");
}
const live = (n: YaciProvider, addr: string) => n.fetchAddressUTxOs(addr);
const ada = async (n: YaciProvider, addr: string) =>
  (await live(n, addr)).reduce((sum, u) => sum + toUtxo(u).value.lovelace, 0n);

async function role(n: YaciProvider, fund: boolean) {
  const wallet = new MeshWallet({ networkId: 0, fetcher: n, submitter: n,
    key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  if (fund) {
    await n.addressTopup(address, "8");
    await n.addressTopup(address, "350");
    await n.addressTopup(address, "355");
    await until(() => live(n, address), us => us.length >= 3);
  }
  return { wallet, address, payee: payeeOf(address) };
}
async function roles(recordDir: string) {
  if (!endpoint || !admin || !hasBundledBlueprint()) throw new Error("Live financial suite requires both Yaci endpoints and blueprint");
  for (const url of [endpoint, admin]) {
    if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname)) throw new Error("Disposable tests require loopback");
  }
  const n = new YaciProvider(endpoint, admin);
  const settlement = { name: "yaci" as const, blockOneHash: (await n.get("blocks/1")).hash };
  const { network } = await readSettlement(n, settlement);
  const lender = await role(n, true), buyer = await role(n, true), beneficiary = await role(n, false), operator = await role(n, true);
  expect(new Set([lender.address, buyer.address, beneficiary.address, operator.address]).size).toBe(4);
  return { n, recordDir, settlement, builder: new TxBuilder({ network, provider: n }), lender, buyer, beneficiary, operator };
}
type Roles = Awaited<ReturnType<typeof roles>>;
type Role = Roles["buyer"];
type Covered = Pick<DeploymentV1, "systemStartMs" | "checkpointSlot" | "checkpointHash" | "coveredReset">;
const seedOf = (u: UTxO) => ({ txHash: u.input.txHash, outputIndex: u.input.outputIndex });
async function seed(n: YaciProvider, r: Role) {
  const candidates = (await live(n, r.address)).filter(u => u.output.amount.length === 1 && !u.output.plutusData &&
    !u.output.scriptRef && toUtxo(u).value.lovelace > 10_000_000n);
  if (!candidates[0]) throw new Error("Dedicated funding seed unavailable");
  return candidates[0];
}
async function deliver(r: Roles, built: BuiltTx, who: Role) {
  await built.sign({ signers: who.wallet });
  await built.submit();
  const { outputs } = await confirmOutputs(r.n, built);
  await until(() => live(r.n, who.address), us => us.some(u => u.input.txHash === built.txHash));
  return outputs;
}
async function configure(r: Roles, covered: Covered, key: string, registration: RegistrationReader) {
  const u = await seed(r.n, r.operator);
  const settings = { seedUtxo: seedOf(u), authKeyHash: r.operator.payee.paymentKey, applyDelay: 0 };
  const ref = settingsRefFor(settings, 0);
  const deployment = { ...covered, version: 1, settlementGenesis: preprodShelleyGenesis,
    settingsPolicy: ref.policyId, feeAddress: r.operator.payee };
  const release: Release = { deployment, deploymentId: await deploymentId(deployment), templateHash: policyTemplate().hash,
    settlement: r.settlement, settings };
  await verifyRelease(release);
  const script = settingsScriptFor(settings);
  const current = riskSettingsData(false, release.deploymentId, key);
  const datum: SettingsDatum = { current, next: null, nextApply: null };
  const auth = { kind: "key" as const, hash: settings.authKeyHash };
  await deliver(r, await r.builder.build(launchParts({ script, seedUtxo: u, datum, applyAuth: auth,
    minUtxoLovelace: 4_000_000n }), { payer: r.operator.address }), r.operator);
  const find = async () => (await live(r.n, ref.address)).find(u => u.output.amount.some(a => a.unit === ref.policyId + ref.tokenName))!;
  const pause = async () => {
    const at = async () => Number((await readSettlement(r.n, r.settlement)).ms);
    const timing = { validFrom: await at(), applyDelay: 0, ttlMs: 15000 };
    const next = riskSettingsData(true, release.deploymentId, key);
    const propose = proposeParts({ script, settingsUtxo: await find(), datum, newValue: next, proposeAuth: auth, ...timing });
    await deliver(r, await r.builder.build(propose, { payer: r.operator.address }), r.operator);
    const { nextApply } = proposalTiming(timing);
    const validFrom = await until(at, ms => ms >= nextApply);
    const apply = applyParts({ script, settingsUtxo: await find(), datum: { current, next, nextApply }, applyAuth: auth, validFrom });
    const outputs = await deliver(r, await r.builder.build(apply, { payer: r.operator.address }), r.operator);
    const confirmed = outputs.find(u => u.output.address === ref.address)!;
    expect(confirmed.output.plutusData).toBe(serializeData({ alternative: 0, fields: [next,
      { alternative: 1, fields: [] }, { alternative: 1, fields: [] }] }));
    note("Confirmed paused v1 Settings", confirmed.input);
  };
  return { release, client: new PolicyTransactions(r.n, release, registration), ref, find, pause };
}
type Setup = Awaited<ReturnType<typeof configure>>;

async function confirmed(r: Roles, prepared: Prepared, who: Role, label: string) {
  await prepared.sign(who.wallet);
  await prepared.submit();
  const res = await prepared.confirm();
  await until(() => live(r.n, who.address), us => us.some(u => u.input.txHash === prepared.body.txHash));
  save(join(r.recordDir, res.info.hash + ".json"), { operation: label, policy: prepared.policy, inclusion: res.info,
    validity: prepared.body.validity, outputs: res.outputs.map(u => ({ index: u.input.outputIndex, address: u.output.address,
      amount: u.output.amount, datum: u.output.plutusData ?? null })) });
  note(label, { tx: res.info.hash, block: res.info.block, slot: res.info.slot, fee: res.info.fees,
    policy: prepared.policy.terms.policyId, validity: prepared.body.validity });
  return res;
}
async function offer(r: Roles, s: Setup, pool: string, epoch: bigint, key: string) {
  const { release, client } = s;
  const p = makePolicy(release, seedOf(await seed(r.n, r.lender)), { provider: r.lender.payee, buyer: r.buyer.payee,
    beneficiary: r.beneficiary.payee, epoch, pool, attestorKey: key, quoteUntilMs: policyWindows(release.deployment, epoch).cutoff });
  const before = await ada(r.n, r.lender.address);
  const tx = await client.buildOffer(r.lender.address, p);
  await confirmed(r, tx, r.lender, "Funded offer");
  expect(await ada(r.n, r.lender.address)).toBe(before - pilotQuote.reserve - tx.body.fee);
  return p;
}
function receipt(outputs: UTxO[], p: Policy, kind: Parameters<typeof receiptData>[1], address: string, principal: bigint) {
  const matches = outputs.filter(u => u.output.plutusData === serializeData(receiptData(p.terms.policyId, kind, 0n)));
  expect(matches.length).toBe(1);
  expect(matches[0]?.output.address).toBe(address);
  expect(matches[0]!.output.amount.map(({ unit, quantity }) => ({ unit, quantity })))
    .toEqual([{ unit: "lovelace", quantity: String(principal) }]);
}
async function accept(r: Roles, s: Setup, p: Policy) {
  const balances = () => Promise.all([ada(r.n, r.buyer.address), ada(r.n, r.lender.address), ada(r.n, r.operator.address)]);
  const before = await balances();
  const tx = await s.client.buildAccept(r.buyer.address, p);
  const { info, outputs } = await confirmed(r, tx, r.buyer, "Paid acceptance");
  const after = await balances();
  expect(after).toEqual([before[0] - pilotQuote.premium - tx.body.fee, before[1] + 3_000_000n, before[2] + 2_000_000n]);
  receipt(outputs, p, "ProviderPremium", r.lender.address, 3_000_000n);
  receipt(outputs, p, "ServiceFee", r.operator.address, 2_000_000n);
  const id = derivePolicy(s.release.deployment, p.seed, s.release.templateHash);
  const active = outputs.filter(u => u.output.address === id.address && u.output.plutusData === serializeData(policyDatum("Active", p.terms)));
  expect(active.length).toBe(1);
  expect(toUtxo(active[0]!).value).toEqual({ lovelace: pilotQuote.reserve, [id.unit]: 1n });
  const acceptedMs = r.builder.timeAt(Number(info.slot));
  expect(BigInt(acceptedMs)).toBeLessThan(p.terms.quoteUntilMs);
  expect(BigInt(info.slot)).toBeLessThan(BigInt(info.invalidAfter));
  note("Confirmed lovelace changes [buyer, provider, fee address]", after.map((v, i) => v - before[i]));
  return { info, acceptedMs, active: active[0]! };
}
async function rejectedByPlutus(f: Promise<unknown>, description: string) {
  await expect(f).rejects.toMatchObject({ code: "EVALUATION_FAILED" });
  console.log("Plutus rejected", description);
}

async function rejectedSpent(r: Roles, prepared: Prepared) {
  const submission = vi.spyOn(r.n, "submitTx");
  try {
    await expect(prepared.submit()).rejects.toMatchObject({ code: expect.stringMatching(/^(REJECTED|SUBMIT_FAILED)$/) });
    expect(submission).toHaveBeenCalledTimes(1);
    // Inspect only the node's diagnostic category. The provider's exception
    // also carries request data which should never be written to a report.
    const delivery = submission.mock.results[0].value as Promise<unknown>;
    const reason = await delivery.then(() => "", err => String(err instanceof Error ? err.message : err));
    expect(/BadInputsUTxO|Unknown transaction input|already spent|badInputs/i.test(reason)).toBe(true);
  } finally { submission.mockRestore(); }
}

const financial = endpoint || (strict && process.env.K0NGO_YACI_LIVE === "1") ? describe : describe.skip;
financial("K0NGO financial transactions on the scaffold Yaci devnet", () => {
  it("confirms cancellation, a stale race and payout controls in a separate synthetic attack fixture", async () => {
    const r = await roles(directory("attack-controls"));
    const observed = await readLovelaceBalance(r.n, r.buyer.address);
    expect(observed).toBe(await ada(r.n, r.buyer.address));
    expect(observed).toBeGreaterThan(0n);
    note("CLI balance reader on funded Yaci buyer (lovelace)", observed);
    const keys = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    const key = Buffer.from(await crypto.subtle.exportKey("raw", keys.publicKey)).toString("hex");
    const pool = random(28), epoch = 4n;
    const now = (await readSettlement(r.n, r.settlement)).ms;
    const s = await configure(r, { systemStartMs: now - 10000n, coveredReset: random(32), checkpointSlot: 0n,
      checkpointHash: random(32) }, key, async () => ({ pointSlot: 100n, pointHash: random(32) }));
    const cancelled = await offer(r, s, pool, epoch, key);
    const compete = await s.client.buildAccept(r.buyer.address, cancelled);
    expect("sign" in compete.body || "submit" in compete.body).toBe(false);
    const get = r.n.get.bind(r.n);
    const drift = vi.spyOn(r.n, "get").mockImplementation(async path =>
      path === "blocks/1" ? { ...await get(path), hash: "ab".repeat(32) } : get(path));
    try { await expect(compete.sign(r.buyer.wallet)).rejects.toThrow(/checkpoint mismatch/); }
    finally { drift.mockRestore(); }
    await compete.sign(r.buyer.wallet);
    const cancel = await s.client.buildCancel(r.lender.address, cancelled);
    const before = await ada(r.n, r.lender.address);
    const returned = await confirmed(r, cancel, r.lender, "Cancelled unaccepted offer");
    receipt(returned.outputs, cancelled, "ReserveReturn", r.lender.address, pilotQuote.reserve);
    expect(await ada(r.n, r.lender.address)).toBe(before + pilotQuote.reserve - cancel.body.fee);
    await rejectedSpent(r, compete);
    await expect(s.client.buildAccept(r.buyer.address, cancelled)).rejects.toThrow(/state UTxO unavailable/);
    console.log("Ledger rejected signed competing acceptance after cancellation", compete.body.txHash);

    const a = await offer(r, s, pool, epoch, key), b = await offer(r, s, pool, epoch, key);
    const identity = (p: Policy) => derivePolicy(s.release.deployment, p.seed, s.release.templateHash);
    const ids = [identity(a), identity(b)];
    const refTx = await r.builder.build(output({ address: r.beneficiary.address, value: { lovelace: 50_000_000n },
      scriptRef: ids[0].script }), { payer: r.operator.address });
    const refOutputs = await deliver(r, refTx, r.operator);
    const reference = refOutputs.find(u => u.output.scriptHash === ids[0].policyId);
    expect(reference).toBeDefined();
    const scriptRef = refTx.outputs.find(u => u.outputIndex === reference!.input.outputIndex && u.script?.hash === ids[0].policyId)!;
    const pair: TxPart[] = [referenceInput({ utxo: await s.find() }), guard.pubKey({ address: r.buyer.address }),
      validity({ from: (await readSettlement(r.n, r.settlement)).ms, until: a.terms.quoteUntilMs })];
    const premiums: TxPart[] = [];
    const { coinsPerUtxoSize } = await r.n.fetchProtocolParameters();
    for (const [i, p] of [a, b].entries()) {
      const id = ids[i];
      pair.push(spend.plutus({ utxo: (await live(r.n, id.address))[0]!, script: i === 0 ? { reference: scriptRef } : id.script,
        redeemer: { data: spendRedeemer({ kind: "Accept" }) } }),
        output({ address: id.address, value: { lovelace: pilotQuote.reserve, [id.unit]: 1n },
          datum: { type: "inline", data: policyDatum("Active", p.terms) } }),
        taggedPayment(id.policyId, "ServiceFee", r.operator.payee, coinsPerUtxoSize));
      premiums.push(taggedPayment(id.policyId, "ProviderPremium", r.lender.payee, coinsPerUtxoSize));
    }
    const positive = await r.builder.build([...pair, ...premiums], { payer: r.buyer.address });
    expect(positive.redeemers.length).toBe(2);
    await rejectedByPlutus(r.builder.build([...pair, premiums[0]], { payer: r.buyer.address }),
      "one premium for two authentic policies sharing a provider");
    const { active } = await accept(r, s, a);
    await s.pause();
    await expect(s.client.buildAccept(r.buyer.address, b)).rejects.toThrow(/Settings do not permit/);
    const w = policyWindows(s.release.deployment, epoch);
    await until(async () => (await readSettlement(r.n, r.settlement)).ms, t => t >= w.claimFrom, 330000);
    const event = { version: 1, deploymentId: s.release.deploymentId, settlementGenesis: preprodShelleyGenesis,
      coveredReset: s.release.deployment.coveredReset, epoch, pool, firstSlot: epoch * 600n, endExclusive: (epoch + 1n) * 600n,
      vrfKeyHash: random(32), contextDigest: random(32), evidenceDigest: random(32), anchorHash: random(32),
      attestorKey: key, verifierVersion: 1, result: 0 as const };
    const signature = Buffer.from(await crypto.subtle.sign("Ed25519", keys.privateKey, eventMessage(event))).toString("hex");
    const cert = { event, signature };
    const id = ids[0];
    const evalClaim = async (c: Certificate, address: string, amount: bigint) => r.builder.build([
      spend.plutus({ utxo: active, script: id.script, redeemer: { data: spendRedeemer({ kind: "Claim", ...c }) } }),
      mint.plutus({ script: id.script, assets: { [stateTokenName]: -1n }, redeemer: { data: mintRedeemer("Burn") } }),
      output({ address, value: { lovelace: amount }, datum: { type: "inline", data: receiptData(id.policyId, "Payout", 0n) } }),
      validity({ from: w.claimFrom, until: w.claimFrom + 120000n }),
    ], { payer: r.buyer.address });
    const amount = pilotQuote.reserve, target = r.beneficiary.address;
    await rejectedByPlutus(evalClaim({ event, signature: "00".repeat(64) }, target, amount), "altered signature");
    await rejectedByPlutus(evalClaim({ event: { ...event, contextDigest: random(32) }, signature }, target, amount), "altered context");
    await rejectedByPlutus(evalClaim(cert, r.buyer.address, amount), "redirected beneficiary");
    await rejectedByPlutus(evalClaim(cert, target, amount - 1n), "one lovelace missing");
    const positiveEvent = { ...event, result: 1 as const };
    const positiveSignature = Buffer.from(await crypto.subtle.sign("Ed25519", keys.privateKey, eventMessage(positiveEvent))).toString("hex");
    await rejectedByPlutus(evalClaim({ event: positiveEvent, signature: positiveSignature }, target, amount), "validly signed positive event");
    const duplicate = await s.client.buildClaim(r.operator.address, a, cert);
    await duplicate.sign(r.operator.wallet);
    const prior = await ada(r.n, target);
    const claim = await s.client.buildClaim(r.buyer.address, a, cert);
    const result = await confirmed(r, claim, r.buyer, "Synthetic attack control paid after pause");
    receipt(result.outputs, a, "Payout", target, amount);
    expect(await ada(r.n, target)).toBe(prior + amount);
    await rejectedSpent(r, duplicate);
    await expect(s.client.buildClaim(r.buyer.address, a, cert)).rejects.toThrow(/state UTxO unavailable/);
    expect((await live(r.n, id.address)).some(u => u.output.amount.some(a => a.unit === id.unit))).toBe(false);
    save(join(r.recordDir, "checks.json"), { settlement: r.settlement, fixture: "synthetic financial negative controls",
      cancellation: cancel.body.txHash, rejectedCompetingAcceptance: compete.body.txHash, fundedPolicy: a.terms.policyId,
      confirmedPayout: result.info.hash, beneficiaryDelta: (await ada(r.n, target)) - prior,
      rejected: ["shared premium", "altered signature", "altered context", "changed beneficiary", "short payout", "signed positive event", "duplicate claim"],
      pausedSettings: true });
    console.log("Synthetic attack control: confirmed full payout, burn and duplicate-claim refusal.");
  }, 440000);

  it("binds timely purchases to a precommitted native epoch and settles verified outcomes", async () => {
    const dir = directory("prospective"), r = await roles(dir);
    console.log("Public prospective record", dir);
    const privateDir = mkdtempSync(join(tmpdir(), "k0ngo-quote-"));
    const connectionFile = join(privateDir, "node.json");
    const child = spawn("python3", ["-B", "../evidence/yaci_scenario.py", dir, connectionFile], { stdio: ["ignore", "inherit", "inherit"] });
    const exited = once(child, "exit");
    const readWhenReady = async (name: string, ms: number) => {
      await until(async () => {
        if (existsSync(join(dir, name))) return true;
        if (child.exitCode !== null || child.signalCode) throw new Error("Native scenario stopped before " + name);
        return false;
      }, v => v, ms);
      return json(join(dir, name));
    };
    try {
      const c = await readWhenReady("covered.json", 45000);
      const reader = json(connectionFile);
      const s = await configure(r, { systemStartMs: BigInt(c.systemStartMs), checkpointSlot: BigInt(c.checkpointSlot),
        checkpointHash: c.checkpointHash, coveredReset: c.coveredReset }, c.attestorKey, nodeRegistration(reader.node, reader.boot));
      save(join(dir, "release.json"), s.release);
      const policies: Record<string, Policy> = {};
      const purchases: Record<string, unknown> = {};
      for (const name of ["small", "large"]) {
        const p = await offer(r, s, c.pools[name], BigInt(c.epoch), c.attestorKey);
        const { policyId, deploymentId: domain, ...quote } = p.terms;
        const policyFile = join(dir, name + "-policy.json");
        save(policyFile, { seed: p.seed, quote });
        if (name === "small") {
          const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "src/policy-cli.ts", "accept",
            "--network", "yaci", "--release", join(dir, "release.json"), "--policy", policyFile,
            "--payer", r.buyer.address, "--out", join(dir, "unsigned-accept.cbor")], { timeout: 20000 });
          const preview = JSON.parse(stdout);
          expect(preview.policyId).toBe(policyId);
          expect(preview.deploymentId).toBe(domain);
          expect(preview.payerLovelaceBefore).toBe(String(await ada(r.n, r.buyer.address)));
          save(join(dir, "cli-accept.json"), preview);
        }
        const a = await accept(r, s, p);
        policies[name] = p;
        purchases[name] = { policy: { version: 1, deployment: s.release.deployment, deploymentId: s.release.deploymentId,
          templateHash: s.release.templateHash, pool: p.terms.pool, epoch: p.terms.epoch, attestorKey: c.attestorKey },
          locator: { acceptanceTx: a.info.hash, seed: { txId: p.seed.txHash, outputIndex: p.seed.outputIndex } },
          block: a.info.block, slot: a.info.slot, acceptedMs: a.acceptedMs, cutoffMs: p.terms.quoteUntilMs,
          validitySlots: [a.info.invalidBefore, a.info.invalidAfter], activeOutput: a.active };
      }
      save(join(dir, "purchases.json"), purchases);
      await s.pause();
      const results = await readWhenReady("verifications.json", 440000);
      expect(await exited).toEqual([0, null]);
      const paid: string[] = [], expired: string[] = [];
      for (const [name, p] of Object.entries(policies)) {
        const fact = results[name], file = join(dir, name, "certificate.json");
        expect(fact.checked).toBe(600);
        if (existsSync(file)) {
          expect(fact.preprodAcceptanceFound).toBe(true);
          expect(fact.attestExit).toBe(0);
        }
        if (fact.outcome === "VALID_K_ZERO" && existsSync(file)) {
          await until(async () => (await readSettlement(r.n, r.settlement)).ms,
            ms => ms >= policyWindows(s.release.deployment, p.terms.epoch).claimFrom, 90000);
          const cert = parseCertificate(json(file)), before = await ada(r.n, r.beneficiary.address);
          const tx = await s.client.buildClaim(r.buyer.address, p, cert);
          const res = await confirmed(r, tx, r.buyer, "Native certified payout");
          receipt(res.outputs, p, "Payout", r.beneficiary.address, pilotQuote.reserve);
          expect(await ada(r.n, r.beneficiary.address)).toBe(before + pilotQuote.reserve);
          await expect(s.client.buildClaim(r.buyer.address, p, cert)).rejects.toThrow(/state UTxO unavailable/);
          paid.push(res.info.hash);
        }
        if (fact.outcome === "VALID_K_POSITIVE") {
          if (existsSync(file)) expect(parseCertificate(json(file)).event.result).toBe(1);
          const tx = await s.client.buildExpiry(r.buyer.address, p);
          expect(tx.body.validity?.from).toBe(Number(policyWindows(s.release.deployment, p.terms.epoch).claimUntil));
          receipt(tx.body.outputs.map(toMeshUtxo), p, "ReserveReturn", r.lender.address, pilotQuote.reserve);
          const expiry = { hash: tx.body.txHash, validity: tx.body.validity, fee: tx.body.fee,
            exUnits: tx.body.exUnits, reserveReturn: pilotQuote.reserve };
          save(join(dir, name + "-unsigned-expiry.json"), expiry);
          note("Balanced positive-case expiry", expiry);
          const deadline = Date.now() + expiryWait * 1000;
          const firstSlot = tx.body.validity!.invalidBefore!;
          let { slot } = await readSettlement(r.n, r.settlement);
          while (slot < firstSlot && Date.now() < deadline) {
            await sleep(Math.min(30000, Math.max(1, deadline - Date.now()), (firstSlot - slot) * 1000));
            ({ slot } = await readSettlement(r.n, r.settlement));
          }
          if (slot < firstSlot) {
            await expect(tx.sign(r.buyer.wallet)).rejects.toThrow(/outside its settlement window/);
          } else {
            const before = await ada(r.n, r.lender.address);
            const res = await confirmed(r, tx, r.buyer, "Expired positive policy");
            receipt(res.outputs, p, "ReserveReturn", r.lender.address, pilotQuote.reserve);
            expect(await ada(r.n, r.lender.address)).toBe(before + pilotQuote.reserve);
            expired.push(res.info.hash);
          }
        }
      }
      save(join(dir, "settlements.json"), { paid, expired });
      expect(paid.length, "Confirmed genuine zero payouts").toBeGreaterThan(0);
      expect(expired.length, "Confirmed positive expiries").toBeGreaterThan(0);
    } finally {
      if (child.exitCode === null && !child.signalCode) child.kill("SIGTERM");
      await exited;
      rmSync(privateDir, { recursive: true, force: true });
    }
  }, 560000 + expiryWait * 1000);
});
