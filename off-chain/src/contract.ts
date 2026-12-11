// Browser-safe CIP-57 binding for the shared mint/spend program.
import {
  applyCborEncoding, applyParamsToScript, mOutputReference, resolvePlutusScriptAddress,
  resolveScriptHash,
} from "@meshsdk/core";
import { bundledBlueprint } from "./blueprint.generated.js";
import { deploymentData, stateTokenName, type DeploymentV1 } from "./protocol.js";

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

function handler(blueprint: Blueprint, purpose: "mint" | "spend"): Handler {
  const title = `k0ngo.policy.${purpose}`;
  const entries = blueprint.validators.filter((entry) => entry.title === title);
  if (entries.length !== 1) throw new Error(`Expected one ${title} handler`);
  const entry = entries[0]!;
  const parameters = entry.parameters ?? [];
  const action = purpose === "mint" ? "MintAction" : "SpendAction";
  if (parameters.length !== 2 ||
      parameters[0].title !== "deployment" || parameters[0].schema.$ref !== "#/definitions/k0ngo~1types~1Deployment" ||
      parameters[1].title !== "seed" || parameters[1].schema.$ref !== "#/definitions/cardano~1transaction~1OutputReference" ||
      entry.redeemer.schema.$ref !== `#/definitions/k0ngo~1types~1${action}` ||
      (purpose === "spend" && entry.datum?.schema.$ref !== "#/definitions/k0ngo~1types~1PolicyDatum")) {
    throw new Error(`Unexpected v1 ABI for ${title}`);
  }
  return entry;
}

export function policyTemplate(blueprint: Blueprint | null = bundledBlueprint) {
  if (!blueprint) throw new Error("Build the on-chain blueprint and rebuild the off-chain package");
  if (blueprint.preamble.plutusVersion !== "v3") throw new Error("Expected Plutus V3");
  const mint = handler(blueprint, "mint");
  const spend = handler(blueprint, "spend");
  // Aiken emits single-CBOR. Mesh hashes a double-CBOR script.
  const hash = resolveScriptHash(applyCborEncoding(mint.compiledCode), "V3");
  if (spend.compiledCode !== mint.compiledCode || hash !== mint.hash || hash !== spend.hash) {
    throw new Error("Policy handlers must share the same V3 template and hash");
  }
  return { code: mint.compiledCode, hash };
}

/** The caller obtains the template pin and deployment from the selected release. */
export function derivePolicy(deployment: DeploymentV1, seed: SeedUtxo, templateHash: string) {
  const template = policyTemplate();
  if (template.hash !== templateHash) throw new Error("Unrecognized policy template hash");
  if (seed.txHash.length !== 64 || /[^0-9a-f]/.test(seed.txHash) ||
      !Number.isInteger(seed.outputIndex) || seed.outputIndex < 0 || seed.outputIndex > 65535) {
    throw new Error("Invalid provider seed");
  }
  const code = applyParamsToScript(template.code,
    [deploymentData(deployment), mOutputReference(seed.txHash, seed.outputIndex)], "Mesh");
  const script = { code, version: "V3" } as const;
  const policyId = resolveScriptHash(code, script.version);
  return { script, policyId, address: resolvePlutusScriptAddress(script, 0), unit: policyId + stateTokenName };
}
