import { readFileSync } from "node:fs";
import { minCoin, output, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { expect, it } from "vitest";
import { parseCertificate } from "./policy-files.js";
import { addressOf, payeeOf, taggedPayment } from "./transactions.js";
import { readLovelaceBalance, readSettlement, type SettlementProvider } from "./settlement-network.js";
import { pilotQuote, receiptData } from "./protocol.js";

const key = "12".repeat(28);
it("reports an unavailable balance when the index fails or repeats an output", async () => {
  const address = addressOf({ paymentKey: key, stake: null });
  const row = { address, tx_hash: "ab".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "9000000000000001" }] };
  const pages = (...values: unknown[]) => ({ get: async () => values.shift() } as Pick<SettlementProvider, "get">);
  expect(await readLovelaceBalance(pages([]), address)).toBe(0n);
  expect(await readLovelaceBalance(pages([row], [{ ...row, output_index: 1 }], []), address)).toBe(18000000000000002n);
  expect(await readLovelaceBalance(pages([row], [row]), address)).toBeNull();
  expect(await readLovelaceBalance(pages([{ ...row, address: "wrong" }]), address)).toBeNull();
  expect(await readLovelaceBalance({ get: async () => { throw new Error("unavailable"); } }, address)).toBeNull();
});
it("preserves the entire testnet payee and excludes a mainnet address sharing the credentials", () => {
  for (const stake of [null, { kind: "key" as const, hash: key }, { kind: "script" as const, hash: key }]) {
    const p = { paymentKey: key, stake };
    expect(payeeOf(addressOf(p))).toEqual(p);
  }
  expect(() => payeeOf(serializeAddressObj(pubKeyAddress(key, key), 1))).toThrow();
});
it("adds a large storage minimum to the precise tagged principal, checking the final encoding", () => {
  const rate = 124000;
  const part = taggedPayment(key, "ProviderPremium", { paymentKey: key, stake: null }, rate);
  const amount = BigInt(part.output.amount.coin!);
  expect(amount).toBeGreaterThan(3_000_000n);
  expect(amount).toBeGreaterThanOrEqual(minCoin(part, { coinsPerUtxoSize: rate }));
  const expectedTag = receiptData(key, "ProviderPremium", amount - (pilotQuote.premium - pilotQuote.serviceFee));
  expect(part.output.plutus_data).toEqual(output({ address: part.output.address, value: { lovelace: amount },
    datum: { type: "inline", data: expectedTag } }).output.plutus_data);
});
it("reads the v1 certificate without rounding slots or accepting ambiguous result fields", () => {
  const vectors = JSON.parse(readFileSync(new URL("../../protocol/v1/vectors.json", import.meta.url), "utf8"));
  const { event, signature } = vectors.cases[0];
  const file = { event, signature };
  expect(parseCertificate(file).event.epoch).toBe(5n);
  for (const bad of [{ epoch: 5 }, { epoch: "05" }, { firstSlot: "2999" }, { eligible: false }]) {
    expect(() => parseCertificate({ ...file, event: { ...file.event, ...bad } })).toThrow();
  }
});
it("pins each Yaci reset and derives slots from the matching Shelley genesis and tip", async () => {
  const time = 1797000000, hash = "ab".repeat(32);
  const provider = { get: async (path: string) => path === "blocks/1"
    ? { hash, height: 1, slot: 1, time: time + 1 } : { hash: "cd".repeat(32), slot: 10, time: time + 10 },
    getGenesisByEra: async () => ({ networkMagic: 42, slotLength: 1, epochLength: 600,
      systemStart: new Date(time * 1000).toISOString() }) } as unknown as SettlementProvider;
  const yaci = { name: "yaci" as const, blockOneHash: hash };
  expect((await readSettlement(provider, yaci)).ms).toBe(BigInt(time + 10) * 1000n);
  await expect(readSettlement(provider, { ...yaci, blockOneHash: "fe".repeat(32) })).rejects.toThrow(/checkpoint/);
  await expect(readSettlement(provider, { name: "preprod" })).rejects.toThrow(/preprod/);
  await expect(readSettlement(provider, yaci, { first: 11, end: 13 })).rejects.toThrow(/window/);
  await expect(readSettlement(provider, yaci, { first: 1, end: 10 })).rejects.toThrow(/window/);
});
