import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { chromium } from "playwright-core";

// Bundle the same bare package import a frontend uses. A loopback origin gives
// Chromium WebCrypto without needing a network provider or wallet extension.
const client = await build({
  stdin: { contents: 'export * from "k0ngo-off-chain";', resolveDir: process.cwd() },
  bundle: true, platform: "browser", format: "esm", target: "es2022", write: false, metafile: true,
});
assert.ok(Object.hasOwn(client.metafile.inputs, "dist/browser.js"));
const root = new URL("../../evidence/fixture/financial-v2/", import.meta.url);
const read = name => readFile(new URL(name, root), "utf8");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE });
try {
  const page = await browser.newPage();
  await page.route("http://localhost/**", route => route.fulfill(
    new URL(route.request().url()).pathname === "/client.js"
      ? { contentType: "text/javascript", body: client.outputFiles[0].text }
      : { contentType: "text/html", body: "<!doctype html><title>Financial API test</title>" },
  ));
  await page.goto("http://localhost/");
  const samples = JSON.parse(await read("measurements.json")).cases;
  const inputs = {
    manifest: await read("release.json"), pins: await read("release-pins.json"),
    cases: await Promise.all(["small", "large"].map(async name => ({
      certificate: await read(name + "/certificate.json"), policy: samples[name].transactions[1].policy,
    }))),
  };
  const observations = await page.evaluate(async ({ manifest, pins, cases }) => {
    const api = await import("/client.js");
    const deployment = await api.checkManifestV2(api.readPublicJson(manifest, "release"), api.readPublicJson(pins, "pins"));
    const bytes = hex => Uint8Array.from(hex.match(/../g), pair => parseInt(pair, 16));
    const key = await crypto.subtle.importKey("raw", bytes(deployment.attestorKey), "Ed25519", false, ["verify"]);
    const results = [];
    for (const { certificate, policy } of cases) {
      const { event, signature } = api.parseCertificateV2(api.readPublicJson(certificate, "certificate"));
      const terms = { ...policy.terms, epoch: BigInt(policy.terms.epoch), quoteUntilMs: BigInt(policy.terms.quoteUntilMs) };
      const id = api.derivePolicyV2(deployment, policy.seed, deployment.templateHash);
      const message = api.eventMessageV2(event);
      const signed = await crypto.subtle.verify("Ed25519", key, bytes(signature), message);
      const qualifies = await api.qualifiesZeroV2(deployment, terms, event, signature);
      const receipt = api.taggedPayment(id.policyId, "Payout", terms.beneficiary, 4310, 2);
      results.push({ matchesPolicy: id.policyId === terms.policyId, signed, qualifies, messageBytes: message.length,
        payout: receipt.output.amount.coin.toString(), recipient: receipt.output.address === api.addressOf(terms.beneficiary) });
    }
    return results;
  }, inputs);
  assert.deepEqual(observations, [true, false].map(qualifies => ({
    matchesPolicy: true, signed: true, qualifies, messageBytes: 330, payout: "20000000", recipient: true,
  })));
  console.log("Chromium", browser.version(), "verified both archived policy IDs and signatures, zero/positive claim decisions, 330-byte messages and payout outputs.");
} finally {
  await browser.close();
}
