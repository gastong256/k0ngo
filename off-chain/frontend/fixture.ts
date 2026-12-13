// Deterministic ledger transport for the frontend tests. All keys are public
// test material and this module is outside the server and browser import graphs.
import { readFileSync } from "node:fs";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import blake from "blakejs";
import {
  DEFAULT_PROTOCOL_PARAMETERS, OfflineEvaluator, serializeData, toMeshUtxo, TxBuilder, type UTxO,
} from "@meshsdk/core";
import {
  deserializeTx, Ed25519PublicKeyHex, Ed25519SignatureHex, toCardanoAddress, toTxUnspentOutput,
  vkeyWitnessSetFor, VkeyWitness,
} from "@meshsdk/core-cst";
import {
  addressOf, deploymentIdV2, eventMessageV2, policyTemplateV2, policyWindowsV2,
  preprodShelleyGenesis, preprodShelleyMs, preprodShelleyPoint, receiptDataV2, riskSettingsData, settingsRefFor,
  type DeploymentV2, type EventV2, type ManifestV2, type ReleasePinsV2, type SettlementProvider,
} from "k0ngo-off-chain";
import type { FrontendOptions } from "./api.js";
import { json, ref } from "./ledger.js";

const sample = JSON.parse(readFileSync(new URL("../../protocol/v2/vectors.json", import.meta.url), "utf8")).profiles[1];
function key(byte: number) {
  const secret = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"),
    Buffer.alloc(32, byte)]), format: "der", type: "pkcs8" });
  const publicBytes = createPublicKey(secret).export({ format: "der", type: "spki" }).subarray(-32);
  return {
    publicKey: Ed25519PublicKeyHex(publicBytes.toString("hex")),
    paymentKey: blake.blake2bHex(publicBytes, undefined, 28),
    signature: (message: Uint8Array) => Ed25519SignatureHex(sign(null, message, secret).toString("hex")),
  };
}
const addr = (secret: ReturnType<typeof key>) => addressOf({ paymentKey: secret.paymentKey, stake: null });
export const samplePool: string = sample.cases[0].event.pool;
export const testEpoch = 5n;

