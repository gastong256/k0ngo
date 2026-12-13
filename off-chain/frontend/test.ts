import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createFrontendApi } from "./api.js";
import { ledgerFixture, samplePool, testEpoch } from "./fixture.js";
import { deploymentFiles, frontendServer } from "./server.js";
import type { Locator, PrepareInput, Preview } from "./model.js";

async function run() {
  const temporary = await mkdtemp(join(tmpdir(), "k0ngo-frontend-"));
  try {
    const ledger = await ledgerFixture(join(temporary, "api"));
    const manifest = join(temporary, "release.json"), pins = join(temporary, "pins.json");
    assert.equal((await deploymentFiles(temporary, {})).release, undefined);
    const publicJson = (value: unknown) => JSON.stringify(value, (_, x) => typeof x === "bigint" ? String(x) : x);
    const fixtureRelease = ledger.options.release!;
    await writeFile(manifest, publicJson(fixtureRelease.manifest));
    await assert.rejects(deploymentFiles(temporary, {}), /must both be present/);
    await assert.rejects(deploymentFiles(temporary, { K0NGO_FRONTEND_RELEASE: manifest }), /Configure both/);
    await writeFile(pins, publicJson(fixtureRelease.pins));
    await writeFile(join(temporary, "catalog.json"), '[{"catalog":"fixture"}]');
    const defaults = await deploymentFiles(temporary, {});
    assert.deepEqual(defaults.release?.pins, fixtureRelease.pins);
    assert.deepEqual(await defaults.catalog(), [{ catalog: "fixture" }]);
    const custom = await deploymentFiles(temporary, { K0NGO_FRONTEND_RELEASE: manifest, K0NGO_FRONTEND_PINS: pins });
    assert.deepEqual(await custom.catalog(), []);
    const api = createFrontendApi(ledger.options);
    const buyer = ledger.parties.buyer, beneficiary = ledger.parties.beneficiary;
    const quote = { pool: samplePool, epoch: String(testEpoch), buyer, beneficiary, deadline: "" };
    const fund = async (role: "provider" | "scarce" = "provider", terms = quote) => api.prepare({
      action: "fund", quote: terms, wallet: await ledger.wallet(role),
    });

    assert.equal((await api.overview()).deployment?.status, "Ready");
    assert.equal((await api.wallet(await ledger.wallet("buyer", null))).network, "utxos");
    await assert.rejects(() => fund("scarce"), /Insufficient spendable ADA/);
    const preview = await fund();
    assert.equal(preview.payments[0]?.amount, "20000000");
    assert.equal(preview.payments[0]?.label, "Locked reserve");
    assert.equal(preview.payer, ledger.parties.provider);
    assert(BigInt(preview.fee) > 0n);
    const submit = async (p: Preview, who: "provider" | "buyer") => api.submit(p.token, ledger.signer(who)(p.body), await ledger.wallet(who));
    const otherWallet = await ledger.wallet("buyer");
    await assert.rejects(api.submit(preview.token, ledger.signer("provider")(preview.body), otherWallet), /changed/);
    const issueWallet = await ledger.wallet("provider");
    await assert.rejects(api.submit(preview.token, ledger.signer("buyer")(preview.body), issueWallet), /Nothing was sent/);
    assert.equal(ledger.controls.sends, 0);

    ledger.controls.settingsMissing = true;
    await assert.rejects(submit(preview, "provider"), /Settings output changed/);
    assert.equal(ledger.controls.sends, 0);
    ledger.controls.settingsMissing = false;
    assert.equal((await submit(preview, "provider")).status, "submitted");
    assert.equal((await api.status(preview.txid)).status, "submitted");
    assert.equal((await api.overview()).policies.length, 0);
    await ledger.mine(preview.txid);
    ledger.controls.mismatchedOutputs = true;
    await assert.rejects(api.status(preview.txid), /differs from the balanced body/);
    ledger.controls.mismatchedOutputs = false;
    ledger.controls.wrongBlock = true;
    await assert.rejects(api.status(preview.txid), /differs from canonical height/);
    ledger.controls.wrongBlock = false;
    assert.equal((await api.status(preview.txid)).status, "confirmed");
    let view = (await api.overview()).policies[0]!;
    assert.equal(view.status, "Available");
    assert.equal(view.reserve, "20000000");
    assert.equal(view.premium, "5000000");
    assert.equal((await api.importLocator(view.locator)).id, view.id);

    const buildPolicy = async (input: Omit<PrepareInput, "wallet"> & { certificate?: string; policyId: string; locator?: Locator },
        who: "provider" | "buyer" | "scarce" = "buyer") =>
      api.prepare({ ...input, wallet: await ledger.wallet(who) } as PrepareInput);

    const buy = await buildPolicy({ action: "accept", policyId: view.id });
    assert.equal(buy.policy.id, view.id);
    assert.equal(buy.policy.beneficiary, beneficiary);
    assert.equal(buy.payments[1]?.amount, "3000000");
    assert.equal(buy.payments[1]?.address, ledger.parties.provider);
    assert.equal(buy.payments[2]?.amount, "2000000");
    assert.equal(buy.payments[2]?.address, view.service);
    await submit(buy, "buyer");
    await ledger.mine(buy.txid);
    await assert.rejects(buildPolicy({ action: "accept", policyId: view.id }), /may have changed/);
    view = (await api.overview()).policies[0]!;
    assert.equal(view.status, "Active");
    assert.equal(view.receipts.at(-1)?.tx.hash, buy.txid);
    assert.equal((await api.evidence('{"event":{},"event":{}}', view.id)).status, "Invalid");
    assert.equal((await api.evidence(ledger.certificate(1), view.id)).status, "Positive certified");
    assert.equal((await api.evidence(ledger.certificate(0, testEpoch + 1n), view.id)).status, "Invalid");
    await assert.rejects(buildPolicy({ action: "claim", policyId: view.id, certificate: ledger.certificate(0) }), /may have changed/);

    const cancelPreview = await fund();
    await submit(cancelPreview, "provider");
    await ledger.mine(cancelPreview.txid);
    const second = (await api.overview()).policies.find(p => p.id !== view.id)!;
    const cancel = await buildPolicy({ action: "cancel", policyId: second.id }, "provider");
    await submit(cancel, "provider");
    await ledger.mine(cancel.txid);
    assert.equal((await api.overview()).policies.find(p => p.id === second.id)?.status, "Cancelled");

    const lastIssue = await fund();
    await submit(lastIssue, "provider");
    await ledger.mine(lastIssue.txid);
    const third = (await api.overview()).policies.find(p => p.status === "Available")!;
    const lastBuy = await buildPolicy({ action: "accept", policyId: third.id });
    await submit(lastBuy, "buyer");
    await ledger.mine(lastBuy.txid);

    ledger.setTime(ledger.windows.claimFrom + 1000n);
    ledger.controls.settingsUnavailable = true;
    assert.equal((await api.overview()).deployment?.status, "Settings unconfirmed");
    assert.equal((await api.evidence(ledger.certificate(0), view.id)).status, "Zero certified");
    await assert.rejects(buildPolicy({ action: "claim", policyId: view.id, certificate: ledger.certificate(1) }), /positive result/);
    const failedClaim = await buildPolicy({ action: "claim", policyId: view.id, certificate: ledger.certificate(0) });
    await submit(failedClaim, "buyer");
    await ledger.mine(failedClaim.txid, false);
    assert.equal((await api.overview()).policies.find(p => p.id === view.id)?.status, "Claim window");
    ledger.controls.changeVerdictFor = failedClaim.txid;
    await assert.rejects(api.status(failedClaim.txid), /could not be corroborated/);
    ledger.controls.changeVerdictFor = "";
    assert.equal((await api.status(failedClaim.txid)).status, "script-failed");
    ledger.setTime(ledger.windows.claimFrom + 2000n);
    const claim = await buildPolicy({ action: "claim", policyId: view.id, certificate: ledger.certificate(0) });
    assert.equal(claim.payments[0]?.address, beneficiary);
    assert.equal(claim.payments[0]?.amount, "20000000");
    ledger.controls.wrongAcknowledgement = true;
    const sendsBeforeClaim = ledger.controls.sends;
    assert.equal((await submit(claim, "buyer")).status, "uncertain");
    await assert.rejects(submit(claim, "buyer"), /preview expired/);
    await assert.rejects(buildPolicy({ action: "expire", policyId: third.id }), /may have changed/);
    const restarted = createFrontendApi(ledger.options);
    const retry = await restarted.prepare({
      action: "claim", policyId: view.id, certificate: ledger.certificate(0), wallet: await ledger.wallet("buyer"),
    });
    assert.equal(retry.txid, claim.txid);
    assert.equal((await restarted.submit(retry.token, ledger.signer("buyer")(retry.body),
      await ledger.wallet("buyer"))).status, "uncertain");
    assert.equal(ledger.controls.sends, sendsBeforeClaim + 1);
    await ledger.mine(claim.txid);
    assert.equal((await restarted.status(claim.txid)).status, "confirmed");
    ledger.controls.wrongAcknowledgement = false;
    assert.equal((await api.overview()).policies.find(p => p.id === view.id)?.status, "Paid");

    ledger.setTime(ledger.windows.claimUntil + 1000n);
    const expiry = await buildPolicy({ action: "expire", policyId: third.id });
    assert.equal(expiry.payments[0]?.address, ledger.parties.provider);
    await submit(expiry, "buyer");
    await ledger.mine(expiry.txid);
    ledger.addIndexedPayout(expiry.txid, third.id);
    assert.equal((await api.overview()).policies.find(p => p.id === third.id)?.status, "Expired");
    assert.equal(ledger.controls.evaluations, 9);
    const nextEpoch = testEpoch + 2000n;
    ledger.controls.settingsUnavailable = false;
    const unobserved = await fund("provider", { ...quote, epoch: String(nextEpoch) });
    await submit(unobserved, "provider");
    ledger.setTime(BigInt(unobserved.validity.until) + 1000n);
    assert.equal((await api.status(unobserved.txid)).status, "expired-unobserved");
    // Retain the original indexed slot for a phase-2 failure observed after a delay.
    ledger.setTime(BigInt(unobserved.validity.until) - 1000n);
    await ledger.mine(unobserved.txid, false);
    assert.equal((await api.status(unobserved.txid)).status, "script-failed");
    console.log("API fixture passed: real Mesh offer, acceptance, cancellation, claim and expiry builders with Scalus evaluation.");
    console.log("Rejected mismatched witnesses, stale state, insufficient funds, premature settlement, malformed, cross-epoch and positive claim evidence.");
    console.log("Observed pending, expired unconfirmed, inconsistent confirmation and exact outputs. Same-body retry after restart sent no duplicate.");

    const transport = frontendServer(api, 0).listen(0, "127.0.0.1");
    try {
      await once(transport, "listening");
      const origin = "http://127.0.0.1:" + (transport.address() as { port: number }).port;
      const request = (body: string) => fetch(origin + "/api/prepare", {
        method: "POST", headers: { origin, "content-type": "application/json" }, body,
      });
      const sends = ledger.controls.sends;
      for (const [payload, expected] of [["{", /Invalid request JSON/], [" ".repeat(768 * 1024 + 1), /supported size/]] as const) {
        const response = await request(payload);
        assert.equal(response.status, 400);
        assert.match((await response.json()).error, expected);
      }
      ledger.controls.outage = true;
      const response = await fetch(origin + "/api/overview");
      assert.equal(response.status, 503);
      assert.match((await response.json()).error, /could not be verified/);
      assert.equal(ledger.controls.sends, sends);
      console.log("HTTP adapter rejected malformed and oversized requests and surfaced provider unavailability.");
    } finally {
      ledger.controls.outage = false;
      transport.closeAllConnections();
      await new Promise<void>((resolve, reject) => transport.close(error => error ? reject(error) : resolve()));
    }

    if (process.argv.includes("--builders-only")) return;

    const web = await ledgerFixture(join(temporary, "browser"));
    const webApi = createFrontendApi(web.options);
    const seedTx = await webApi.prepare({ action: "fund", quote, wallet: await web.wallet("provider") });
    await webApi.submit(seedTx.token, web.signer("provider")(seedTx.body), await web.wallet("provider"));
    await web.mine(seedTx.txid);
    const server = frontendServer(webApi, 0).listen(0, "127.0.0.1");
    await once(server, "listening");
    const endpoint = "http://127.0.0.1:" + (server.address() as { port: number }).port;
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 950 } });
      const errors: string[] = [];
      page.on("pageerror", err => errors.push(err.message));
      page.on("console", message => { if (message.type() === "error" && /Content Security Policy/.test(message.text())) errors.push(message.text()); });
      const mock = { failBeforeSend: false, role: "buyer" as "buyer" | "scarce", magic: 1, network: 0, connected: true, reject: false, signCalls: 0 };
      await page.exposeFunction("fixtureWallet", () => web.wallet(mock.role, mock.magic));
      await page.exposeFunction("fixtureNetwork", () => mock.network);
      await page.exposeFunction("fixtureEnabled", () => mock.connected);
      await page.exposeFunction("fixtureSign", (tx: string) => {
        mock.signCalls++;
        if (mock.failBeforeSend) web.controls.outage = true;
        return mock.reject ? null : web.signer(mock.role)(tx);
      });
      await page.addInitScript(`
        window.cardano = { fixture: {
          name: "Fixture wallet",
          supportedExtensions: [{ cip: 142 }],
          isEnabled: () => window.fixtureEnabled(),
          enable: async () => ({
            getNetworkId: () => window.fixtureNetwork(),
            getExtensions: async () => [{ cip: 142 }],
            getChangeAddress: async () => (await window.fixtureWallet()).address,
            getUtxos: async () => (await window.fixtureWallet()).utxos,
            cip142: { getNetworkMagic: async () => (await window.fixtureWallet()).magic },
            signTx: async (tx) => {
              const witness = await window.fixtureSign(tx);
              if (!witness) throw { code: 2 };
              return witness;
            },
          }),
        } };
      `);
      await page.clock.setFixedTime(web.time);
      await page.goto(endpoint);
      const connect = page.getByRole("button", { name: "Connect wallet" });
      const openPolicy = () => page.getByRole("button", { name: new RegExp("Epoch " + testEpoch) }).click();
      const checkConfirm = page.getByRole("button", { name: "Check confirmation" });
      await page.getByRole("button", { name: /Epoch 5/ }).waitFor();
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Skip to content");
      await page.keyboard.press("Enter");
      assert.equal(new URL(page.url()).hash, "#main");
      await openPolicy();
      await page.getByText("Evidence and certificate", { exact: true }).click();
      await page.getByLabel("Public attestor certificate JSON").fill('{"event":false}');
      await page.getByRole("button", { name: "Inspect certificate" }).click();
      await page.getByRole("alert").filter({ hasText: "Invalid public certificate JSON" }).waitFor();

      mock.network = 1;
      await connect.click();
      await page.getByRole("alert").filter({ hasText: "Switch the wallet to Cardano preprod" }).waitFor();
      mock.network = 0;
      mock.magic = 2;
      await connect.click();
      await page.getByRole("alert").filter({ hasText: "Wrong testnet" }).waitFor();
      mock.magic = 1;
      await connect.click();
      await page.getByText("Preprod network confirmed by the wallet extension.").waitFor();
      await page.getByRole("button", { name: "Accept offer", exact: true }).click();
      await page.getByRole("heading", { name: "Review accept offer" }).waitFor();
      await page.getByText("Provider premium · 3 ADA").waitFor();
      await page.getByText("Service fee · 2 ADA").waitFor();
      mock.reject = true;
      await page.getByRole("button", { name: "Sign and submit" }).click();
      await page.getByRole("alert").filter({ hasText: "Signing declined" }).waitFor();
      assert.equal(web.controls.sends, 1);
      mock.reject = false;
      mock.failBeforeSend = true;
      await page.getByRole("button", { name: "Sign and submit" }).click();
      await page.getByRole("alert").filter({ hasText: "This request sent no transaction" }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("k0ngo-preprod-submission")), null);
      assert.equal(web.controls.sends, 1);
      web.controls.outage = false;
      mock.failBeforeSend = false;
      await page.getByRole("button", { name: "Accept offer", exact: true }).click();
      await page.getByRole("button", { name: "Sign and submit" }).click();
      await page.getByText("Submitted · pending confirmation").waitFor();
      assert.equal(web.controls.sends, 2);
      await checkConfirm.click();
      await page.getByText("Submitted · pending confirmation").waitFor();
      const submitted = await page.evaluate(() => JSON.parse(localStorage.getItem("k0ngo-preprod-submission")!).txid);
      await web.mine(submitted);
      await checkConfirm.click();
      await page.getByText("Canonical inclusion and the exact transaction outputs were verified.").waitFor();
      await page.getByText("Confirmed", { exact: true }).waitFor();
      await page.getByRole("button", { name: /My policies/ }).click();
      await page.getByRole("button", { name: /Epoch 5/ }).waitFor();
      assert.equal(mock.signCalls, 3);

      const stale = await webApi.prepare({ action: "fund", quote, wallet: await web.wallet("provider") });
      await webApi.submit(stale.token, web.signer("provider")(stale.body), await web.wallet("provider"));
      await web.mine(stale.txid);
      await page.getByRole("button", { name: "Refresh", exact: true }).click();
      await page.getByRole("button", { name: /Available offers 1/ }).click();
      await openPolicy();
      const available = (await webApi.overview()).policies.find(p => p.status === "Available")!;
      const cancelled = await webApi.prepare({ action: "cancel", policyId: available.id, wallet: await web.wallet("provider") });
      await webApi.submit(cancelled.token, web.signer("provider")(cancelled.body), await web.wallet("provider"));
      await web.mine(cancelled.txid);
      await page.getByRole("button", { name: "Accept offer", exact: true }).click();
      await page.getByRole("alert").filter({ hasText: "may have changed" }).waitFor();

      mock.role = "scarce";
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.getByRole("alert").filter({ hasText: "Wallet account or network changed" }).waitFor();
      await connect.click();
      await page.getByText(/1\.5 ADA at change address/).waitFor();
      await page.getByRole("button", { name: "Fund an offer" }).click();
      await page.getByLabel("Registered pool ID").fill(samplePool);
      await page.getByLabel("Covered epoch").fill(String(testEpoch));
      await page.getByLabel("Buyer address").fill(web.parties.buyer);
      await page.getByLabel("Beneficiary address").fill(web.parties.beneficiary);
      await page.getByRole("button", { name: "Review funding" }).click();
      await page.getByRole("alert").filter({ hasText: "Insufficient spendable ADA" }).waitFor();

      web.controls.outage = true;
      await page.getByRole("button", { name: "Refresh", exact: true }).click();
      await page.getByRole("alert").filter({ hasText: "could not be verified" }).waitFor();
      await page.getByText(/Balance unavailable/).waitFor();
      web.controls.outage = false;
      await page.getByRole("button", { name: "Refresh", exact: true }).click();
      await page.getByText(/1\.5 ADA at change address/).waitFor();

      const narrow = await browser.newPage({ viewport: { width: 360, height: 840 } });
      await narrow.goto(endpoint);
      await narrow.getByRole("heading", { name: "Cover a zero-slot epoch." }).waitFor();
      const publicCatalog = narrow.getByRole("button", { name: "All policies 2" });
      assert.equal(await publicCatalog.getAttribute("aria-pressed"), "true");
      await narrow.getByRole("button", { name: /Epoch 5.*Cancelled/ }).click();
      await narrow.getByText("Confirmed transactions", { exact: true }).click();
      await narrow.getByText(cancelled.txid, { exact: true }).first().waitFor();
      await narrow.getByRole("button", { name: /Epoch 5.*Active/ }).click();
      await narrow.getByText("Confirmed transactions", { exact: true }).click();
      await narrow.getByText(submitted, { exact: true }).first().waitFor();
      assert.equal(await narrow.getByRole("button", { name: "Sign and submit" }).count(), 0);
      const active = (await webApi.overview()).policies.find(p => p.status === "Active")!;
      await narrow.getByText("Import a policy locator", { exact: true }).click();
      await narrow.getByLabel("Public locator JSON").fill(JSON.stringify(active.locator));
      await narrow.getByRole("button", { name: "Verify locator" }).click();
      await narrow.getByRole("heading", { name: "Epoch 5" }).waitFor();
      assert.equal(await narrow.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

      const contrasts = await page.evaluate(`(() => {
        const luminance = (rgb) => rgb.match(/[0-9.]+/g).slice(0, 3).map(Number).map(channel => {
          const c = channel / 255;
          return c <= .04045 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4);
        }).reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
        return [".connection small", ".notice.error", "button.primary:enabled", ".policy-detail code"].map(selector => {
          const element = document.querySelector(selector);
          let parent = element;
          let background;
          while (parent) {
            background = getComputedStyle(parent).backgroundColor;
            if (background !== "rgba(0, 0, 0, 0)") break;
            parent = parent.parentElement;
          }
          const pair = [luminance(getComputedStyle(element).color), luminance(background)].sort((a, b) => b - a);
          return (pair[0] + .05) / (pair[1] + .05);
        });
      })()`) as number[];
      assert(contrasts.every(c => c >= 4.5), "Representative contrast ratios " + contrasts.join(", "));
      if (process.env.K0NGO_FRONTEND_SCREENSHOTS) {
        for (const surface of [page, narrow]) await surface.evaluate(() => {
          const notice = document.createElement("div");
          notice.className = "notice";
          notice.textContent = "Deterministic test fixture · simulated settlement";
          document.querySelector(".hero")?.before(notice);
        });
        await page.screenshot({ path: join(process.env.K0NGO_FRONTEND_SCREENSHOTS, "frontend-desktop.png"), fullPage: true });
        await narrow.screenshot({ path: join(process.env.K0NGO_FRONTEND_SCREENSHOTS, "frontend-mobile.png"), fullPage: true });
      }
      assert.deepEqual(errors, []);
      console.log("Chromium", browser.version(), "exercised keyboard navigation, narrow layout, CIP-30 consent boundary, mainnet/Preview,");
      console.log("account change, stale offer, rejected signing, pre-send outage, insufficient funds, invalid certificate and confirmed outputs.");
      console.log("Representative text contrast ratios", contrasts.map(x => x.toFixed(2)).join(", "));
      console.log("Wallet extension calls and indexed blocks were deterministic fixtures. No public transaction or human wallet approval occurred.");
    } finally {
      await browser.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

await run();
