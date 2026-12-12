import { readFileSync } from "node:fs";
import { deserializeAddress, serializeData } from "@meshsdk/core";
import { expect, it } from "vitest";
import {
  checkManifestV2, checkSettlementV2, verifyReleaseV2, type ReleasePinsV2, type SettlementObservationV2,
} from "./release-v2.js";
import { parseCertificate, parseCertificateV2, parseRelease } from "./policy-files.js";
import { bundledBlueprint, derivePolicyV2, policyTemplateV2 } from "./contract.js";
import { verifyRelease, type Release } from "./settlement-network.js";
import { PolicyTransactions, addressOf } from "./transactions.js";
import { deploymentDataV2, deploymentIdV2, eventMessageV2, permitsIntervalV2, policyDatumV2, policyWindowsV2, profileRulesV2, qualifiesZeroV2,
  receiptDataV2, spendRedeemerV2, type DeploymentV2 } from "./protocol-v2.js";
import { preprodShelleyGenesis, qualifiesZero, type PolicyTermsV1, type DeploymentV1 } from "./protocol.js";

const fixture = (path: string) => JSON.parse(readFileSync(new URL("../../" + path, import.meta.url), "utf8"));
const v1 = fixture("protocol/v1/vectors.json");
const v2 = fixture("protocol/v2/vectors.json");
const applied = fixture("protocol/v2/applied-tests.json");
const rules = fixture("protocol/v2/profiles.json");
const archived = v2.rejectedV1Release;
const cert = (v: any) => parseCertificateV2({ event: v.event, signature: v.signature });
function terms(entry: any, e: any): PolicyTermsV1 {
  return { ...v1.terms, pool: e.pool, epoch: e.epoch, quoteUntilMs: BigInt(entry.windows.cutoff),
    attestorKey: entry.manifest.deployment.attestorKey, deploymentId: entry.manifest.deploymentId };
}
function pinsOf(entry: any): ReleasePinsV2 {
  const { deployment: d, deploymentId } = entry.manifest;
  return { profile: d.profile, deploymentId, templateHash: d.templateHash, attestorKey: d.attestorKey };
}
const toBigints = (obj: object) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, BigInt(v)]));

function observation(d: DeploymentV2): SettlementObservationV2 {
  const local = d.profile === 1;
  return {
    networkMagic: local ? 42 : 1, shelleyGenesis: d.settlementGenesis, securityParam: local ? 100 : 2160,
    byronGenesis: "d4b8de7a11d929a323373cbab6c1a9bdc931beffff11db111cf9d57356ee1937",
    slotLengthMs: 1000n, systemStartMs: local ? d.settlementOriginMs : 1654041600000n,
    segmentOriginMs: d.settlementOriginMs, checkpoint: { height: local ? 1n : 46n,
      slot: local ? 1n : 86400n, timeMs: d.settlementOriginMs + (local ? 1000n : 0n), hash: d.settlementCheckpointHash },
  };
}

