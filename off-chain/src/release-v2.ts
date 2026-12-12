// Offline release admission. The operator installs the pins independently of the manifest.
import { policyTemplateV2, type Blueprint } from "./contract.js";
import { uint } from "./wire.js";
import { assertSettingsPolicy, type SettlementDomain } from "./settlement-network.js";
import type { SettingsDeployment } from "./settings.js";
import { deploymentDataV2, deploymentIdV2, exactFields, profileRulesV2, type DeploymentV2, type ProfileV2 } from "./protocol-v2.js";

type DecimalField = "settlementOriginMs" | "systemStartMs" | "checkpointSlot";
export type ManifestV2 = {
  deployment: Omit<DeploymentV2, DecimalField> & Record<DecimalField, string>;
  deploymentId: string;
  settlement: SettlementDomain;
  settings: SettingsDeployment;
};
export type ReleasePinsV2 = {
  profile: ProfileV2;
  deploymentId: string;
  templateHash: string;
  attestorKey: string;
};

// This released v1 program has a different parameter ABI and a 48-hour window.
const issuedV1Template = "d2b371ace06fc46aa4aae294b484f6b50ff80baf490be96d0fe708ed";

function decimal(text: string) {
  if (typeof text !== "string" || !/^(0|[1-9][0-9]{0,18})$/.test(text)) throw new Error("Invalid decimal quantity");
  return BigInt(text);
}

/** Check declared identity, parameter digest and actual library Settings hash before using any release data. */
export async function checkManifestV2(file: ManifestV2, pins: ReleasePinsV2) {
  file = structuredClone(file);
  pins = { ...pins };
  exactFields(pins, ["profile", "deploymentId", "templateHash", "attestorKey"]);
  exactFields(file, ["deployment", "deploymentId", "settlement", "settings"]);
  exactFields(file.settings, ["seedUtxo", "authKeyHash", "applyDelay"]);
  exactFields(file.settings.seedUtxo, ["txHash", "outputIndex"]);
  const d = file.deployment;
  const domain = file.settlement;
  exactFields(domain, d.profile === 1 ? ["name", "blockOneHash"] : ["name"]);
  if (domain.name !== profileRulesV2(d.profile).settlement ||
      (domain.name === "yaci" && d.settlementCheckpointHash !== domain.blockOneHash)) {
    throw new Error("Settlement selection contradicts the deployment");
  }
  const deployment: DeploymentV2 = { ...d, settlementOriginMs: decimal(d.settlementOriginMs),
    systemStartMs: decimal(d.systemStartMs), checkpointSlot: decimal(d.checkpointSlot) };
  if (d.templateHash === issuedV1Template || d.profile !== pins.profile || d.templateHash !== pins.templateHash || d.attestorKey !== pins.attestorKey ||
      file.deploymentId !== pins.deploymentId || await deploymentIdV2(deployment) !== pins.deploymentId) {
    throw new Error("Manifest differs from the independently installed release pins");
  }
  assertSettingsPolicy(file.settings, deployment.settingsPolicy);
  return deployment;
}

/** Observations from the trusted node/index serving the transaction, including its canonical checkpoint. */
export type SettlementObservationV2 = {
  networkMagic: number;
  shelleyGenesis: string;
  byronGenesis?: string;
  systemStartMs: bigint;
  segmentOriginMs: bigint;
  slotLengthMs: bigint;
  securityParam: number;
  checkpoint: { height: bigint; slot: bigint; hash: string; timeMs: bigint };
};

export function checkSettlementV2(d: DeploymentV2, observed: SettlementObservationV2) {
  deploymentDataV2(d);
  const local = d.profile === 1;
  const { firstSlot } = profileRulesV2(d.profile);
  const point = observed.checkpoint;
  if (observed.networkMagic !== (local ? 42 : 1) || observed.shelleyGenesis !== d.settlementGenesis ||
      observed.systemStartMs !== (local ? d.settlementOriginMs : 1654041600000n) ||
      observed.segmentOriginMs !== d.settlementOriginMs || observed.slotLengthMs !== 1000n ||
      observed.securityParam !== (local ? 100 : 2160) ||
      point.hash !== d.settlementCheckpointHash || point.height !== (local ? 1n : 46n) ||
      uint(point.slot) < firstSlot || (!local && point.slot !== firstSlot) ||
      uint(point.timeMs) !== d.settlementOriginMs + (point.slot - firstSlot) * 1000n ||
      (!local && observed.byronGenesis !== "d4b8de7a11d929a323373cbab6c1a9bdc931beffff11db111cf9d57356ee1937")) {
    throw new Error("Observed settlement identity or clock disagrees with the deployment");
  }
}

/** Check the released CIP-57 template and the observed chain as well as the offline pins. */
export async function verifyReleaseV2(file: ManifestV2, pins: ReleasePinsV2, observed: SettlementObservationV2,
    blueprint?: Blueprint | null) {
  const point = structuredClone(observed);
  const template = policyTemplateV2(blueprint);
  const deployment = await checkManifestV2(file, pins);
  checkSettlementV2(deployment, point);
  if (template.hash !== deployment.templateHash) throw new Error("Unexpected v2 template hash");
  return deployment;
}
