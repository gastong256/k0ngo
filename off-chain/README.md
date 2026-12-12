# K0NGO policy transactions

From the root run `just build`. From `off-chain/`, use the v1 preprod policy CLI with a
public release, a policy file and the complete funding address.

```sh
npm run policy -- offer --network preprod --release preprod.json --policy policy.json --payer "$PROVIDER" --out offer.cbor
npm run policy -- accept --network preprod --release preprod.json --policy policy.json --payer "$BUYER" --submit
npm run policy -- cancel --network preprod --release preprod.json --policy policy.json --payer "$PROVIDER" --submit
npm run policy -- claim --network preprod --release preprod.json --policy policy.json --payer "$SPONSOR" --certificate event.json --submit
npm run policy -- expire --network preprod --release preprod.json --policy policy.json --payer "$SPONSOR" --submit
```

Each command builds a new unsigned transaction and prints the deployment,
policy ID, slot interval, fee, outputs and available payer balance in lovelace.
An unavailable balance is `null`. `--out` writes unsigned CBOR to a fresh file.
`--submit` signs, submits and waits for indexed block membership and output
confirmation. Use one terminal action per policy. A stale locator requires
reading the current state to see which transaction consumed it.

**Release file.** Install the release through the operator's trusted channel.
Its fields are `settlement`, `deployment`, `deploymentId`, `templateHash` and
`settings`. V1 requires settlement `{"name":"preprod"}`. The `deployment`
object has the evidence policy's public shape. Settings contains
`seedUtxo: {txHash, outputIndex}`, `authKeyHash` and `applyDelay` in milliseconds.
The client re-derives both the domain and the dedicated typed Settings script.
[Example deployment fields](../evidence/fixture/pipeline/small/policy.json)

**Policy file.** Supply `seed: {txHash, outputIndex}` and `quote`. The quote
contains `provider`, `buyer`, `beneficiary`, `pool`, `epoch`, `quoteUntilMs` and
`attestorKey`. Each payee has a payment key hash and either `stake: null` or
`stake: {"kind":"key"|"script","hash":"…"}`. Use decimal strings for slots,
epoch and POSIX milliseconds. Supply raw lowercase hex for hashes and keys.
The seed selects a live UTxO at the provider's address. A Claim takes the
unchanged public `{event, signature}` file from the evidence pipeline.
[Quote, event and time encoding](../spec/interfaces.md)

**Connections and keys.** The CLI reads the root `.env` and the ignored
`off-chain/.env.local`. Yaci needs both loopback `INDEXER_URL` and
`YACI_ADMIN_URL`. Preprod uses the configured Blockfrost-compatible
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

## V2 release files

The package exports the v2 wire codecs, time windows and release checks.
`checkManifestV2` takes the decoded manifest and independently installed
operator pins. `checkSettlementV2` compares the authenticated provider
observation with the deployment. `verifyReleaseV2` also requires the matching
v2 template in the project blueprint. A v1 template or contradictory manifest
stops admission before policy funding or Settings signing. Given the verified
deployment, provider seed and independently installed template hash,
`derivePolicyV2` returns the applied script, policy ID, token unit and
testnet enterprise address. The transaction CLI currently builds v1 policies.
[Manifest fields and chain observations](../spec/interfaces.md#release-and-provider-admission)

## Financial integration

Place node 11.0.1 and CLI 11.0.0.0 from the pinned release on PATH. Run
`CARDANO_INIT_REQUIRE_DEVNET=1 just test` from the root. The task owns one Yaci
settlement ledger. Its financial suite also starts a fresh
`k0ngo-native-conway` covered chain, with separate spending, attestation and
pool keys. Set `K0NGO_FINANCIAL_ARTIFACTS` to retain public run files at a
chosen destination. Each run gets its own subdirectory. For a local replay of
the same draw, `K0NGO_RETAIN_NATIVE_TEST_STATE=1` retains the operator-only
native DB and disposable keys under the ignored `evidence/build/` tree.

The archived v1 run used a preprod genesis and Yaci settlement. Release
admission now rejects that pairing. The local financial suite requires new
v2 deployment data and builders to exercise the same assertions.

The prospective test fixes epoch 5 and both registered pools before reading
any schedule. The public preprod entropy block is committed on the native
chain in epoch 3. The same 600-slot proof for each pool must agree with the
Haskell schedule. The default test reader translates real Koios genesis,
block and era responses for the existing evidence verifier. An operator can
provide a full Blockfrost-compatible `K0NGO_PREPROD_URL`. Issuance requires
the indexed purchase on canonical preprod, its ancestry to the entropy block
and 2,160 successors. A purchase confined to Yaci leaves this gate open even
when the same pool's complete native scan verifies zero. The ledger's expiry
branch opens 48 hours after epoch end. The default
short run prepares an unsigned future expiry. To observe expiry on the same
live ledger, choose a finite wait before starting (for example
`K0NGO_EXPIRY_WAIT_SECONDS=174000`). The gate requires actual confirmed
transactions for both terminal outcomes to pass. A separate disposable
deployment supplies synthetic certificates for the negative financial tests
and their successful control. [Public preprod history](https://preprod.koios.rest/)
· [Evidence and trust model](../docs/evidence.md)

To repeat just the synthetic controls and balance check, run
`just -f devnet/Justfile test-financial-controls` after a root build. This
uses the same ephemeral Yaci lifecycle and creates fresh spending wallets.

The archived Yaci release has two timely epoch-5 purchases. Their native
proof bundles replay at K=0 and K=112. The observed preprod anchor had six
successors at verification, and both acceptances were confined to Yaci.
`just test-evidence` replays both schedules and the native metadata block.
[Measured transactions and outcomes](../evidence/fixture/financial/measurements.json) · [Archived test release](../evidence/fixture/financial/release.json)
