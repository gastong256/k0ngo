import { readFileSync } from "node:fs";
import { deserializeAddress } from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import { bundledBlueprint, derivePolicy, policyTemplate, policyTemplateV2, type Blueprint } from "./contract.js";
import type { DeploymentV1 } from "./protocol.js";

const vector = JSON.parse(readFileSync(new URL("../../protocol/v1/vectors.json", import.meta.url), "utf8"));
const deployment: DeploymentV1 = { ...vector.deployment,
  systemStartMs: BigInt(vector.deployment.systemStartMs), checkpointSlot: BigInt(vector.deployment.checkpointSlot) };
const seed = { txHash: "11".repeat(32), outputIndex: 0 };

it("gives build guidance when the blueprint is absent", () => {
  expect(() => policyTemplate(null)).toThrow(/Build the on-chain blueprint/);
  expect(() => policyTemplateV2(null)).toThrow(/Build the on-chain blueprint/);
});

describe.runIf(bundledBlueprint)("K0NGO CIP-57 bindings", () => {
  it("derives a common minting ID and enterprise spending address from the applied bytes", () => {
    const { hash } = policyTemplate();
    const a = derivePolicy(deployment, seed, hash);
    const b = derivePolicy(deployment, { ...seed, outputIndex: 1 }, hash);
    expect(a.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(a.script.version).toBe("V3");
    expect(a.unit).toBe(a.policyId + "4b30");
    expect(a.address).toMatch(/^addr_test1/);
    expect(deserializeAddress(a.address)).toMatchObject({ scriptHash: a.policyId, stakeCredentialHash: "" });
    expect(b.policyId).not.toBe(a.policyId);
    expect(b.address).not.toBe(a.address);
    const changed = derivePolicy({ ...deployment, settingsPolicy: "ad".repeat(28) }, seed, hash);
    expect(changed.policyId).not.toBe(a.policyId);
    console.log("Mesh applied IDs, synthetic seeds 0 and 1:", a.policyId, b.policyId);
  });

  it("rejects an unrecognized template and malformed seed", () => {
    const { hash } = policyTemplate();
    expect(() => derivePolicy(deployment, seed, "00".repeat(28))).toThrow(/template hash/);
    for (const outputIndex of [-1, 65536, 0.1, NaN]) {
      expect(() => derivePolicy(deployment, { ...seed, outputIndex }, hash)).toThrow(/seed/);
    }
    expect(() => derivePolicy(deployment, { ...seed, txHash: "gg".repeat(32) }, hash)).toThrow(/seed/);
    expect(derivePolicy(deployment, { ...seed, outputIndex: 65535 }, hash).unit).toHaveLength(60);
  });

  for (const [module, read] of [["k0ngo", policyTemplate], ["k0ngo_v2", policyTemplateV2]] as const) {
    it(`rejects ambiguous titles, ABI drift and mismatched code or hash for ${module}`, () => {
      type Handler = Blueprint["validators"][number];
      const changes: ((mint: Handler, spend: Handler, bp: Blueprint) => void)[] = [
        (m, _s, bp) => { bp.validators.push(m); },
        m => { m.title = "other.policy.mint"; },
        (_m, s) => { s.parameters!.reverse(); },
        m => { m.parameters![0].schema.$ref = "#/definitions/Data"; },
        (_m, s) => { s.redeemer.schema.$ref = "#/definitions/Data"; },
        (_m, s) => { s.datum!.schema.$ref = "#/definitions/Data"; },
        (_m, s) => { s.compiledCode = "40"; },
        m => { m.hash = "aa".repeat(28); },
        (_m, _s, bp) => { bp.preamble.plutusVersion = "v2"; },
      ];
      for (const change of changes) {
        const bp = structuredClone(bundledBlueprint!);
        const mint = bp.validators.find(v => v.title === `${module}.policy.mint`)!;
        const spend = bp.validators.find(v => v.title === `${module}.policy.spend`)!;
        change(mint, spend, bp);
        expect(() => read(bp)).toThrow();
      }
    });
  }
});
