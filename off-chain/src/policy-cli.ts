import { constants, closeSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { BlockfrostProvider, MeshWallet, YaciProvider } from "@meshsdk/core";
import { config } from "dotenv";
import { parseCertificate, parseCertificateV2, parsePolicy, parseRelease } from "./policy-files.js";
import { publicFileLimits, readPublicJson, type PublicFileKind } from "./public-json.js";
import { readLovelaceBalance, readSettlement, verifyRelease } from "./settlement-network.js";
import { nodeSettlementSources } from "./settlement-files.js";
import { nodeRegistration } from "./underwriting.js";
import { payeeOf, PolicyTransactions, type Prepared } from "./transactions.js";

const usage = "policy <offer|accept|cancel|claim|expire> --network <yaci|preprod> --release FILE [--pins V2_OPERATOR_PINS] --policy FILE --payer ADDRESS [--certificate FILE] [--out FILE] [--submit]";
function json(path: string, kind: PublicFileKind) {
  const limit = publicFileLimits[kind];
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > limit) throw new Error("Public input exceeds the supported file limit");
    const bytes = Buffer.alloc(limit + 1);
    let size = 0;
    while (size < bytes.length) {
      const count = readSync(fd, bytes, size, bytes.length - size, null);
      if (!count) break;
      size += count;
    }
    return readPublicJson(bytes.subarray(0, size), kind);
  } finally { closeSync(fd); }
}
const print = (value: unknown) => console.log(JSON.stringify(value, (_, v) => typeof v === "bigint" ? v.toString() : v, 2));

function loopback(url: string) {
  const u = new URL(url);
  return u.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(u.hostname) &&
    !u.username && !u.password && !u.search && !u.hash;
}

function connection(network: string) {
  const index = process.env.INDEXER_URL?.trim();
  if (network === "yaci") {
    const admin = process.env.YACI_ADMIN_URL?.trim();
    if (!index || !admin || !loopback(index) || !loopback(admin)) throw new Error("Yaci requires both local endpoints");
    return new YaciProvider(index, admin);
  }
  if (network !== "preprod") throw new Error(usage);
  if (index) {
    const url = new URL(index);
    if (url.protocol !== "https:" && !loopback(index)) throw new Error("Preprod requires HTTPS or a local trusted index");
    return new BlockfrostProvider(index);
  }
  const projectId = process.env.K0NGO_PREPROD_PROJECT_ID;
  if (projectId?.startsWith("preprod")) return new BlockfrostProvider(projectId);
  const key = process.env.DEMETER_API_KEY;
  if (key) return new BlockfrostProvider(`https://${key}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`);
  throw new Error("Configure a preprod index or preprod provider credential");
}

function testWalletWords() {
  const path = process.env.K0NGO_TEST_WALLET;
  if (!path) throw new Error("Submission needs K0NGO_TEST_WALLET");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) || stat.size > 2048) {
      throw new Error("Expected an owner-only dedicated test wallet file");
    }
    const data = JSON.parse(readFileSync(fd, "utf8"));
    if (data.purpose !== "k0ngo-test-only" || !Array.isArray(data.words) ||
        ![15, 24].includes(data.words.length) || !data.words.every((w: unknown) => typeof w === "string" && /^[a-z]+$/.test(w))) {
      throw new Error("Expected dedicated test wallet");
    }
    return data.words as string[];
  } finally { closeSync(fd); }
}

