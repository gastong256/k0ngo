# Recoverable preprod operator

The operator runs a single prospective profile 2 draw. The covered chain is a
new, pinned instance of `k0ngo-native-conway` with magic 731001. Both policies
settle on preprod with magic 1. The pilot reserves 20 ADA per policy, pays a
5 ADA premium on acceptance, and uses the original Ed25519 attestor. Each
authorization requires 2,160 linked preprod successors of the selected entropy
block. The claim window is 24 hours from the end of the covered epoch.
[Protocol interfaces](../spec/interfaces.md#v2-deployment-profiles) ·
[Native evidence](evidence.md#v2-evidence-boundary)

## Build and run the read-only preflight

Build the pinned checkout with `just build`. The operator uses the resulting
blueprint, compiled Mesh CLI and native verifier. It also needs Linux, Python
3.11+, Node.js 22+, OpenSSL 3, and the pinned cardano-node 11.0.1 and cardano-cli
11.0.0.0 on PATH. Obtain the canonical preprod node configuration and install
it at an absolute path. Pass private files by path. Only fund the dedicated
test-only wallets with faucet ADA. Use the first account and address of each
wallet, with separate spendable ADA inputs and single-asset collateral options.

```sh
export K0NGO_PREPROD_CONFIG=/private/k0ngo/preprod-config.json
export K0NGO_PREPROD_ENV_FILE=/private/k0ngo/preprod.env
export K0NGO_PROVIDER_WALLET=/private/k0ngo/wallet-provider.json
export K0NGO_BUYER_WALLET=/private/k0ngo/wallet-buyer.json
export K0NGO_ATTESTOR_KEY=/private/k0ngo/attestor.pem
python3 -B scripts/k0ngo_preprod.py preflight --epoch 32
```

The credential file is owner-only and contains one `DEMETER_API_KEY` assignment
with a JSON string value. The wallet files are owner-only JSON with purpose
`k0ngo-test-only` and a `words` array of 15 or 24 mnemonic words. The attestor
file is an owner-only Ed25519 PEM. A wrapper that provides `DEMETER_API_KEY`
directly can omit `K0NGO_PREPROD_ENV_FILE`. Publish only the public node
configuration, public addresses and explicit release data. Python sends the
credential to the fixed Demeter preprod history origin as `project_id`.
Mesh uses the preprod credential hostname. The operator consumes the wrapper
settings before reading the journal and checks the recorded build hashes before
running its deployment codec. Local tools receive only the executable search
path. Mesh and authenticated evidence operations receive their own provider
credentials, and the operator supplies wallet and attestor paths by role and
operation. Keep these settings out of Yaci
test environments and browser configuration. [Demeter authentication](https://demeter.run/docs/blockfrost)

The setup wrapper can run `preflight` with only its `K0NGO_TEST_WALLET`
locator. Given `wallet-provider.json` or `wallet-buyer.json` alongside
`K0NGO_PREPROD_CONFIG`, preflight checks both dedicated files in that
directory. Supply both role variables for other layouts and for `init`.
Once initialized, journal commands use the recorded wallet paths and check
any explicit role paths supplied by the runner.

Preflight checks the canonical checkpoint, current tip and one predecessor
link. It corroborates both wallet roles and their funding, and locally
evaluates an unsigned typed Settings launch against live protocol parameters.
The timing projection is updated from the supplied `--as-of` or the current
clock. Its `--deadline` is a reporting bound. It cannot affect validity,
finality or the drawing rule.

Retain the source revision with preflight output and deployment artifacts.
`git rev-parse HEAD` identifies the checkout and `git status --porcelain`
verifies tracked source cleanliness. The journal records the build hashes
and deployment pins used for actual operations. Use the confirmed Settings
transaction receipt to corroborate the configured NFT and the public manifest
before wiring the frontend. The preflight preview and its balance report
are read-only checks. [Frontend release configuration](frontend.md#server-configuration)

## Start one prospective draw

Use the clean, built operator checkout for every command. Keep writable
state and keys outside the checkout. For the V3 runner, the built worktree
is `.local/preprod/v3-operator` and the private journal is
`.local/preprod/v3-demo/journal.json` in the primary repository. Keep that
worktree at its original revision. Set `K0NGO_OPERATOR_ROOT` to its absolute
path when using the runner. Record and retain the original public manifest
and pins from the journal for later independently configured clients.

From the built checkout, create an owner-only state directory. In a dedicated
terminal run the native producer and let it own its child processes.
The native path must be new.

```sh
umask 077
state=/absolute/path/to/private/scenario
mkdir -p "$state"
python3 -B scripts/k0ngo_preprod.py native --native "$state/native" --epoch 32
```

In a second terminal, wait for `native/precommit.json`. Initialize before
the purchase target and invoke `advance` at the reported
`next_check_utc`. Retain each result with a distinct path if recording the
operation's chronology.

```sh
python3 -B scripts/k0ngo_preprod.py init --native "$state/native" --journal "$state/journal.json"
python3 -B scripts/k0ngo_preprod.py advance --journal "$state/journal.json" --result "$state/startup.json"
```

`init` authenticates the wallets and preprod, captures the boot point, epoch
and two registered pools, and records the Settings seed, release, limits,
revision and runtime hashes. `advance` then builds and confirms the typed
Settings launch, provider offers, and buyer acceptances. The demo assigns the
buyer as beneficiary and uses the provider wallet as the fixed service fee
address. Each principal still has its separate ledger receipt. Settings uses the observed tip as its lower bound and allows ten minutes from
the current slot for inclusion. Immediately before sending, the operator requires
more than 90 seconds remaining for Settings or 30 seconds for a policy action.
The protocol purchase and claim deadlines still bound each signed transaction.
The operator fixes each offer's seed before signing. Supply `--cancel-control` to `init` to include a separate
unaccepted offer and return before the two purchases. The 250 tADA gross
ceiling counts committed outputs, fees and collateral at risk. Returned ADA
does not replenish it. Use `--preserve-utxo TXID#INDEX` at initialization to reserve a seed published
for a different deployment. The operator excludes that seed from quotes and stops
before any send that would use it for funding or collateral.
The two roles and the journal are locked during every
public operation.

For cutoff `T`, have both purchases confirmed by `T−5 min`. The protocol
still enforces the exclusive cutoff `T`. At `T+1 s` the operator starts
looking for the first qualifying preprod block. Covered E−2 runs from
`T+12 s` through `T+72 s`, exclusive. Target native submission by `T+60 s`.
The candidate freezes at `T+120 s`. The covered epoch runs from
`T+132 s` through `T+192 s`, exclusive. Keep the native and advance
commands running through capture. The producer stops when the immutable
point has reached at least epoch slot 70. The peerless reader holds that
point for the two freezes and the independent Haskell schedule check. Native
collection needs prompt wakeups during E−2. Each advance returns without
waiting for hours of preprod depth. [Measured timing budget](praos-feasibility.md#settlement-profiles-and-time-budget)

## Enable the worker and reconcile

After native collection stops and `advance` completes the capture attempt, enable
the worker against the pinned checkout. Preserve the native DB, private journal,
frozen context, proofs and all partial results. Keep the dedicated wallets
exclusive to this scenario during the worker's lifetime.

```sh
python3 -B scripts/k0ngo_preprod.py enable-worker --journal "$state/journal.json"
python3 -B scripts/k0ngo_preprod.py tick --journal "$state/journal.json" --result "$state/tick.json"
```

The worker rechecks the release, revision and build pins. It attests against
the original selected anchor and timely canonical purchase after verifying
the required linked preprod depth. Each claim uses the original beneficiary
and a verified zero certificate. The worker waits for a canonical preprod
tip at or after the original expiry before returning an unclaimed reserve.
A partial purchase or inconclusive capture keeps its original obligation,
and any available zero proof remains eligible for certification. Only a
confirmed zero claim and confirmed positive expiry yield `COMPLETE`.
A second draw needs separate authorization.

Every public transaction uses a persisted signed body with its deterministic
ID, validity bounds, inputs and expected outputs. The journal records a
submission attempt before the transport can send it. Acknowledgement is
followed by canonical block membership, ledger verdict, fee, bounds and
output checks. A never-sent body can be retired when its validity margin
elapses. A possibly sent body is retained even past its upper bound.
`UNCERTAIN_TX` requires reconciliation of that ID and its inputs. If the ID
becomes indexed, the next tick can verify it. A retry can send only the
identical body, with verified inputs and time remaining, up to three
attempts. The worker does not replace an unresolved submission, select a
different anchor or create a different obligation.

Allow roughly 18 hours for depth planning, driven by observed blocks. Budget
an additional 15 minutes for certification and an hour each for confirmation
of claim and expiry. The exact first expiry is `T+24 h+192 s`. Keep accepted
obligations through that time regardless of any release deadline. A dry run
provides build and read evidence only.

## Local checks

`just test-preprod-operator` runs disposable-journal fault injection. The
off-chain suite round-trips signed CBOR with a fictional input and verifies
the confirmation contract. `just test-evidence` exercises the native
verifier and history depth boundaries against fixtures. Use actual
preprod receipts in the public lifecycle record.