for (const entry of v2.profiles) {
  const { manifest, cases } = entry;
  const pins = pinsOf(entry);
  it(`reproduces deployment, event, signature and receipt bytes for ${manifest.settlement.name}`, async () => {
    const d = await checkManifestV2(manifest, pins);
    expect(serializeData(deploymentDataV2(d))).toBe(entry.deploymentCbor);
    for (const item of cases) {
      const { event, signature } = cert(item);
      const bytes = eventMessageV2(event);
      expect(Buffer.from(bytes).toString("hex")).toBe(item.messageHex);
      const key = await crypto.subtle.importKey("raw", Buffer.from(d.attestorKey, "hex"), "Ed25519", false, ["verify"]);
      expect(await crypto.subtle.verify("Ed25519", key, Buffer.from(signature, "hex"), bytes)).toBe(true);
      const t = terms(entry, event);
      expect(() => policyDatumV2("Offer", { ...t, profile: 1 } as PolicyTermsV1)).toThrow();
      expect(() => policyDatumV2("Active", { ...t, claimMs: 1n } as PolicyTermsV1)).toThrow();
      expect(await qualifiesZeroV2(d, t, event, signature)).toBe(item.qualifiesZero);
      expect(await qualifiesZeroV2(d, { ...t, policyId: "aa".repeat(28), beneficiary: t.provider }, event, signature))
        .toBe(item.qualifiesZero);
      const eventBody = item.messageHex.slice("K0NGO/EVENT/2".length * 2);
      expect(serializeData(spendRedeemerV2({ kind: "Claim", event, signature }))).toBe("d87b9f" + eventBody + "5840" + signature + "ff");
      expect(serializeData(receiptDataV2(t.policyId, "Payout", 0n))).toBe("d8799f02581c" + t.policyId + "d87b8000ff");
    }
    const original = cases[0];
    expect(Object.keys(v2.mutationsOfZero).sort()).toEqual([...Object.keys(original.event), "signature"].sort());
    for (const [field, value] of Object.entries(v2.mutationsOfZero)) {
      const changed = { event: { ...original.event }, signature: original.signature };
      if (field === "signature") changed.signature = value;
      else changed.event[field] = value;
      let rejected = false;
      try {
        const { event, signature } = parseCertificateV2(changed);
        rejected = !await qualifiesZeroV2(d, terms(entry, cert(original).event), event, signature);
      } catch { rejected = true; }
      expect(rejected, field).toBe(true);
    }
  });

  it(`enforces full intervals, conservative rounding and the two slot clocks for ${manifest.settlement.name}`, async () => {
    const d = await checkManifestV2(manifest, pins);
    const w = policyWindowsV2(d, 5n);
    expect(w).toEqual(toBigints(entry.windows));
    const profile = rules.profiles.find((p: any) => p.profile === d.profile);
    expect(profileRulesV2(d.profile)).toEqual({ settlement: profile.settlement,
      firstSlot: BigInt(profile.firstSlot), claimMs: BigInt(profile.claimMs), successors: profile.successors });
    expect(w.claimUntil - w.claimFrom).toBe(BigInt(profile.claimMs));
    const fractional = policyWindowsV2({ ...d, systemStartMs: d.systemStartMs + 799n }, 5n);
    expect(fractional.cutoff).toBe(w.cutoff);
    expect(fractional.opens).toBe(w.opens + 1000n);
    expect(fractional.claimFrom).toBe(w.claimFrom + 1000n);
    expect(() => policyWindowsV2({ ...d, checkpointSlot: 1680n }, 5n)).toThrow();
    expect(() => policyWindowsV2(d, 2n)).toThrow();
    expect(() => policyWindowsV2({ ...d, systemStartMs: (1n << 63n) - 1n }, 5n)).toThrow();
    for (const action of ["Issue", "Accept"] as const) {
      expect(permitsIntervalV2(d, 5n, w.cutoff, action, w.opens, w.cutoff)).toBe(true);
      expect(permitsIntervalV2(d, 5n, w.cutoff + 1000n, action, w.opens, w.opens + 1000n)).toBe(false);
      expect(permitsIntervalV2(d, 5n, w.cutoff - 1000n, action, w.cutoff - 2000n, w.cutoff)).toBe(false);
    }
    const check = (a: "Claim" | "Expire" | "Cancel", lo: bigint, hi: bigint) =>
      permitsIntervalV2(d, 5n, w.cutoff, a, lo, hi);
    expect(check("Claim", w.claimFrom, w.claimUntil)).toBe(true);
    expect(check("Expire", w.claimUntil, w.claimUntil + 1000n)).toBe(true);
    for (const a of ["Claim", "Expire"] as const) expect(check(a, w.claimUntil - 1000n, w.claimUntil + 1000n)).toBe(false);
    expect(check("Claim", w.claimFrom, w.claimFrom)).toBe(false);
    expect(check("Expire", w.claimUntil, w.claimUntil + 1001n)).toBe(false);
    expect(check("Cancel", w.cutoff, w.cutoff + 1000n)).toBe(true);
  });

  it(`checks independently pinned Settings, authority, chain, and checkpoint for ${manifest.settlement.name}`, async () => {
    const d = await checkManifestV2(manifest, pins);
    const local = d.profile === 1;
    const observed = observation(d);
    checkSettlementV2(d, observed);
    for (const change of [{ networkMagic: 0 }, { shelleyGenesis: "00".repeat(32) }, { securityParam: 6 },
      { segmentOriginMs: d.settlementOriginMs + 1000n }, { slotLengthMs: 100n },
      { checkpoint: { ...observed.checkpoint, hash: "ab".repeat(32) } },
      { checkpoint: { ...observed.checkpoint, timeMs: observed.checkpoint.timeMs + 1000n } }]) {
      expect(() => checkSettlementV2(d, { ...observed, ...change })).toThrow();
    }
    if (local) {
      // Reject both an out-of-range slot and an in-range slot whose time cannot be represented.
      for (const slot of [1n << 64n, ((1n << 63n) - d.settlementOriginMs) / 1000n + 1n]) {
        expect(() => checkSettlementV2(d, { ...observed, checkpoint: { ...observed.checkpoint,
          slot, timeMs: d.settlementOriginMs + slot * 1000n } })).toThrow();
      }
    }
    for (const change of [{ profile: 3 }, { settlementGenesis: local ? preprodShelleyGenesis : "00".repeat(32) },
      { attestorKey: "af".repeat(32) }, { templateHash: "64".repeat(28) }, { settingsPolicy: "10".repeat(28) },
      { checkpointSlot: "0" }, { settlementOriginMs: String(d.settlementOriginMs + 1n) },
      { settlementCheckpointHash: "11".repeat(32) }, { successors: 0 }, { claimMs: "999999999" }]) {
      await expect(checkManifestV2({ ...manifest, deployment: { ...manifest.deployment, ...change } }, pins)).rejects.toThrow();
    }
    await expect(checkManifestV2({ ...manifest, settings: { ...manifest.settings, applyDelay: 1 } }, pins)).rejects.toThrow();
    const mislabeled = { ...d, templateHash: archived.templateHash };
    const oldHashDomain = await deploymentIdV2(mislabeled);
    await expect(checkManifestV2({ ...manifest, deploymentId: oldHashDomain,
      deployment: { ...manifest.deployment, templateHash: archived.templateHash } },
      { ...pins, deploymentId: oldHashDomain, templateHash: archived.templateHash })).rejects.toThrow();
    await expect(checkManifestV2({ ...manifest, settlement: { name: local ? "preprod" : "yaci" } }, pins)).rejects.toThrow();
    await expect(checkManifestV2({ ...manifest, profile: 1 }, pins)).rejects.toThrow();
    await expect(checkManifestV2(manifest, pinsOf(v2.profiles[local ? 1 : 0]))).rejects.toThrow();
    await expect(verifyReleaseV2(manifest, pins, observed, null)).rejects.toThrow(/blueprint/);
    if (bundledBlueprint) {
      const v1Only = { ...bundledBlueprint, validators: bundledBlueprint.validators.filter(v => v.title.startsWith("k0ngo.policy.")) };
      expect(() => policyTemplateV2(v1Only)).toThrow(/k0ngo_v2/);
    }
  });

  it.runIf(bundledBlueprint)(`admits the compiled template and derives both Aiken instances for ${manifest.settlement.name}`, async () => {
    const sample = applied.profiles.find((p: { profile: number }) => p.profile === pins.profile);
    const { attestorKey, deploymentId } = sample;
    const { templateHash } = applied;
    const released = { ...manifest, deploymentId, deployment: { ...manifest.deployment, templateHash, attestorKey } };
    const expected = { ...pins, templateHash, attestorKey, deploymentId };
    const d = await checkManifestV2(released, expected);
    expect(policyTemplateV2().hash).toBe(templateHash);
    expect(serializeData(deploymentDataV2(d))).toBe(sample.deploymentCbor);
    await expect(verifyReleaseV2(released, expected, observation(d))).resolves.toEqual(d);
    await expect(verifyReleaseV2(manifest, pins, observation(d))).rejects.toThrow(/template hash/);

    const seed = { txHash: applied.providerSeedTxHash, outputIndex: 0 };
    expect(sample.policyIds).toHaveLength(2);
    expect(sample.policyIds[0]).not.toBe(sample.policyIds[1]);
    for (const [outputIndex, policyId] of sample.policyIds.entries()) {
      const derived = derivePolicyV2(d, { ...seed, outputIndex }, templateHash);
      expect(derived.policyId).toBe(policyId);
      expect(derived.unit).toBe(policyId + "4b30");
      expect(deserializeAddress(derived.address)).toEqual({ pubKeyHash: "", scriptHash: policyId,
        stakeCredentialHash: "", stakeScriptCredentialHash: "" });
    }
    expect(() => derivePolicyV2(d, seed, pins.templateHash)).toThrow(/template hash/);
    expect(() => derivePolicyV2({ ...d, templateHash: pins.templateHash }, seed, pins.templateHash)).toThrow(/template hash/);
    expect(() => derivePolicyV2(d, { ...seed, outputIndex: 65536 }, templateHash)).toThrow(/seed/);

    const key = await crypto.subtle.importKey("raw", Buffer.from(attestorKey, "hex"), "Ed25519", false, ["verify"]);
    const signatureValid = (sig: string, message: Uint8Array<ArrayBuffer>) =>
      crypto.subtle.verify("Ed25519", key, Buffer.from(sig, "hex"), message);
    for (const c of cases) {
      const { event, signature } = cert({ ...c, event: { ...c.event, attestorKey, deploymentId },
        signature: sample.signatures[c.name] });
      const t = { ...terms(entry, event), attestorKey, deploymentId };
      const bytes = eventMessageV2(event);
      expect(await signatureValid(signature, bytes)).toBe(true);
      expect(await qualifiesZeroV2(d, t, event, signature)).toBe(c.qualifiesZero);
      if (c.qualifiesZero) {
        const other = { ...event, coveredReset: "ab".repeat(32) };
        expect(await signatureValid(sample.signatures.otherReset, eventMessageV2(other))).toBe(true);
        expect(await qualifiesZeroV2(d, t, other, sample.signatures.otherReset)).toBe(false);
        bytes.set(new TextEncoder().encode("K0NGO/EVENT/1"));
        expect(await signatureValid(sample.signatures.legacyPrefix, bytes)).toBe(true);
        expect(await qualifiesZeroV2(d, t, event, sample.signatures.legacyPrefix)).toBe(false);
      }
    }
  });
}

