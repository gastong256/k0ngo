// Run from a built checkout: node scripts/verify_preprod_deployment.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  derivePolicyV2, exactFields, payeeOf, preprodShelleyMs, readPublicJson,
  settingsRefFor, settingsScriptFor, verifyReleaseV2,
} from "../off-chain/dist/index.js";

export const mesh = createRequire(new URL("../off-chain/package.json", import.meta.url))("@meshsdk/core-cst");
const source = "https://preprod.koios.rest/api/v1/";
const config = "https://raw.githubusercontent.com/IntersectMBO/cardano-world/" +
  "f14aa292eaea943e70311ce7d6cd20bdb6a26763/docs/environments/preprod/config.json";
export const releaseDir = new URL("../deployment/preprod/", import.meta.url);

async function request(url, body) {
  const response = await fetch(url, {
    method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(20_000),
    headers: { Accept: "application/json", ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Public ${new URL(url).pathname} returned HTTP ${response.status}`);
  return response.json();
}

export function one(rows, description) {
  assert.ok(Array.isArray(rows) && rows.length === 1, `Expected one ${description}`);
  return rows[0];
}

export function verifyPublishedOutputs(cbor, references, expected) {
  const tx = mesh.deserializeTx(cbor);
  assert.ok(tx.isValid(), "Transaction is marked invalid");
  assert.equal(tx.body().hash(), references.txid, "Published CBOR has a different transaction hash");
  const outputs = tx.body().outputs();
  assert.equal(outputs.filter(out => out.scriptRef()).length, 2, "Expected two CIP-33 references");
  assert.equal(references.scripts.length, expected.length);
  assert.equal(new Set(references.scripts.map(s => s.index)).size, expected.length, "Repeated output index");
  assert.equal(new Set(references.scripts.map(s => s.policyId)).size, expected.length, "Repeated script hash");
  payeeOf(references.holder);
  for (const entry of references.scripts) {
    exactFields(entry, ["index", "policyId", "address", "lovelace"]);
    const instance = expected.find(item => item.policyId === entry.policyId);
    assert.ok(instance, "Published policy ID differs from the derived instances");
    assert.equal(instance.address, entry.address, "Script address differs from its derived address");
    assert.ok(Number.isSafeInteger(entry.index) && entry.index >= 0 && entry.index < outputs.length);
    const out = outputs[entry.index];
    assert.equal(mesh.addressToBech32(out.address()), references.holder, "Different reference holder");
    assert.equal(out.amount().coin().toString(), entry.lovelace, "Different reference output amount");
    assert.ok(out.amount().coin() > 0n && !out.amount().multiasset()?.size && !out.datum());
    const script = out.scriptRef();
    assert.ok(script?.asPlutusV3(), "Expected a Plutus V3 CIP-33 reference");
    assert.equal(script.hash(), entry.policyId, "Different ledger script hash");
    assert.ok(script.toCbor() === mesh.toScriptRef(instance.script).toCbor(), "Different CIP-33 script bytes");
  }
}

export const koios = (path, body) => request(source + path, body);
const blockFields = "block_height,abs_slot,block_time,hash";

export async function authenticateRelease(release, pins) {
  assert.equal(pins.profile, 2);
  assert.equal(release.settlement.name, "preprod");
  const [genesisRows, checkpointRows, genesisPins] = await Promise.all([
    koios("genesis?select=networkid,networkmagic,slotlength,securityparam,systemstart"),
    koios(`blocks?block_height=eq.46&select=${blockFields}`), request(config),
  ]);
  const g = one(genesisRows, "preprod genesis"), cp = one(checkpointRows, "preprod checkpoint");
  assert.equal(g.networkid, "Testnet");
  return verifyReleaseV2(release, pins, {
    networkMagic: Number(g.networkmagic), shelleyGenesis: genesisPins.ShelleyGenesisHash,
    byronGenesis: genesisPins.ByronGenesisHash, systemStartMs: BigInt(g.systemstart) * 1000n,
    segmentOriginMs: preprodShelleyMs, slotLengthMs: BigInt(g.slotlength) * 1000n,
    securityParam: Number(g.securityparam), checkpoint: { height: BigInt(cp.block_height), slot: BigInt(cp.abs_slot),
      hash: cp.hash, timeMs: BigInt(cp.block_time) * 1000n },
  });
}

export async function canonicalTransactions(ids) {
  assert.ok(ids.length > 0 && ids.length <= 8 && new Set(ids).size === ids.length &&
    ids.every(id => typeof id === "string" && /^[a-f0-9]{64}$/.test(id)), "Invalid transaction IDs");
  const rows = await koios("tx_cbor", { _tx_hashes: ids });
  assert.equal(rows.length, ids.length, "Expected every transaction in canonical history");
  for (const row of rows) assert.ok(ids.includes(row.tx_hash) && /^[a-f0-9]{64}$/.test(row.block_hash) &&
    Number.isSafeInteger(row.block_height) && row.block_height >= 46, "Invalid transaction block");
  const hashes = [...new Set(rows.map(r => r.block_hash))];
  const heights = [...new Set(rows.map(r => r.block_height))];
  const [members, blocks] = await Promise.all([
    koios(`block_tx_info?tx_hash=in.(${ids.join(",")})&select=tx_hash,block_hash,block_height`, { _block_hashes: hashes }),
    koios(`blocks?block_height=in.(${heights.join(",")})&select=${blockFields}`),
  ]);
  return new Map(ids.map(id => {
    const row = one(rows.filter(r => r.tx_hash === id), "transaction");
    const block = one(blocks.filter(b => b.block_height === row.block_height), "canonical height");
    const member = one(members.filter(t => t.tx_hash === id), "block member");
    assert.deepEqual(member, { tx_hash: id, block_hash: block.hash, block_height: block.block_height });
    assert.equal(block.hash, row.block_hash);
    assert.equal(block.abs_slot, row.absolute_slot);
    assert.equal(block.block_time, row.tx_timestamp);
    const tx = mesh.deserializeTx(row.cbor);
    assert.ok(tx.isValid() && tx.body().hash() === id, "Invalid transaction verdict or CBOR hash");
    return [id, { tx, block }];
  }));
}

async function main() {
  const [release, pins, references] = await Promise.all([
    ["references/release", "release"], ["references/pins", "pins"], ["references", "deployment"],
  ].map(async ([name, kind]) => readPublicJson(await readFile(new URL(`${name}.json`, releaseDir)), kind)));
  exactFields(references, ["txid", "seed", "holder", "scripts"]);
  exactFields(references.seed, ["txHash", "outputIndex"]);
  assert.ok(Array.isArray(references.scripts) && references.scripts.length === 2);
  const [deployment, transactions] = await Promise.all([
    authenticateRelease(release, pins), canonicalTransactions([references.txid]),
  ]);
  const policy = derivePolicyV2(deployment, references.seed, pins.templateHash);
  const settings = { ...settingsRefFor(release.settings, 0), script: settingsScriptFor(release.settings) };
  const { tx, block } = transactions.get(references.txid);
  verifyPublishedOutputs(tx.toCbor(), references, [policy, settings]);
  const locators = references.scripts.map(s => `${references.txid}#${s.index}`);
  const utxos = await koios("utxo_info?select=tx_hash,tx_index,address,value,is_spent", { _utxo_refs: locators });
  assert.equal(utxos.length, locators.length);
  for (const s of references.scripts) {
    const u = one(utxos.filter(row => row.tx_hash === references.txid && row.tx_index === s.index), "reference output");
    assert.ok(u.is_spent === false && u.address === references.holder && u.value === s.lovelace, "Reference UTxO differs or was spent");
  }
  console.log(JSON.stringify({ network: "preprod", verifiedAt: new Date().toISOString(), txid: references.txid,
    block, holder: references.holder, referenceOutputs: references.scripts, scope: "Confirmed unspent CIP-33 script references" }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error("Preprod reference verification failed.", error.message); process.exitCode = 1; });
}
