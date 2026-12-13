import { readFileSync } from "node:fs";
import { serializeData } from "@meshsdk/core";
import { expect, it } from "vitest";
import {
  deploymentData, deploymentId, eventMessage, termsData, policyDatum, policyWindows, qualifiesZero,
  receiptData, receiptLovelace, riskSettingsData, mintRedeemer, spendRedeemer, pilotQuote, stateTokenName, type DeploymentV1, type EventV1,
  type Payee, type PaymentKind, type PolicyTermsV1,
} from "./protocol.js";
import { verifyPreprodProvider } from "./preprod.js";

function fixture(name: string) {
  return JSON.parse(readFileSync(new URL(`../../protocol/v1/${name}.json`, import.meta.url), "utf8"));
}

const v = fixture("vectors");
const asEvent = (e: Record<string, any>): EventV1 => ({
  ...e, epoch: BigInt(e.epoch), firstSlot: BigInt(e.firstSlot), endExclusive: BigInt(e.endExclusive),
}) as EventV1;
const d: DeploymentV1 = { ...v.deployment, systemStartMs: BigInt(v.deployment.systemStartMs), checkpointSlot: BigInt(v.deployment.checkpointSlot) };
const t: PolicyTermsV1 = { ...v.terms, epoch: BigInt(v.terms.epoch), quoteUntilMs: BigInt(v.terms.quoteUntilMs) };
const zero = asEvent(v.cases[0].event);
const sig = v.cases[0].signature;

it("serializes Deployment, both states, typed Settings and receipts to the independent golden bytes", async () => {
  const expected = v.abiCbor;
  expect(serializeData(deploymentData(d))).toBe(expected.deployment);
  expect(await deploymentId(d)).toBe(t.deploymentId);
  expect(serializeData(termsData(t))).toBe(expected.terms);
  expect(serializeData(policyDatum("Offer", t))).toBe(expected.offer);
  expect(serializeData(policyDatum("Active", t))).toBe(expected.active);
  expect(serializeData(riskSettingsData(false, t.deploymentId, t.attestorKey))).toBe(expected.current);
  expect(serializeData(receiptData(t.policyId, "Payout", 0n))).toBe(expected.payoutReceipt);
  for (const [kind, bytes] of [["Accept", "d87980"], ["Cancel", "d87a80"], ["Expire", "d87c80"]] as const) {
    expect(serializeData(spendRedeemer({ kind }))).toBe(bytes);
  }
  expect(serializeData(mintRedeemer("Issue"))).toBe("d87980");
  expect(serializeData(mintRedeemer("Burn"))).toBe("d87a80");
  // Claim constructor 2 carries the typed Event and the raw 64-byte signature.
  const cbor = v.cases[0].messageHex.slice("K0NGO/EVENT/1".length * 2);
  expect(serializeData(spendRedeemer({ kind: "Claim", event: zero, signature: sig })))
    .toBe("d87b9f" + cbor + "5840" + sig + "ff");
});

it.each(v.cases)("reproduces the signed $name event and its payout classification", async (item) => {
  const e = asEvent(item.event);
  const bytes = eventMessage(e);
  expect(Buffer.from(bytes).toString("hex")).toBe(item.messageHex);
  const key = await crypto.subtle.importKey("raw", Buffer.from(e.attestorKey, "hex"), "Ed25519", false, ["verify"]);
  expect(await crypto.subtle.verify("Ed25519", key, Buffer.from(item.signature, "hex"), bytes)).toBe(true);
  expect(await qualifiesZero(d, { ...t, pool: e.pool }, e, item.signature)).toBe(item.qualifiesZero);
});

it("verifies the v1 event and terms supplied at invocation when a caller reuses its form", async () => {
  const event = { ...zero };
  const terms = { ...t };
  const deployment = structuredClone(d);
  const verification = qualifiesZero(deployment, terms, event, sig);
  // The first digest is asynchronous. These writes precede its continuation.
  event.contextDigest = "ab".repeat(32);
  terms.attestorKey = "12".repeat(32);
  deployment.checkpointHash = "34".repeat(32);
  expect(await verification).toBe(true);
});

