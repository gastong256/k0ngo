# K0NGO policy transactions

Run `just build` in the root. In `off-chain/`, identify the settlement network,
operator-installed v2 pins, public release, policy and full payer address.
For a local deployment use `--network yaci`. For the public pilot use
`--network preprod` and its independently installed release and pins.

```bash
release_args=(--network yaci --release release.json --pins release-pins.json --policy policy.json)
npm run policy -- offer "${release_args[@]}" --payer "$PROVIDER" --out offer.cbor
npm run policy -- accept "${release_args[@]}" --payer "$BUYER" --submit
npm run policy -- cancel "${release_args[@]}" --payer "$PROVIDER" --submit
npm run policy -- claim "${release_args[@]}" --payer "$SPONSOR" --certificate certificate.json --submit
npm run policy -- expire "${release_args[@]}" --payer "$SPONSOR" --submit
```

Each command builds a new unsigned transaction and prints the deployment,
policy ID, slot interval, fee, outputs and available payer balance in lovelace.
An unavailable balance is `null`. `--out` writes unsigned CBOR to a fresh file.
`--submit` signs, submits and waits for indexed block membership and output
confirmation. Use one terminal action per policy. A stale locator requires
reading the current state to see which transaction consumed it.

**Release files.** The v2 manifest contains `deployment`, `deploymentId`,
`settlement` and `settings`. Install the profile, deployment ID, template hash
and attestor key from the release operator in a separate pins file. Use the
original local Shelley genesis file through `K0NGO_YACI_GENESIS` or the
pinned preprod node configuration through `K0NGO_PREPROD_CONFIG`. The CLI
checks the blueprint, full deployment, dedicated Settings script and live
settlement history before building. V1 commands for issued preprod policies
take their original release file and omit `--pins`.
[Release schema](../spec/interfaces.md#release-and-provider-admission)

**Policy file.** Supply `seed: {txHash, outputIndex}` and `quote`. The quote
contains `provider`, `buyer`, `beneficiary`, `pool`, `epoch`, `quoteUntilMs` and
`attestorKey`. Each payee has a payment key hash and either `stake: null` or
`stake: {"kind":"key"|"script","hash":"…"}`. Use decimal strings for slots,
epoch and POSIX milliseconds. Supply raw lowercase hex for hashes and keys.
The seed selects a live UTxO at the provider's address. A Claim takes the
unchanged public `{event, signature}` file from the evidence pipeline.
[Quote, event and time encoding](../spec/interfaces.md)

**Connections and keys.** The CLI reads the root `.env` and the ignored
`off-chain/.env.local`. Yaci uses loopback `INDEXER_URL`, `YACI_ADMIN_URL` and `OGMIOS_URL` on the same ledger. Preprod uses the configured Blockfrost-compatible
`INDEXER_URL` or a private `K0NGO_PREPROD_PROJECT_ID` or `DEMETER_API_KEY`.
The CLI authenticates the selected checkpoint and clock on that connection.
For offers, set `K0NGO_COVERED_NODE` to the controlled node directory and
`K0NGO_COVERED_BOOT_SLOT` to the retained boot header's slot. Put the pinned
node release's CLI on PATH. The public `evidence/registration.py` command
reads the current registration and validated immutable history. A separately
installed copy can be selected with `K0NGO_REGISTRATION_CLI`.

For programmatic submission only, point `K0NGO_TEST_WALLET` at an owner-only
file (mode 0600) in an ignored directory. Its schema is
`{"purpose":"k0ngo-test-only","words":[…]}` with a dedicated test wallet's
15 or 24 words. Keep this file separate from the release, evidence, attestor
and pool VRF keys. The package root exports `PolicyTransactions`, `makePolicy`,
and the public file parsers. A prepared transaction exposes unsigned body
data, a wallet-signing method, submission, and confirmation. Browser callers
supply their own wallet and an operator-backed registration reader for offers.
[Mesh transaction API](https://meshjs.dev/apis/txbuilder)

## Reusable builders

`await PolicyTransactions.forV2(provider, manifest, pins, sources, registration)`
returns an admitted client. Use `client.makePolicy(seed, quote)` and
`buildOffer`, `buildAccept`, `buildCancel`, `buildClaim` or `buildExpiry`.
Each returns a detached unsigned body and separate `sign`, `submit` and
`confirm` operations. Signing verifies the wallet, funding inputs, checkpoint
and validity interval. Confirmation checks canonical block membership, fees,
and every output. A browser can supply public genesis and era readers through
`SettlementSourcesV2`. Node operators can use `nodeSettlementSources` from
`k0ngo-off-chain/node`. Use one provider instance per ledger.

## Financial integration

Put the pinned node 11.0.1 and CLI 11.0.0.0 on PATH. Run
`CARDANO_INIT_REQUIRE_DEVNET=1 just test` from the root. The task provisions
its own Yaci settlement ledger, local node genesis path and Ogmios connection.
The evidence operator reads the bundled preprod node configuration and public
Koios history. The prospective case budgets 28 minutes. Set
`K0NGO_FINANCIAL_ARTIFACTS` to retain the public receipts, native proof
bundles, winning-slot lists and certificates. Each run creates fresh wallets,
a dedicated attestor key and a new controlled native genesis.

The suite commits to both registered pools in future epoch 5 before reading
any schedule. The observer checks each confirmed Yaci purchase before cutoff.
The producer includes the selected future preprod header hash in native epoch
3. Both complete 600-slot scans must agree with the independent Haskell CLI.
Issuance rechecks both histories and six linked preprod successors. The suite
requires a full confirmed zero payout and a confirmed positive reserve return
after the 15-minute claim window. A missed anchor or a draw without the
required outcomes leaves the run incomplete. A separate deployment exercises
the ledger's financial controls with explicitly synthetic facts.
[Evidence operator](../docs/evidence.md#v2-operator-setup)

To repeat just the synthetic controls and balance check, run
`just -f devnet/Justfile test-financial-controls` after a root build. This
uses the same ephemeral Yaci lifecycle and creates fresh spending wallets.

The measured v2 archive contains the release and operator pins, the raw Yaci
genesis, the native inclusion block, both signed proof bundles, the independent
Haskell slot lists and per-policy receipt and balance records. To replay a
schedule after `just build-evidence`, run the following from the root with
`pool=small` or `pool=large`.

```sh
pool=small
case_dir="evidence/fixture/financial-v2/$pool"
pin=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["contextSha256"])' "$case_dir/pins.json")
evidence/build/praos verify "$case_dir/context.json" "$pin" "$case_dir/proofs.slots"
```

[Confirmed v2 measurements](../evidence/fixture/financial-v2/measurements.json) · [Release manifest](../evidence/fixture/financial-v2/release.json)

The archived v1 Yaci release has two timely epoch-5 purchases. Their native
proof bundles replay at K=0 and K=112. The observed preprod anchor had six
successors at verification, and both acceptances were confined to Yaci.
`just test-evidence` replays both schedules and the native metadata block.
[Measured transactions and outcomes](../evidence/fixture/financial/measurements.json) · [Archived test release](../evidence/fixture/financial/release.json)
