// Browser-safe CIP-57 binding for the shared mint/spend program.
import {
  applyCborEncoding, applyParamsToScript, mOutputReference, resolvePlutusScriptAddress,
  resolveScriptHash, type Data,
} from "@meshsdk/core";
import { bundledBlueprint } from "./blueprint.generated.js";
import { deploymentData, stateTokenName, type DeploymentV1 } from "./protocol.js";
import { deploymentDataV2, type DeploymentV2 } from "./protocol-v2.js";

type Argument = { title?: string; schema: { $ref?: string; [key: string]: unknown } };
type Handler = {
  title: string; compiledCode: string; hash: string;
  parameters?: Argument[]; redeemer: Argument; datum?: Argument;
  [key: string]: unknown;
};
export type Blueprint = {
  preamble: { plutusVersion: string; [key: string]: unknown };
  validators: Handler[];
  [key: string]: unknown;
};
export type SeedUtxo = { txHash: string; outputIndex: number };

export { bundledBlueprint };
export const hasBundledBlueprint = () => bundledBlueprint !== null;

function handler(blueprint: Blueprint, purpose: "mint" | "spend", version: 1 | 2): Handler {
  const title = `${version === 1 ? "k0ngo" : "k0ngo_v2"}.policy.${purpose}`;
  const module = version === 1 ? "types" : "v2";
  const entries = blueprint.validators.filter((entry) => entry.title === title);
  if (entries.length !== 1) throw new Error(`Expected one ${title} handler`);
  const entry = entries[0]!;
  const parameters = entry.parameters ?? [];
  const action = purpose === "mint" ? "MintAction" : "SpendAction";
  if (parameters.length !== 2 ||
      parameters[0].title !== "deployment" || parameters[0].schema.$ref !== `#/definitions/k0ngo~1${module}~1Deployment` ||
      parameters[1].title !== "seed" || parameters[1].schema.$ref !== "#/definitions/cardano~1transaction~1OutputReference" ||
      entry.redeemer.schema.$ref !== `#/definitions/k0ngo~1${purpose === "mint" ? "types" : module}~1${action}` ||
      (purpose === "spend" && entry.datum?.schema.$ref !== "#/definitions/k0ngo~1types~1PolicyDatum")) {
    throw new Error(`Unexpected v${version} ABI for ${title}`);
  }
  return entry;
}

function readTemplate(blueprint: Blueprint | null, version: 1 | 2) {
  if (!blueprint) throw new Error("Build the on-chain blueprint and rebuild the off-chain package");
  if (blueprint.preamble.plutusVersion !== "v3") throw new Error("Expected Plutus V3");
  const mint = handler(blueprint, "mint", version);
  const spend = handler(blueprint, "spend", version);
  // Aiken emits single-CBOR. Mesh hashes a double-CBOR script.
  const hash = resolveScriptHash(applyCborEncoding(mint.compiledCode), "V3");
  if (spend.compiledCode !== mint.compiledCode || hash !== mint.hash || hash !== spend.hash) {
    throw new Error("Policy handlers must share the same V3 template and hash");
  }
  return { code: mint.compiledCode, hash };
}

export function policyTemplate(blueprint: Blueprint | null = bundledBlueprint) {
  return readTemplate(blueprint, 1);
}

export function policyTemplateV2(blueprint: Blueprint | null = bundledBlueprint) {
  return readTemplate(blueprint, 2);
}

function applyPolicy(template: { code: string; hash: string }, templateHash: string,
    deployment: Data, seed: SeedUtxo) {
  if (template.hash !== templateHash) throw new Error("Unrecognized policy template hash");
  if (seed.txHash.length !== 64 || /[^0-9a-f]/.test(seed.txHash) ||
      !Number.isInteger(seed.outputIndex) || seed.outputIndex < 0 || seed.outputIndex > 65535) {
    throw new Error("Invalid provider seed");
  }
  const code = applyParamsToScript(template.code,
    [deployment, mOutputReference(seed.txHash, seed.outputIndex)], "Mesh");
  const script = { code, version: "V3" } as const;
  const policyId = resolveScriptHash(code, script.version);
  return { script, policyId, address: resolvePlutusScriptAddress(script, 0), unit: policyId + stateTokenName };
}

/** The caller obtains the template pin independently from the selected release. */
export function derivePolicy(deployment: DeploymentV1, seed: SeedUtxo, templateHash: string) {
  return applyPolicy(policyTemplate(), templateHash, deploymentData(deployment), seed);
}

export function derivePolicyV2(deployment: DeploymentV2, seed: SeedUtxo, templateHash: string) {
  if (deployment.templateHash !== templateHash) throw new Error("Deployment differs from the template hash pin");
  return applyPolicy(policyTemplateV2(), templateHash, deploymentDataV2(deployment), seed);
}