it("keeps an invalid pending v1 signature invalid when the form loads a signed positive fact", async () => {
  const positive = v.cases.find((sample: { event: EventV1 }) => sample.event.result === 1);
  const event = { ...zero };
  const verification = qualifiesZero(d, t, event, positive.signature);
  Object.assign(event, asEvent(positive.event));
  expect(await verification).toBe(false);
});

it.each(v.mutationsOfZero)("rejects $name", async (m) => {
  const changed = { ...v.cases[0].event };
  if (m.field !== "signature") changed[m.field] = m.value;
  expect(await qualifiesZero(d, t, asEvent(changed), m.field === "signature" ? m.value : sig)).toBe(false);
});

it("verifies scope independently of signed fields and permits distinct policies to use the same fact", async () => {
  expect(await qualifiesZero(d, { ...t, policyId: "2a".repeat(28), beneficiary: t.buyer }, zero, sig)).toBe(true);
  for (const terms of [{ ...t, attestorKey: "c0".repeat(32) }, { ...t, pool: "c0".repeat(28) }, { ...t, epoch: 6n }]) {
    expect(await qualifiesZero(d, terms, zero, sig)).toBe(false);
  }
  for (const other of [{ ...d, settingsPolicy: t.policyId }, { ...d, checkpointSlot: 1n },
                        { ...d, systemStartMs: d.systemStartMs + 1000n }, { ...d, feeAddress: t.provider }]) {
    expect(await qualifiesZero(other, t, zero, sig)).toBe(false);
  }
});

it("rejects malformed keys, payees, integers and Settings at the encoding boundary", () => {
  expect(() => policyDatum("Offer", { ...t, attestorKey: "" })).toThrow();
  expect(() => policyDatum("Offer", { ...t, provider: { ...t.provider, paymentKey: "00" } })).toThrow();
  expect(() => policyDatum("Offer", { ...t, buyer: { ...t.buyer, stake: { kind: "script", hash: "AA".repeat(28) } } })).toThrow();
  expect(() => policyDatum("Offer", { ...t, epoch: 1n << 32n })).toThrow();
  expect(() => riskSettingsData(undefined as unknown as boolean, t.deploymentId, t.attestorKey)).toThrow();
  expect(() => receiptData(t.policyId, "ProviderPremium", -1n)).toThrow();
  expect(() => receiptData(t.policyId, "Payout", (1n << 63n) - 1n)).toThrow();
  expect(receiptLovelace("Payout", (1n << 63n) - 1n - pilotQuote.reserve)).toBe((1n << 63n) - 1n);
});

it("derives the Gate R cutoff and rounds both preprod clock boundaries conservatively", () => {
  const w = policyWindows(d, 5n);
  expect(w).toEqual({ opens: 1796997021000n, cutoff: t.quoteUntilMs, invalidHereafter: 141313989n,
    anchorSlot: 141313990n, claimFrom: 1796997381000n, claimUntil: 1797170181000n });
  const sub = policyWindows({ ...d, systemStartMs: d.systemStartMs + 321n }, 5n);
  expect(sub.cutoff).toBe(w.cutoff);
  expect(sub.claimFrom).toBe(w.claimFrom + 1000n);
  expect(() => policyWindows({ ...d, checkpointSlot: 1680n }, 5n)).toThrow();
  expect(() => policyWindows(d, 2n)).toThrow();
  expect(() => policyWindows({ ...d, systemStartMs: 2n ** 63n - 1n }, 5n)).toThrow();
});

// Exercise the normative table against independent reserve and state-token conservation.
it("leaves a representable whole second for expiry at the time bound", () => {
  const lastSecond = ((1n << 63n) - 1n) / 1000n * 1000n;
  const unusableStart = lastSecond - 360000n - 172800000n;
  expect(policyWindows({ ...d, systemStartMs: unusableStart - 1000n }, 5n).claimUntil).toBe(lastSecond - 1000n);
  expect(() => policyWindows({ ...d, systemStartMs: unusableStart }, 5n)).toThrow(/bounds/);
});