export async function ledgerFixture(stateDir: string) {
  const [providerKey, buyerKey, scarceKey, beneficiaryKey, attestor] = [21, 22, 23, 24, 25].map(key) as
    [ReturnType<typeof key>, ReturnType<typeof key>, ReturnType<typeof key>, ReturnType<typeof key>, ReturnType<typeof key>];
  const parties = { provider: addr(providerKey), buyer: addr(buyerKey), scarce: addr(scarceKey), beneficiary: addr(beneficiaryKey) };
  const d: DeploymentV2 = { ...sample.manifest.deployment, systemStartMs: BigInt(sample.manifest.deployment.systemStartMs),
    checkpointSlot: BigInt(sample.manifest.deployment.checkpointSlot), settlementOriginMs: preprodShelleyMs,
    templateHash: policyTemplateV2().hash, attestorKey: attestor.publicKey };
  const pins: ReleasePinsV2 = { profile: 2, deploymentId: await deploymentIdV2(d), templateHash: d.templateHash, attestorKey: d.attestorKey };
  const manifest: ManifestV2 = { ...sample.manifest, deploymentId: pins.deploymentId, deployment: JSON.parse(json(d)) };
  const windows = policyWindowsV2(d, testEpoch);
  const builder = new TxBuilder({ network: "preprod" });
  let time = Number(windows.opens) + 8000;
  const initialTime = time;
  const tip = () => ({ hash: height.toString(16).padStart(64, "0"), height, slot: builder.slotAt(time), time: time / 1000,
    tx_count: blocks.get(height)?.tx_count ?? 0 });
  const blocks = new Map<number, { hash: string; height: number; slot: number; time: number; tx_count: number }>();
  let height = 1000;
  const checkpoint = { hash: preprodShelleyPoint, slot: 86400, height: 46, time: Number(preprodShelleyMs) / 1000, tx_count: 1 };
  const controls = { changeVerdictFor: "", verdictReads: 0, outage: false, settingsUnavailable: false, settingsMissing: false, wrongAcknowledgement: false, mismatchedOutputs: false, wrongBlock: false, sends: 0, evaluations: 0 };
  type Row = UTxO["input"] & { address: string };
  const chain = new Map<string, {
    tx: Record<string, unknown>; outputs: UTxO[]; inputs: Row[];
  }>();
  const utxos = new Map<string, UTxO>();
  const pending = new Map<string, string>();

  function add(utxo: UTxO) { utxos.set(ref(utxo.input), structuredClone(utxo)); }
  function cash(address: string, value: bigint, tag: number) {
    add(toMeshUtxo({ address, value: { lovelace: value }, txHash: tag.toString(16).padStart(64, "0"), outputIndex: 0 }));
  }
  for (const [side, address] of Object.entries(parties).entries()) {
    if (address[0] === "beneficiary") continue;
    cash(address[1], address[0] === "scarce" ? 1_500_000n : 150_000_000n, 300 + side);
    if (address[0] !== "scarce") cash(address[1], 8_000_000n, 350 + side);
  }

  function include(hash: string, inputs: Row[], outputs: UTxO[], fee: bigint, start: number, end: number, valid = true) {
    const point = { ...tip(), tx_count: 1 };
    blocks.set(height, point);
    chain.set(hash, { inputs, outputs, tx: { hash, block: point.hash, block_height: height,
      slot: point.slot, valid_contract: valid, fees: String(fee), invalid_before: String(start), invalid_hereafter: String(end) } });
    if (valid) {
      for (const input of inputs) utxos.delete(ref(input));
      outputs.forEach(add);
    }
    height++;
  }

  const settings = settingsRefFor(manifest.settings, 0);
  const settingsTx = "cc".repeat(32);
  const settingsOutput: UTxO = { input: { txHash: settingsTx, outputIndex: 0 }, output: { address: settings.address,
    amount: [{ unit: "lovelace", quantity: "4000000" }, { unit: settings.policyId + settings.tokenName, quantity: "1" }],
    plutusData: serializeData({ alternative: 0, fields: [riskSettingsData(false, pins.deploymentId, d.attestorKey),
      { alternative: 1, fields: [] }, { alternative: 1, fields: [] }] }) } };
  include(settingsTx, [], [settingsOutput], 200_000n, builder.slotAt(time) - 1, builder.slotAt(time) + 1);

  const missing = () => { throw JSON.stringify({ status: 404 }); };
  const provider = {
    get: async (path: string) => {
      if (controls.outage) throw new Error("Injected provider outage");
      if (path === "genesis") return { network_magic: 1, system_start: 1654041600, security_param: 2160 };
      if (path === "blocks/latest") return tip();
      if (path === "blocks/slot/86400" || path === "blocks/46") return checkpoint;
      if (path === "network/eras") return [{ start: { slot: 86400, time: 1728000 },
        end: { slot: 300000000, time: 301641600 }, parameters: { slot_length: 1 } }];
      if (path.startsWith("blocks/") && path.includes("/txs?")) {
        const id = path.split("/")[1];
        return [...chain.entries()].filter(([, value]) => value.tx.block === id).map(([hash]) => hash);
      }
      if (path.startsWith("blocks/")) {
        const id = path.slice(7);
        const point = id === tip().hash || id === String(height) ? tip() :
          blocks.get(Number(id.length === 64 ? BigInt("0x" + id) : id));
        if (!point) return missing();
        return controls.wrongBlock && point.height < height ? { ...point, hash: "cd".repeat(32) } : point;
      }
      if (path.startsWith("txs/")) {
        const [, hash, fragment] = path.split("/");
        const tx = chain.get(hash!);
        if (!tx) return missing();
        if (!fragment) {
          if (hash === controls.changeVerdictFor && controls.verdictReads++ > 0) return { ...tx.tx, valid_contract: true };
          return tx.tx;
        }
        return { inputs: tx.inputs.map(i => ({ address: i.address, tx_hash: i.txHash, output_index: i.outputIndex })),
          outputs: tx.outputs };
      }
      if (path.includes("/transactions?")) {
        const address = path.split("/")[1];
        return [...chain].filter(([, v]) => v.inputs.some(i => i.address === address) || v.outputs.some(u => u.output.address === address))
          .map(([tx_hash]) => ({ tx_hash }));
      }
      throw new Error("Unexpected ledger route " + path);
    },
    fetchAddressUTxOs: async (address: string, unit?: string) => {
      if (address === settings.address && controls.settingsUnavailable) throw new Error("Settings index unavailable");
      if (address === settings.address && controls.settingsMissing) return [];
      return structuredClone([...utxos.values()].filter(u => u.output.address === address &&
        (!unit || u.output.amount.some(a => a.unit === unit))));
    },
    fetchUTxOs: async (id: string, index?: number) => {
      const result = structuredClone(chain.get(id)?.outputs ?? [...utxos.values()].filter(u => u.input.txHash === id));
      if (controls.mismatchedOutputs && id !== settingsTx && result[0]) {
        result[0].output.amount[0]!.quantity = "6000000";
      }
      return index === undefined ? result : result.filter(u => u.input.outputIndex === index);
    },
    fetchProtocolParameters: async () => DEFAULT_PROTOCOL_PARAMETERS,
    fetchCostModels: async () => evaluator.costModels,
    submitTx: async (encoded: string) => {
      controls.sends++;
      const tx = deserializeTx(encoded);
      assertSigned(tx.witnessSet().vkeys()?.values().length);
      const id = tx.body().hash();
      await evaluator.evaluateTx(encoded);
      controls.evaluations++;
      pending.set(id, encoded);
      return controls.wrongAcknowledgement ? "77".repeat(32) : id;
    },
  } as unknown as SettlementProvider;
  const evaluator = new OfflineEvaluator(provider, "preprod");

  function assertSigned(value: number | undefined) {
    if (!value) throw new Error("Builder submitted an unsigned transaction");
  }
  async function mine(txid: string, valid = true) {
    const signed = pending.get(txid);
    if (!signed) throw new Error("No pending transaction");
    const body = deserializeTx(signed).body();
    const restored = await builder.fromCbor(signed, { blind: true });
    const inputs = body.inputs().values().map(i => {
      const row = { txHash: i.transactionId(), outputIndex: Number(i.index()) };
      const current = utxos.get(ref(row));
      if (!current) throw new Error("Attempt spent a stale test input");
      return { ...row, address: current.output.address };
    });
    include(txid, inputs, restored.outputs.map(toMeshUtxo), restored.fee, restored.validity!.invalidBefore!,
      restored.validity!.invalidHereafter!, valid);
    pending.delete(txid);
  }

  const options: FrontendOptions = {
    provider, release: { manifest, pins }, sources: { name: "preprod", readConfig: async () => ({
      ShelleyGenesisHash: preprodShelleyGenesis,
      ByronGenesisHash: "d4b8de7a11d929a323373cbab6c1a9bdc931beffff11db111cf9d57356ee1937",
    }) }, registration: async () => ({ pointSlot: BigInt(time - Number(d.systemStartMs)) / 100n, pointHash: "ab".repeat(32) }),
    stateDir, now: () => time, catalog: async () => [],
  };

  function signer(role: "provider" | "buyer" | "scarce") {
    const secret = { provider: providerKey, buyer: buyerKey, scarce: scarceKey }[role];
    return (tx: string) => vkeyWitnessSetFor(tx, [new VkeyWitness(secret.publicKey, secret.signature(Buffer.from(deserializeTx(tx).body().hash(), "hex")))]);
  }

  async function wallet(role: "provider" | "buyer" | "scarce", magic: number | null = 1) {
    const address = parties[role];
    return { address: String(toCardanoAddress(address).toBytes()), magic,
      utxos: (await provider.fetchAddressUTxOs(address)).map(u => toTxUnspentOutput(u).toCbor().toString()) };
  }

  function certificate(result: 0 | 1, epoch = testEpoch) {
    const event: EventV2 = { ...sample.cases[0].event, epoch, firstSlot: epoch * 600n, endExclusive: (epoch + 1n) * 600n,
      deploymentId: pins.deploymentId, attestorKey: pins.attestorKey, result };
    return json({ event, signature: attestor.signature(eventMessageV2(event)) });
  }

  function addIndexedPayout(txid: string, policyId: string) {
    const tx = chain.get(txid)!;
    tx.outputs.push(toMeshUtxo({ txHash: txid, outputIndex: tx.outputs.length,
      address: parties.beneficiary, value: { lovelace: 20_000_000n },
      datum: { type: "inline", data: { type: "CBOR", content: serializeData(receiptDataV2(policyId, "Payout", 0n)) } } }));
  }

  return { windows, initialTime, parties, controls, options, signer, wallet, certificate, mine, addIndexedPayout,
    setTime: (value: bigint) => { time = Number(value); height++; },
    get time() { return time; },
  };
}
