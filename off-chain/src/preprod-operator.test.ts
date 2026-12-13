import { DEFAULT_PROTOCOL_PARAMETERS, MeshWallet, output, TxBuilder, toMeshUtxo, validity } from "@meshsdk/core";
import { deserializeTx } from "@meshsdk/core-cst";
import { expect, it } from "vitest";
import { checkInputRefs, envelope, settingsWindow, hasSubmissionMargin } from "./preprod-operator.js";
import { checkConfirmedOutputs } from "./transactions.js";
import type { SettlementProvider } from "./settlement-network.js";

it("round-trips an ephemeral signed preprod body and corroborates its canonical outputs", async () => {
  // New disposable mnemonic and fictional UTxO. No service or submitter.
  const words = (MeshWallet.brew(false) as string[]).slice();
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
  await wallet.init();
  const payer = await wallet.getChangeAddress();
  const txBuilder = new TxBuilder({ network: "preprod", params: DEFAULT_PROTOCOL_PARAMETERS });
  const source = { txHash: "ff".repeat(32), outputIndex: 0, address: payer, value: { lovelace: 6_000_000n } };
  const slot = txBuilder.slotAt(Date.now());
  const built = await txBuilder.build([
    output({ address: payer, value: { lovelace: 2_000_000n }, datum: { type: "inline", data: 23n } }),
    validity({ invalidBefore: slot - 10, invalidHereafter: slot + 120 }),
  ], { payer: { changeAddress: payer, utxos: [source] } });
  await built.sign({ signers: wallet });
  const packet = envelope(built, built, built.signedTx!, payer);
  const restored = await new TxBuilder({ network: "preprod" }).fromCbor(packet.signed, { blind: true });
  expect(restored.txHash).toBe(packet.txid);
  expect(restored.partialTx).toBe(packet.signed);
  expect(restored.signedKeyHashes).toHaveLength(1);
  checkInputRefs(packet.signed, packet);
  expect(() => checkInputRefs(packet.signed, { ...packet, collateral: packet.inputs })).toThrow("SIGNED_INPUTS_DIFFER");
  expect(() => checkInputRefs(packet.signed, { ...packet, inputs: [{ ...packet.inputs[0], outputIndex: 42 }] }))
    .toThrow("SIGNED_INPUTS_DIFFER");

  const point = { hash: "ab".repeat(32), height: 10, slot, tx_count: 1 };
  const receipt = { hash: packet.txid, block: point.hash, block_height: point.height, slot,
    valid_contract: true, fees: String(packet.feeLovelace),
    invalid_before: String(packet.invalidBefore), invalid_hereafter: String(packet.invalidHereafter) };
  const outputs = built.outputs.map(toMeshUtxo);
  const ledger = {
    get: async (route: string) => route === "blocks/10" ? point : route.startsWith(`blocks/${point.hash}/txs?`) ? [packet.txid] : null,
    fetchUTxOs: async () => outputs,
  } as unknown as SettlementProvider;
  const confirmed = await checkConfirmedOutputs(ledger, restored, receipt);
  expect(confirmed.info.hash).toBe(packet.txid);
  expect(confirmed.outputs).toHaveLength(restored.outputs.length);
  await expect(checkConfirmedOutputs(ledger, restored, { ...receipt, valid_contract: false })).rejects.toThrow("ledger verdict");
  const hypothetical = structuredClone(outputs.at(-1)!);
  hypothetical.input.outputIndex = outputs.length;
  outputs.push(hypothetical);
  await expect(checkConfirmedOutputs(ledger, restored, receipt)).rejects.toThrow("collateral return");
  const withReturn = deserializeTx(built.tx);
  const body = withReturn.body();
  body.setCollateralReturn(body.outputs().at(-1)!);
  withReturn.setBody(body);
  const withReturnId = body.hash();
  const expected = await txBuilder.fromCbor(withReturn.toCbor(), { blind: true });
  const withReturnRows = outputs.map(u => ({ ...u, input: { ...u.input, txHash: withReturnId } }));
  const index = { ...ledger, get: async (route: string) => route === "blocks/10" ? point : [withReturnId],
    fetchUTxOs: async () => withReturnRows } as unknown as SettlementProvider;
  const included = { ...receipt, hash: withReturnId };
  expect((await checkConfirmedOutputs(index, expected, included)).outputs).toHaveLength(built.outputs.length);
  hypothetical.output.amount[0].quantity = "1234567";
  await expect(checkConfirmedOutputs(index, expected, included)).rejects.toThrow("collateral return");
  outputs.pop();
  outputs[0].output.amount[0].quantity = "1999999";
  await expect(checkConfirmedOutputs(ledger, restored, receipt)).rejects.toThrow("differs from the balanced body");
});

it("preserves Settings inclusion time after a quiet block interval and stops before expiry", () => {
  const { first, end } = settingsWindow(1000, 1106);
  expect(first).toBe(1000);
  expect(end).toBe(1706);
  expect(hasSubmissionMargin("settings", first, end, 1000, 1106)).toBe(true);
  expect(hasSubmissionMargin("settings", first, 1120, 1000, 1106)).toBe(false);
  expect(hasSubmissionMargin("settings", first, end, 1000, end - 90)).toBe(false);
  expect(hasSubmissionMargin("accept", first, 1200, 1000, 1170)).toBe(false);
  expect(hasSubmissionMargin("accept", first, 1200, 999, 1100)).toBe(false);
  expect(() => settingsWindow(1000, 1301)).toThrow("PREPROD_TIP_UNAVAILABLE");
});