type Payment = { kind: PaymentKind; recipient: "provider" | "beneficiary" | "deploymentFeeAddress"; amount: string };
type Transition = { action: string; input: string; output: string | null; mint: number; signer: string;
  settings: string; window: string; certificate?: string; reserveIn: string; reserveOut: string;
  externalPrincipal: string; receipts: Payment[] };
const table = fixture("transitions");
const rows: Transition[] = table.transitions;
const values: Record<string, bigint> = { "0": 0n, ...Object.fromEntries(
  Object.entries(table.lovelace).map(([k, n]) => [k, BigInt(n as string)])) };

it("funds every row, charges the premium once, and requires the authorized path for each exit", () => {
  expect(table.stateTokenNameHex).toBe(stateTokenName);
  expect(values.C).toBe(pilotQuote.reserve);
  expect(values.P).toBe(pilotQuote.premium);
  expect(values.serviceFee).toBe(pilotQuote.serviceFee);
  expect(values.providerShare + values.serviceFee).toBe(values.P);
  expect(values.providerShare).toBe(3000000n);
  expect(values.serviceFee).toBe(2000000n);
  const graph = rows.map((r) => [r.action, r.input, r.output, r.signer, r.settings, r.window]);
  expect(graph).toEqual([
    ["Issue", "providerSeed", "Offer", "provider", "liveCurrent", "purchase"],
    ["Accept", "Offer", "Active", "buyer", "liveCurrent", "purchase"],
    ["Cancel", "Offer", null, "provider", "unused", "anyFinite"],
    ["Claim", "Active", null, "anySubmitter", "unused", "claim"],
    ["Expire", "Active", null, "anySubmitter", "unused", "expiry"],
  ]);
  for (const r of rows) {
    const tokenIn = r.input === "providerSeed" ? 0 : 1;
    const tokenOut = r.output === null ? 0 : 1;
    expect(tokenIn + r.mint).toBe(tokenOut);
    expect(values[r.reserveIn]).toBe(BigInt(tokenIn) * values.C);
    expect(values[r.reserveOut]).toBe(BigInt(tokenOut) * values.C);
    for (const p of r.receipts) expect(receiptLovelace(p.kind, 0n)).toBe(values[p.amount]);
    const payments = r.receipts.reduce((sum, p) => sum + values[p.amount], 0n);
    expect(values[r.reserveIn] + values[r.externalPrincipal]).toBe(values[r.reserveOut] + payments);
    expect(r.certificate).toBe(r.action === "Claim" ? "authorizedZero" : undefined);
  }
  expect(rows.filter((r) => r.externalPrincipal === "P").map((r) => r.action)).toEqual(["Accept"]);
  expect(rows.map((r) => r.receipts.map((p) => [p.kind, p.recipient, p.amount]))).toEqual([
    [], [["ProviderPremium", "provider", "providerShare"], ["ServiceFee", "deploymentFeeAddress", "serviceFee"]],
    [["ReserveReturn", "provider", "C"]], [["Payout", "beneficiary", "C"]], [["ReserveReturn", "provider", "C"]],
  ]);
});

