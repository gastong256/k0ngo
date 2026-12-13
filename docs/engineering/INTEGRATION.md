# Integration and reproduction

Run from a clean checkout on Linux x64 using the [tool versions](../../README.md#development).
The root build produces the CIP-57 blueprint, Mesh bindings, Vite app and Go
verifier. The off-chain recipes use `npm ci` when either npm manifest or the
Node runtime changes. Go compiles with `-mod=readonly`. The Aiken compiler
and dependencies are specified in the committed manifest and lockfile.
Keep the generated blueprint and local wallet or provider credentials out
of Git.

```sh
npm install -g rust-just@1.59.0 @bloxbean/yaci-devkit@0.12.0
export PATH="$PATH:$HOME/.yaci-cli/cardano-node/bin"
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
(cd off-chain && npx --no-install playwright-core install chromium)
just test-frontend
npm --prefix off-chain run test:browser
just frontend
```

Yaci installs its pinned Cardano distribution on first startup. The test
also needs the node and CLI on PATH at the versions and revision listed in
the [devnet guide](../../devnet/README.md#installing-yaci-devkit). Stop any
other Yaci instance before the test. The root recipe owns startup,
faucet readiness and teardown. With no credentials, the prospective test
reads canonical preprod entropy from public Koios. To select Demeter before
the draw, set `K0NGO_TEST_PREPROD_ENV_FILE` to an owner-only credential file
in the [operator format](../preprod-operator.md#build-and-run-the-read-only-preflight).
Only the native test's history reader uses that file. Keep local Yaci
connection variables separate from public settlement credentials.

The checked-in [CI workflow](../../.github/workflows/ci.yml) runs these build
and test gates on Ubuntu 24.04 using public entropy reads without preprod
credentials. Its prospective test requires a genuine zero result. A
precommitted pair can finish with two positive results, or the history
source can miss the inclusion deadline. Preserve that result as a failed
full-lifecycle gate. The deterministic unit and browser suites can still be
run and reported independently.

## What each check establishes

| Requirement | Executed by | Output to inspect |
| --- | --- | --- |
| Template binding, authorization, financial invariants and timing | `just test-on-chain` and Mesh unit tests | Canonical wire vectors, applied policy IDs, transition checks, native script CPU and memory |
| Bounded parsing, authentic context and fail-closed evidence | `just test-evidence` | Native Go, Python history and evidence suites, including malformed and 1 GiB sparse inputs rejected before native scanning |
| Durable preprod operation and ambiguous submission | `just test-preprod-operator` | Disposable journal tests for persisted identity, bounded retry, delayed confirmation, stale inputs and reconciliation after restart |
| In-browser review and submission behavior | `just test-frontend` and `npm --prefix off-chain run test:browser` | Chromium with a fixture wallet, actual Mesh builders and local Scalus evaluation. HTTP checks cover oversized and malformed requests, outage, duplicate sends, expired confirmation and exact outputs |
| Canonical ledger payment and loss recovery | `CARDANO_INIT_REQUIRE_DEVNET=1 just test` | Confirmed Yaci cancellation, stale input refusal, prospective purchase, pause behavior, native payout and expiry with matching recipients and balances |
| Native certificate handoff | Prospective financial test in the strict suite | Complete 600-slot schedules checked against Haskell. The frontend adapter reads the same exported certificates used by the settlement builders, including a cross-policy rejection |
| Preprod provider, deployment and real wallet | [Operator preflight and startup](../preprod-operator.md) and [frontend runbook](../frontend.md) | Verified preprod reads and unsigned Settings evaluation, followed separately by confirmed Settings and policy outputs on preprod and manual CIP-30 consent |
| Business assumptions and sensitivity | `just test-economics` and `just economics --sensitivity` | Illustrative loss, premium, fee and cost model with independent arithmetic tests and prospective input assumptions |

The first standalone Mesh run in `just test` skips the three live cases
before Yaci starts. A verified strict run reaches a second Mesh summary
with the live tests executed. Archive and browser fixtures exercise the
interfaces under controlled inputs. The live test uses profile 1 on Yaci
with six linked preprod entropy successors and a 15-minute claim window.
Real public operation uses profile 2 on preprod with 2,160 successors and
a 24-hour claim window. [Protocol profiles](../../spec/interfaces.md#v2-deployment-profiles)

## Capture measurements

Time each root command with `time`. To retain local financial records,
set `K0NGO_FINANCIAL_ARTIFACTS` to an empty absolute directory outside the
tracked tree before starting the strict suite. The prospective
`verifications.json` includes proof bytes, proof generation, verification
and Haskell reference times for each pool. Confirmed transaction records
give the signed CBOR byte count, execution units, assessed fee, validity
and attributed outputs. The blueprint lists compiled templates. Its three
v2 entries share the same 9,139-byte unapplied program, whose applied
instance appears as a script witness in policy transactions.

Report hardware and tool versions alongside wall times and distinguish
compile time, evidence processing and confirmation waits. The short native
run covers 600 slots per pool. Public-epoch generation and verification
performance has not been measured. Yaci fees and budgets describe the
balanced transactions seen by that ledger. Confirm public release limits
using the actual preprod parameters and transaction preview.
[Existing native measurements](../evidence.md#measured-v2-runs)

### Representative local measurements

On an Intel Core i5-12600K under Linux x86-64, the warmed root build took
14.6 seconds and the frontend build, API and Chromium suite took 26.7
seconds. The fresh npm install took 5.4 seconds with an existing download
cache. The full strict suite took 36.1 minutes including the local claim
window and the legacy Settings proposal waits. The native run verified all
600 slots for each pool in epoch 5. Proof
generation took 0.115–0.117 seconds per pool, verification 0.108–0.110
seconds, and the independent Haskell query about 0.163 seconds. Each proof
bundle was 52,840 bytes. These per-invocation times exclude the epoch,
depth and settlement waits.

The two applied policy scripts were 9,526 bytes each. Representative
confirmed Yaci transactions used the following signed sizes and evaluated
budgets.

| Yaci operation | Signed bytes | Memory units | CPU steps | Fee (lovelace) |
| --- | ---: | ---: | ---: | ---: |
| Fund | 10,515 | 829,824 | 315,271,928 | 688,653 |
| Accept | 10,740 | 1,209,929 | 467,579,533 | 731,467 |
| Cancel | 10,171 | 601,844 | 208,304,690 | 652,651 |
| Claim with native certificate | 10,520 | 1,381,498 | 581,283,804 | 739,884 |
| Expire | 10,136 | 812,091 | 281,593,236 | 668,526 |