it("rejects authentic local signatures on both public domains, including signatures over public messages", async () => {
  const [local, pub] = v2.profiles;
  const d = await checkManifestV2(pub.manifest, pinsOf(pub));
  const a = cert(local.cases[0]), b = cert(pub.cases[0]);
  const t = terms(pub, b.event);
  expect(await qualifiesZeroV2(d, t, a.event, a.signature)).toBe(false);
  expect(await qualifiesZeroV2(d, t, b.event, v2.localSignatureOnPublicV2)).toBe(false);
  const legacy = parseCertificate({ event: v1.cases[0].event, signature: v1.cases[0].signature });
  const old: DeploymentV1 = { ...v1.deployment, systemStartMs: BigInt(v1.deployment.systemStartMs),
    checkpointSlot: BigInt(v1.deployment.checkpointSlot) };
  const legacyTerms = { ...v1.terms, epoch: 5n, quoteUntilMs: BigInt(v1.terms.quoteUntilMs) };
  const localKey = await crypto.subtle.importKey("raw", Buffer.from(a.event.attestorKey, "hex"), "Ed25519", false, ["verify"]);
  for (const [signed, message] of [[v2.localSignatureOnPublicV2, pub.cases[0].messageHex],
                                   [v2.localSignatureOnLegacyV1, v1.cases[0].messageHex]]) {
    expect(await crypto.subtle.verify("Ed25519", localKey, Buffer.from(signed, "hex"), Buffer.from(message, "hex"))).toBe(true);
  }
  expect(await qualifiesZero(old, legacyTerms, legacy.event, v2.localSignatureOnLegacyV1)).toBe(false);
  expect(await qualifiesZero(old, legacyTerms, a.event, a.signature)).toBe(false);
  expect(() => parseCertificateV2({ event: v1.cases[0].event, signature: v1.cases[0].signature })).toThrow();
  expect(() => parseCertificate({ event: local.cases[0].event, signature: a.signature })).toThrow();
});