it.each(["Accept", "Claim", "Expire"])("keeps two %s transactions' obligations distinct in one batch", (action) => {
  const payee = t.beneficiary;
  const [a, b] = [t.policyId, "ab".repeat(28)];
  // Both policy instances take the same branch. All their named recipients
  // share the same full address, including any fee recipient on Accept.
  const receipts = rows.find((r) => r.action === action)!.receipts;
  const obligations = [a, b].flatMap((policyId) =>
    receipts.map((p) => ({ policyId, kind: p.kind, amount: values[p.amount] })));
  type Output = { datum: string; amount: bigint; topUp: bigint; to: Payee };
  function satisfiesAll(outputs: Output[]) {
    return obligations.every((o) => {
      const matches = outputs.filter((p) => p.datum === serializeData(receiptData(o.policyId, o.kind, p.topUp)));
      return matches.length === 1 && matches[0].amount === o.amount + matches[0].topUp &&
        matches[0].to.paymentKey === payee.paymentKey && matches[0].to.stake?.hash === payee.stake?.hash &&
        matches[0].to.stake?.kind === payee.stake?.kind;
    });
  }
  const outputs = obligations.map((o) => ({ to: payee, topUp: 123n, amount: o.amount + 123n,
    datum: serializeData(receiptData(o.policyId, o.kind, 123n)) }));
  expect(satisfiesAll(outputs)).toBe(true);
  const onlyFirstPolicy = outputs.slice(0, receipts.length);
  expect(satisfiesAll(onlyFirstPolicy)).toBe(false);
  expect(satisfiesAll(onlyFirstPolicy.map((p) => ({ ...p, amount: 2n * p.amount })))).toBe(false);
  expect(satisfiesAll([...outputs, outputs[1]])).toBe(false);
  expect(satisfiesAll([{ ...outputs[0], amount: outputs[0].amount - 1n }, ...outputs.slice(1)])).toBe(false);
  expect(satisfiesAll([{ ...outputs[0], to: { ...payee, stake: null } }, ...outputs.slice(1)])).toBe(false);
});

it("authenticates the configured provider point and clock with fail-closed errors", async () => {
  // Responses are adapter test data. All four reads must use the same trusted connection.
  const replies: Record<string, any> = {
    genesis: { network_magic: 1, system_start: 1654041600 },
    "blocks/slot/86400": { slot: 86400, time: 1655769600, hash: "c971bfb21d2732457f9febf79d9b02b20b9a3bef12c561a78b818bcb8b35a574" },
    "blocks/latest": { slot: 140999982, time: 1796683182, hash: "c429eacf9b1f3b28dbddf242e8234881ecebf565da93f59c6162473dd3e53945" },
    "network/eras": [{ start: { slot: 86400, time: 1728000 }, end: { slot: 141400000, time: 143041600 }, parameters: { slot_length: 1 } }],
  };
  const run = (overrides: Record<string, unknown>) => verifyPreprodProvider(
    { get: async (path) => ({ ...replies, ...overrides })[path] }, 141000000n, 141000120n);
  await expect(run({})).resolves.toBeUndefined();
  await expect(run({ genesis: { network_magic: 2 } })).rejects.toThrow();
  await expect(run({ "blocks/slot/86400": { ...replies["blocks/slot/86400"], hash: "00".repeat(32) } })).rejects.toThrow();
  await expect(run({ "blocks/latest": { ...replies["blocks/latest"], time: 1796683183 } })).rejects.toThrow();
  await expect(run({ "network/eras": [] })).rejects.toThrow();
  const segment = replies["network/eras"][0];
  await expect(run({ "network/eras": [{ ...segment, end: { slot: 141000119, time: 142641719 } }] })).rejects.toThrow();
  await expect(run({ "network/eras": [{ ...replies["network/eras"][0], parameters: { slot_length: 2 } }] })).rejects.toThrow();
  await expect(verifyPreprodProvider({ get: async () => { throw new Error("private provider detail"); } },
    141000000n, 141000120n)).rejects.toThrow(/^Preprod chain identity or era history unavailable$/);
});


it("rechecks a temporarily unavailable preprod block at the same locator", async () => {
  const { preprodBlock } = await import("./preprod.js");
  const routes: string[] = [];
  const point = { height: 46, slot: 86400 };
  const provider = { get: async (route: string) => {
    routes.push(route);
    if (routes.length === 1) throw new Error("replica temporarily unavailable");
    return point;
  } };
  expect(await preprodBlock(provider, 46)).toEqual(point);
  expect(routes).toEqual(["blocks/46", "blocks/46"]);
});