async function main() {
  const { values: v, positionals } = parseArgs({ allowPositionals: true, options: {
    network: { type: "string" }, release: { type: "string" }, pins: { type: "string" }, policy: { type: "string" },
    payer: { type: "string" }, certificate: { type: "string" }, out: { type: "string" },
    submit: { type: "boolean" }, help: { type: "boolean" },
  } });
  if (v.help) { console.log(usage); return; }
  if (positionals.length !== 1 || !v.network || !v.release || !v.policy || !v.payer) throw new Error(usage);
  const action = positionals[0];
  for (const path of ["../.env", ".env.local"]) config({ path, override: false });
  const file = json(v.release, "release");
  if (file.settlement?.name !== v.network) throw new Error("Network and release disagree");
  if (!action || !["offer", "accept", "cancel", "claim", "expire"].includes(action)) throw new Error(usage);
  const v2 = file.deployment?.version === 2;
  if (v2 && !v.pins) throw new Error("V2 requires independently installed operator pins");
  if (!v2 && v.pins) throw new Error("V2 pins require a v2 release");
  const pins = v.pins && json(v.pins, "pins");
  const quote = json(v.policy, "policy");
  const certFile = action === "claim" && v.certificate ? json(v.certificate, "certificate") : undefined;
  const provider = connection(v.network);
  const reader = nodeRegistration(process.env.K0NGO_COVERED_NODE ?? "", process.env.K0NGO_COVERED_BOOT_SLOT ?? "");
  let client: PolicyTransactions;
  if (v2) {
    client = await PolicyTransactions.forV2(provider, file, pins, nodeSettlementSources(v.network), reader);
  } else {
    const release = parseRelease(file);
    await verifyRelease(release);
    await readSettlement(provider, release.settlement);
    client = new PolicyTransactions(provider, release, reader);
  }
  const p = parsePolicy(client, quote);
  payeeOf(v.payer);
  const before = await readLovelaceBalance(provider, v.payer);
  let tx: Prepared;
  switch (action) {
    case "offer": tx = await client.buildOffer(v.payer, p); break;
    case "accept": tx = await client.buildAccept(v.payer, p); break;
    case "cancel": tx = await client.buildCancel(v.payer, p); break;
    case "claim":
      if (!v.certificate) throw new Error("Claim needs a pipeline certificate");
      tx = await client.buildClaim(v.payer, p, (v2 ? parseCertificateV2 : parseCertificate)(certFile)); break;
    case "expire": tx = await client.buildExpiry(v.payer, p); break;
    default: throw new Error(usage);
  }
  print({ network: v.network, version: file.deployment.version, deploymentId: p.terms.deploymentId, policyId: p.terms.policyId, action,
    unsignedTx: tx.body.txHash, validity: tx.body.validity, feeLovelace: tx.body.fee,
    payerLovelaceBefore: before, outputs: tx.body.outputs.map(o => ({ address: o.address, value: o.value, datum: o.datum })) });
  if (v.out) writeFileSync(v.out, tx.body.tx + "\n", { flag: "wx", mode: 0o600 });
  if (v.submit) {
    const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider,
      key: { type: "mnemonic", words: testWalletWords() } });
    await wallet.init();
    await tx.sign(wallet);
    const hash = await tx.submit();
    const { info } = await tx.confirm();
    print({ confirmedTx: hash, block: info.block, slot: info.slot, feeLovelace: info.fees,
      payerLovelaceAfter: await readLovelaceBalance(provider, v.payer) });
  }
}
// Third-party exceptions can include wallet data, CBOR and credential-bearing URLs.
main().catch(err => {
  const message = err instanceof Error ? err.message : "";
  console.error(message === usage || /^(Build the on-chain blueprint and rebuild the off-chain package|Cannot establish pool registration on the covered lineage|Active Settings do not permit these terms|Invalid public JSON|Public input exceeds the supported file limit|Network and release disagree|V2 requires independently installed operator pins|V2 pins require a v2 release|Configure the settlement genesis source|Configure local OGMIOS_URL|V1 deployment requires canonical preprod settlement|Yaci requires both local endpoints|Configure a preprod index or preprod provider credential|Submission needs K0NGO_TEST_WALLET|Expected an owner-only dedicated test wallet file|Claim needs a pipeline certificate|Unique funded state UTxO unavailable or malformed|Transaction window has ended|Claim window has not (expired|opened)|Certificate does not authorize this zero claim)$/.test(message)
    ? message : "Policy command failed. Check the release, provider, wallet, terms and inputs.");
  process.exitCode = 1;
});
