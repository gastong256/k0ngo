import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { minCoin, output, pubKeyAddress, serializeAddressObj, YaciProvider } from "@meshsdk/core";
import { expect, it } from "vitest";
import { parseCertificate } from "./policy-files.js";
import { addressOf, payeeOf, taggedPayment } from "./transactions.js";
import { readAddressAssets, readLovelaceBalance, readSettlement, type SettlementProvider } from "./settlement-network.js";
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

it("requires complete successful Yaci pages for ADA balances and policy-token absence", async () => {
  const address = addressOf({ paymentKey: key, stake: null });
  const token = "ab".repeat(28) + "4b30";
  const row = { address, tx_hash: "cd".repeat(32), output_index: 0,
    amount: [{ unit: "lovelace", quantity: "20000000" }, { unit: token, quantity: "1" }] };
  let respond: (page: number, res: ServerResponse) => void = (_page, res) => res.end("[]");
  const service = createServer((req, res) => {
    const url = new URL(req.url!, "http://localhost");
    res.setHeader("Content-Type", "application/json");
    respond(Number(url.searchParams.get("page")), res);
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  try {
    const endpoint = "http://127.0.0.1:" + (service.address() as { port: number }).port + "/";
    const provider = new YaciProvider(endpoint, endpoint);
    expect(await readAddressAssets(provider, address)).toEqual(new Map());
    respond = (page, res) => res.end(JSON.stringify(page === 1 ? [row] : []));
    expect(await readAddressAssets(provider, address)).toEqual(new Map([["lovelace", 20000000n], [token, 1n]]));
    for (const status of [429, 503]) {
      respond = (page, res) => page === 1 ? res.end(JSON.stringify([row])) : res.writeHead(status).end("{}");
      await expect(readAddressAssets(provider, address)).rejects.toThrow("unavailable");
      expect(await readLovelaceBalance(provider, address)).toBeNull();
    }
    for (const bad of ["not JSON", JSON.stringify([{ ...row, amount: [row.amount[0], row.amount[0]] }]),
      JSON.stringify([{ ...row, amount: [{ unit: "unknown", quantity: "1" }] }]),
      JSON.stringify([{ ...row, amount: [row.amount[0], { unit: token, quantity: "-1" }] }])]) {
      respond = (_page, res) => res.end(bad);
      await expect(readAddressAssets(provider, address)).rejects.toThrow();
    }
    respond = (_page, res) => res.destroy();
    await expect(readAddressAssets(provider, address)).rejects.toThrow("unavailable");
  } finally {
    service.closeAllConnections();
    await new Promise<void>(resolve => service.close(() => resolve()));
  }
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

it("binds each v2 local transaction to raw genesis bytes, the node point and its full era horizon", async () => {
  const { readSettlementV2 } = await import("./settlement-v2.js");
  const raw = readFileSync(new URL("../../evidence/fixture/v2/yaci/simulated-shelley-genesis.json", import.meta.url));
  const { deployment: d } = JSON.parse(readFileSync(new URL("../../evidence/fixture/v2/yaci/small/policy.json", import.meta.url), "utf8"));
  const deployment = { ...d, systemStartMs: BigInt(d.systemStartMs), settlementOriginMs: BigInt(d.settlementOriginMs),
    checkpointSlot: BigInt(d.checkpointSlot) };
  const domain = { name: "yaci" as const, blockOneHash: d.settlementCheckpointHash };
  const g = JSON.parse(raw.toString("utf8")), hash = "ab".repeat(32), origin = Date.parse(g.systemStart) / 1000;
  const tip = { height: 5, slot: 15, hash, time: origin + 15 };
  const provider = { getGenesisByEra: async () => g, get: async (path: string) => path === "blocks/1"
    ? { height: 1, slot: 1, hash: domain.blockOneHash, time: origin + 1 } : tip } as unknown as SettlementProvider;
  const queryOgmios = async (method: string) => {
    if (method === "queryNetwork/startTime") return g.systemStart;
    if (method === "queryNetwork/tip") return { id: hash, slot: 15 };
    return [{ start: { slot: 0, time: { seconds: 0 } }, end: { slot: 30, time: { seconds: 30 } },
      parameters: { slotLength: { milliseconds: 1000 } } }];
  };
  const source = { name: "yaci" as const, readGenesis: async () => raw, queryOgmios };
  const run = (end: number, s = source) => readSettlementV2(provider, domain, deployment, s, { first: 15, end });
  expect((await run(30)).slot).toBe(15);
  await expect(run(31)).rejects.toThrow(/era/);
  await expect(run(30, { ...source, queryOgmios: async method => method === "queryNetwork/tip"
    ? { id: "ee".repeat(32), slot: 30 } : queryOgmios(method) })).rejects.toThrow(/outside its settlement window/);
  const unbounded = { start: { slot: 0, time: { seconds: 0 } }, parameters: { slotLength: { milliseconds: 1000 } } };
  const eraSource = (era: unknown) => ({ ...source, queryOgmios: async (method: string) =>
    method === "queryLedgerState/eraSummaries" ? [era] : queryOgmios(method) });
  expect((await run(31, eraSource(unbounded) as typeof source)).slot).toBe(15);
  await expect(run(31, eraSource({ ...unbounded, end: null }) as typeof source)).rejects.toThrow(/era/);
  await expect(run(30, { ...source, readGenesis: async () => Buffer.concat([raw, Buffer.from(" ")]) })).rejects.toThrow(/identity/);
  await expect(run(30, { ...source, queryOgmios: async method => method === "queryNetwork/tip"
    ? { id: hash, slot: 14 } : queryOgmios(method) })).rejects.toThrow(/disagree/);
});
