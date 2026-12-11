import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  deserializeAddress, deserializeDatum, MeshWallet, minCoin, output, serializeData, toMeshUtxo, TxBuilder, YaciProvider,
  type BuiltTx,
} from "@meshsdk/core";
import {
  applyParts, closeParts, launchParts, proposalTiming, proposeParts, settingsDatumToData, type SettingsDatum,
} from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { riskSettingsData } from "./protocol.js";
import { chainTime, PROPOSE_TTL_MS, settingsRefFor, settingsScriptFor } from "./settings.js";

// Runs in the scaffold's Yaci lifecycle with a disposable wallet. This exercises
// the real library validator with v1 Settings data. Financial policy transitions
// run against the compiled policy in the on-chain component's suite.
for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

// When set (by the end-to-end CI smoke test), a skip is a failure — but only
// once a devnet is actually live (INDEXER_URL set). See the plain MeshJS
// template's integration test for the reasoning.
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("ContractsLibrary v1 Settings on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error(
        "Devnet is live but no bundled blueprint — build the on-chain component first.",
      );
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sign a built transaction with its payer and submit it. Returns the tx hash. */
async function signAndSubmit(built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit();
  return built.txHash;
}

/** Poll `fn` until `ok(result)` or we run out of tries. */
async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

(canRun ? describe : describe.skip)("ContractsLibrary v1 Settings on a Yaci devnet", () => {
  it("confirms v1 Settings through launch, pause, authority rotation and closure", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    // A fresh throwaway wallet — no seed phrase needed, the devnet faucet funds
    // it. (brew() returns the mnemonic words; tolerate string or string[].)
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const wallet = new MeshWallet({
      networkId: 0,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words },
    });
    await wallet.init();
    const address = await wallet.getChangeAddress();

    // Fund from the faucet: a small UTxO usable as collateral + large ones to
    // spend. NOTE: Yaci's topup amount is in ADA, not lovelace.
    await provider.addressTopup(address, "10"); // collateral
    await provider.addressTopup(address, "10000");
    await provider.addressTopup(address, "10000");
    await poll(
      () => provider.fetchAddressUTxOs(address),
      (utxos) => utxos.length >= 3,
    );

    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: words,
      },
      provider,
    );
    const builder = new TxBuilder({ network, provider });
    const { utxos } = await builder.readPayer(wallet);
    const seed = utxos[0]!;
    const auth = { kind: "key", hash: deserializeAddress(address).pubKeyHash } as const;
    const deployment = {
      seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex }, authKeyHash: auth.hash, applyDelay: 0,
    };
    const script = settingsScriptFor(deployment);
    const ref = settingsRefFor(deployment, 0);
    const unit = ref.policyId + ref.tokenName;
    // Disposable domain and Ed25519 authorities for the Settings data fixture.
    const domain = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
    const testKey = async () => {
      const keys = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
      return Buffer.from(await crypto.subtle.exportKey("raw", keys.publicKey)).toString("hex");
    };
    const first = await testKey();
    const rotated = await testKey();
    let current = riskSettingsData(false, domain, first);
    let datum: SettingsDatum = { current, next: null, nextApply: null };

    // Propose preserves the launch value and carries both configs. Fund the
    // largest inline datum, including a full-width application timestamp.
    const pending = { current, next: riskSettingsData(true, domain, rotated), nextApply: Number.MAX_SAFE_INTEGER };
    const minUtxoLovelace = minCoin(output({
      address: ref.address, value: { [unit]: 1n },
      datum: { type: "inline", data: settingsDatumToData(pending) },
    }), await provider.fetchProtocolParameters());
    console.log("Disposable v1 Settings storage (lovelace):", minUtxoLovelace.toString());

    const confirmedOutput = async (built: BuiltTx, expected: SettingsDatum) => {
      const txId = await signAndSubmit(built);
      await waitForTx(provider, txId, address);
      const outputs = (await provider.fetchUTxOs(txId)).filter((u) =>
        u.output.address === ref.address && u.output.amount.some((a) => a.unit === unit && a.quantity === "1"));
      expect(outputs).toHaveLength(1);
      expect(outputs[0]!.output.amount.map((a) => a.unit).sort()).toEqual([unit, "lovelace"].sort());
      expect(outputs[0]!.output.amount.find((a) => a.unit === "lovelace")?.quantity).toBe(minUtxoLovelace.toString());
      expect(deserializeDatum(outputs[0]!.output.plutusData!))
        .toEqual(deserializeDatum(serializeData(settingsDatumToData(expected))));
      return outputs[0]!;
    };
    const launch = launchParts({ script, seedUtxo: toMeshUtxo(seed), datum, applyAuth: auth, minUtxoLovelace });
    let settingsUtxo = await confirmedOutput(await builder.build(launch, { payer: wallet }), datum);

    for (const next of [riskSettingsData(true, domain, first), riskSettingsData(false, domain, rotated)]) {
      const timing = { validFrom: await chainTime(provider), ttlMs: PROPOSE_TTL_MS, applyDelay: 0 };
      const parts = proposeParts({ script, settingsUtxo, datum, newValue: next, proposeAuth: auth, ...timing });
      const { nextApply } = proposalTiming(timing);
      datum = { current, next, nextApply };
      settingsUtxo = await confirmedOutput(await builder.build(parts, { payer: wallet }), datum);
      await waitUntil(provider, nextApply);
      const apply = applyParts({ script, settingsUtxo, datum, applyAuth: auth, validFrom: await chainTime(provider) });
      current = next;
      datum = { current, next: null, nextApply: null };
      settingsUtxo = await confirmedOutput(await builder.build(apply, { payer: wallet }), datum);
    }
    const close = closeParts({ script, settingsUtxo, applyAuth: auth });
    const closed = await signAndSubmit(await builder.build(close, { payer: wallet }));
    await waitForTx(provider, closed, address);
    const body: {
      inputs: { tx_hash: string; output_index: number }[];
      outputs: { amount: { unit: string }[] }[];
    } = await provider.get(`txs/${closed}/utxos`);
    expect(body.inputs).toContainEqual(expect.objectContaining({
      tx_hash: settingsUtxo.input.txHash, output_index: settingsUtxo.input.outputIndex,
    }));
    expect(body.outputs.length).toBeGreaterThan(0);
    expect(body.outputs.flatMap((o) => o.amount).some((a) => a.unit === unit)).toBe(false);
  }, 600_000);
});