it("verifies one snapshot of the event while WebCrypto is pending", async () => {
  const entry = v2.profiles[1], record = cert(entry.cases[0]);
  const d = await checkManifestV2(entry.manifest, pinsOf(entry));
  const pending = qualifiesZeroV2(d, terms(entry, record.event), record.event, record.signature);
  record.event.result = 1;
  expect(await pending).toBe(true);
});

it("rejects the archived preprod/Yaci release in the CLI and builder before any provider read", async () => {
  expect(() => parseRelease(archived)).toThrow(/preprod settlement/);
  const r: Release = { ...archived, deployment: { ...archived.deployment,
    systemStartMs: BigInt(archived.deployment.systemStartMs), checkpointSlot: BigInt(archived.deployment.checkpointSlot) } };
  await expect(verifyRelease(r)).rejects.toThrow(/preprod settlement/);
  const client = new PolicyTransactions({} as never, r);
  await expect(client.buildOffer(addressOf(archived.deployment.feeAddress), {} as never)).rejects.toThrow(/preprod settlement/);
  const canonical = parseRelease({ ...archived, settlement: { name: "preprod" } });
  if (bundledBlueprint) await verifyRelease(canonical);
  expect(() => parseRelease({ ...archived, settlement: { name: "preprod", blockOneHash: archived.settlement.blockOneHash } })).toThrow();
  await expect(checkManifestV2(archived, pinsOf(v2.profiles[0]))).rejects.toThrow();
});

it("attributes every adopted financial-table payment to one policy and one purpose", () => {
  const table = JSON.parse(readFileSync(new URL("../../protocol/v2/" + rules.financialTransitions, import.meta.url), "utf8"));
  expect(table.lovelace).toEqual({ C: "20000000", P: "5000000", providerShare: "3000000", serviceFee: "2000000" });
  const ids = ["a1".repeat(28), "b2".repeat(28)];
  for (const row of table.transitions) {
    // Put every obligation at the same full payee. Only the datum distinguishes the outputs.
    const obligations = ids.flatMap(id => row.receipts.map((p: any) => ({
      tag: serializeData(receiptDataV2(id, p.kind, 0n)), principal: BigInt(table.lovelace[p.amount]),
    })));
    const tags = new Set(obligations.map(o => o.tag));
    expect(tags.size).toBe(obligations.length);
    const value = (field: string) => BigInt(table.lovelace[field] ?? field);
    expect(obligations.reduce((sum, o) => sum + o.principal, 0n) + 2n * value(row.reserveOut))
      .toBe(2n * (value(row.reserveIn) + value(row.externalPrincipal)));
  }
});
