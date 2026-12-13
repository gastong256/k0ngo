# K0NGO

K0NGO is a parametric protection protocol designed for Cardano stake pool operators
whose pools can go an entire epoch without an eligible block-production slot.

Hosting and connectivity bills still come due in an epoch when a pool has no
opportunity to forge a block. A fixed ADA payment for **zero eligible leadership slots**
would help the operator meet those costs. A pool that misses an eligible slot can
also finish the epoch with zero blocks and zero rewards. Such an epoch falls outside
the coverage. The payment is agreed in advance and can differ from the operator's loss.

## Preprod deployment

K0NGO v2 settles on Cardano preprod (network magic 1). The covered pools run on
the separately identified native Conway chain (magic 731001). The release uses
one authorized Ed25519 attestor.

### Epoch 48 policies

Two dedicated test wallets funded and accepted coverage for the two registered
pools before the exclusive cutoff of **13 December 2026 at 15:40:20 UTC**. Each
policy holds 20 test ADA. Each acceptance paid a tagged 3 ADA provider premium
and a tagged 2 ADA service fee. The provider also operates the service address
in this exercise. The buyer is the fixed beneficiary.

| Applied Plutus V3 script | Preprod script address | Policy ID |
| --- | --- | --- |
| Typed Settings | `addr_test1wrlcpc574r4vjleeyye46vhkjmmrqut7jducazvayyss25ch90fpp` | `ff80e29ea8eac97f3921335d32f696f630717e93798e899d21210553` |
| Small pool policy | `addr_test1wr5e9ja74xddhs4paa7vanaehwjygd02h3suvx4jdg38rnc2cywz8` | `e992cbbea99adbc2a1ef7ccecfb9bba44435eabc61c61ab26a2271cf` |
| Large pool policy | `addr_test1wqrk9m4mwtzuvmgnty7mrvxc90pv9ld5akmxr97wrk04fygs63tfj` | `0762eebb72c5c66d13593db1b0d82bc2c2fdb4edb66197ce1d9f5491` |

The operator activated Settings in [transaction 38e2a3faaf94410b2f4de695e73dd1c7a1925ac7ae4d6dadbc9e1b5fed80c5ab](https://preprod.cardanoscan.io/transaction/38e2a3faaf94410b2f4de695e73dd1c7a1925ac7ae4d6dadbc9e1b5fed80c5ab).

| Pool | Funded offer | Acceptance | Acceptance slot |
| --- | --- | --- | ---: |
| Small | [`67e9528c953c248852c74093d07d39bdc104a2c9a115099534d68b9ba4a8c97b`](https://preprod.cardanoscan.io/transaction/67e9528c953c248852c74093d07d39bdc104a2c9a115099534d68b9ba4a8c97b) | [`7186ac195f9054576c52019e89a8eb8c8d5a77b2a392bf1c90625102a98eb4e8`](https://preprod.cardanoscan.io/transaction/7186ac195f9054576c52019e89a8eb8c8d5a77b2a392bf1c90625102a98eb4e8) | 141,490,808 |
| Large | [`1872c0737513ac87cffad8e6bf0c5684d30d63890b1e0b75fcbfe6a265ecc0d4`](https://preprod.cardanoscan.io/transaction/1872c0737513ac87cffad8e6bf0c5684d30d63890b1e0b75fcbfe6a265ecc0d4) | [`62f187a58b172988cf0bdf83405a7dd7ce040b8a026dce29a5542026d2c3daec`](https://preprod.cardanoscan.io/transaction/62f187a58b172988cf0bdf83405a7dd7ce040b8a026dce29a5542026d2c3daec) | 141,490,944 |

The covered-chain scan checked every one of the 600 slots in epoch 48 for each
purchased policy. The small pool had **0** eligible slots and the large pool
had **126**. Both lists matched the native Haskell leadership schedules. The
covered-chain transaction at slot 27,662 carried the entropy from preprod block
5,524,836. Run `just test-evidence` after `just build` to replay the two proof
bundles, match the purchased policies and verify the native block's metadata.
[Public proof bundles and measured schedules](evidence/fixture/preprod-48) · [Preprod entropy block](https://preprod.cardanoscan.io/block/b58c4244a645e5d211b22c6790623a0ef68dd11fd770ab6fffe2afd102402a0b)

The claim interval ends on **14 December 2026 at 15:43:32 UTC**. Certification
requires 2,160 linked preprod successors after the designated entropy block.
The authorized event certificate, public payout and expiry remain pending. [Release parameters](deployment/preprod/release.json) ·
[Release pins](deployment/preprod/pins.json) · [Public policy catalog](deployment/preprod/catalog.json) ·
[Epoch and cutoff](deployment/preprod/pilot.json)

After `just build`, run `node scripts/verify_preprod_pilot.mjs` to verify the
five canonical transactions through public Koios. It checks the actual script
witnesses, signatures, policy NFTs, validity bounds and attributed payments.

### Reference script publication

An earlier release on a different covered-chain reset published both scripts
as CIP-33 references. These outputs can be checked independently.

| Applied Plutus V3 script | Script address on preprod | Policy ID |
| --- | --- | --- |
| K0NGO v2 mint and spend, reference output 0 | `addr_test1wz4zu82hwd2n6yl5ekd26fk0ldf6wyf0dek6yhlpyvpgfxqsr9xhc` | `aa2e1d5773553d13f4cd9aad26cffb53a7112f6e6da25fe123028498` |
| ContractsLibrary typed Settings, reference output 1 | `addr_test1wpwsg5huwfr9a3gkpl0a2rdqxj35hcg8m46a9hkpq8yftdc7ra6w9` | `5d0452fc72465ec5160fdfd50da034a34be107dd75d2dec101c895b7` |

Transaction `9abb6437c2684b387c366bbafe18d328da486f8404afe7b88f1fb8723e2bcfce` published both CIP-33 references in block 5,524,703,
slot 141490241. The reference outputs sit at the publisher’s key address.
The table lists the addresses derived from the scripts themselves. Each
funded policy has its own provider seed and script instance.
[Preprod transaction](https://preprod.cardanoscan.io/transaction/9abb6437c2684b387c366bbafe18d328da486f8404afe7b88f1fb8723e2bcfce) ·
[Reference outputs and seed](deployment/preprod/references.json) ·
[Reference publication parameters](deployment/preprod/references/release.json) · [Reference publication pins](deployment/preprod/references/pins.json)

The authorized provider launched the typed Settings NFT in transaction
`c9ebfc1d169cd2cefad6750675a89ffc25226c0cbfb0aa94730700502452bb8c`, output 0, with 4 ADA. Preprod recorded a successful script
verdict at slot 141490296. The datum binds the release and its public attestor key.
[Settings activation](https://preprod.cardanoscan.io/transaction/c9ebfc1d169cd2cefad6750675a89ffc25226c0cbfb0aa94730700502452bb8c)

To reproduce the check, run `just build` and then
`node scripts/verify_preprod_deployment.mjs`. The verifier compares the
applied blueprint and library script bytes with the public transaction CBOR.
It checks block membership and both current unspent references using Koios.

## Project status

The v1 Aiken contract and MeshJS CLI support funded offers, acceptance,
cancellation, claim and expiry. Yaci confirmed two prospective purchases with
20 ADA reserved per policy and a 3 ADA / 2 ADA premium split. The complete
native scans found zero and 112 eligible slots in the covered epoch. A separate
synthetic certificate test paid the full 20 ADA after Settings was paused and
the ledger rejected a duplicate claim. A genuine v1 certificate requires a
timely acceptance on canonical preprod and 2,160 successor blocks after the
entropy block. That run ended before a v1 certificate or a confirmed expiry.
[Financial integration and CLI](off-chain/README.md) · [Native evidence commands](docs/evidence.md#local-evidence-commands) · [Gate R](docs/praos-feasibility.md) · [Contract checks](spec/invariants.md#v1-verification)

The v2 integration confirmed a full financial lifecycle on an identified
Yaci reset. Both purchases preceded the future preprod entropy block. The
controlled Conway pools had 0 and 124 eligible slots in epoch 5. Each 600-slot
scan matched the Haskell schedule. After six linked preprod successors, the
attestor certified both results. With Settings paused, Yaci paid the fixed
beneficiary 20 ADA and rejected a duplicate claim. After the 15-minute
claim interval, Yaci returned the positive policy’s 20 ADA to its provider.
The public profile uses 2,160 successors and a 24-hour claim interval.
Its confirmed purchases are listed above.
[Confirmed transactions and timings](evidence/fixture/financial-v2/measurements.json) · [Financial checks and costs](spec/invariants.md#v2-financial-verification) · [Run the financial gate](off-chain/README.md#financial-integration)
[Preprod operator and read-only preflight](docs/preprod-operator.md)

## How a policy would work

1. **Fund an offer.** One capital provider locks the entire fixed payout for one
   pool and epoch. Fees and the ADA needed to meet ledger output minimums are
   budgeted separately.
2. **Accept the offer.** The named buyer pays the premium before the pool's leadership
   schedule becomes predictable. Acceptance fixes the beneficiary, amount, covered
   event, claim window and attestor rules. The controlled Conway profile has a measured cutoff rule.
3. **Verify the epoch.** The operator generates proofs locally with the pool's
   registered verifiable random function (VRF) key. One trusted attestor (1/1)
   authenticates the historical context, including the pool's effective stake, and
   checks the native Praos proof for every slot off-chain. Its signed certificate
   records the result for that pool, epoch and context and binds it to the covered
   and settlement chains. Missing or invalid evidence leaves the event unproven.
4. **Claim the payout.** During the claim window, the on-chain validator checks the
   authorized attestor's signature and matches the certified zero result to the
   policy. It requires the claim transaction to pay the fixed beneficiary in full
   and close the policy so it can settle only once. Other funded policies for the
   same event can reuse the certificate under their own terms.
5. **Recover the reserve.** Once the claim window closes, the capital provider can
   recover the unused reserve of an unclaimed policy.

## Leadership risk and premiums

Cardano weights leadership opportunities by stake. A pool's chance of eligibility
in one slot is `p = 1 - (1 - f)^sigma`, where `f` is the active slot coefficient
and `sigma` is the pool's share of effective active stake. Let `N` be the number
of slots in the epoch and `K` the number the pool is eligible to lead. In an
idealized model with fixed parameters and independent slots, `Pr(K = 0) = (1 - p)^N`.
This estimates risk before the schedule is known. A claim requires evidence from
the actual epoch.
[Cardano Blueprint on forging](https://cardano-scaling.github.io/cardano-blueprint/consensus/forging.html) · [Ouroboros Praos paper](https://eprint.iacr.org/2017/573.pdf)

The pilot quote reserves 20 ADA. At acceptance the 5 ADA premium pays
3 ADA to the provider and 2 ADA to the service address. Whether premiums can
cover payouts, operating costs and the cost of tying up the full reserve
remains an open question. [Reproducible illustrative economics](docs/business.md)

## Development

Aiken compiles the validators in `on-chain/` to Plutus V3. The build writes the
compiled scripts and their parameter schemas to `blueprint/plutus.json`. The MeshJS
transaction library in `off-chain/` bundles this CIP-57 blueprint for use from
TypeScript. A standalone off-chain build accepts a missing blueprint by bundling a
placeholder. The root build generates the blueprint first.

| Tool | Project requirement | Installation |
| --- | --- | --- |
| Aiken | v1.1.24. [Compiler pin](on-chain/aiken.toml) | [Release downloads](https://github.com/aiken-lang/aiken/releases/tag/v1.1.24) |
| Node.js and npm | Node.js 22.12 or newer for the Vite frontend. CI uses 24.19.0. [Package manifest](off-chain/package.json) | [Node.js downloads](https://nodejs.org/en/download) |
| Go and Python | Go 1.26.11+, Python 3.11+ and OpenSSL 3 for the local evidence CLI. [Evidence commands](docs/evidence.md#local-evidence-commands) | [Go](https://go.dev/dl/) · [Python](https://www.python.org/downloads/) |
| `just` | 1.37.0 or newer for the root Justfile's [color constants](https://just.systems/man/en/constants.html) | [Installation packages](https://just.systems/man/en/packages.html) |
| Yaci DevKit | Native npm CLI `@bloxbean/yaci-devkit@0.12.0`. CI runs on Linux x64. [Installation and native tool pins](devnet/README.md#installing-yaci-devkit) | [npm setup](https://devkit.yaci.xyz/getting-started/npm) |

Run these commands from the repository root.

```bash
just build
just test
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

Plain `just test` can skip integration if Yaci is missing. The strict command
builds the blueprint, runs the on-chain and off-chain suites, then starts its own
temporary devnet. It waits for the node, indexer and faucet, runs the integration
checks and tears down the devnet on exit. Stop any persistent devnet first.
The live financial test also starts its own covered native chain and reads
preprod for entropy. See the [integration runbook](docs/engineering/INTEGRATION.md)
for prerequisites, test coverage and measurement commands.
After building, use
`CARDANO_INIT_REQUIRE_DEVNET=1 just test-integration` for the integration phase alone.

Component targets include `just build-on-chain`, `just test-on-chain`,
`just build-off-chain` and `just test-off-chain`. Use `just -f off-chain/Justfile --list`
to list that component's recipes. `just clean` removes build artifacts, stops the
devnet and clears its connection settings.

### Preprod browser app

Copy `.env.example` to `.env.local`. Set a server-side preprod provider key and
`K0NGO_PREPROD_CONFIG` to the absolute path of the official preprod node config.
Run **`just frontend`** and open **http://127.0.0.1:4173**. The app loads the
public release and checks Settings on chain. Browsing works without a wallet.
Open **All policies**, select an epoch 48 policy and expand **Confirmed
transactions** to see its funding, acceptance and fees. Signing requires a
funded preprod CIP-30 wallet and approval in its extension. New offers also
require the registered pool’s covered-node connection.
[Configuration and demo steps](docs/frontend.md) · [Official preprod config](https://book.world.dev.cardano.org/environments/preprod/config.json)

### Networks and credentials

For manual work, `just -f devnet/Justfile dev` starts a persistent local node and
Yaci Store indexer and writes their public connection settings to the tracked root
`.env`. The policy CLI requires an explicit `--network yaci` or `--network preprod`
and a matching release file. It uses the configured connection and checks the
settlement ledger's identity and clock. Each policy separately identifies its covered
chain. Programmatic submission uses a dedicated wallet file selected through
`K0NGO_TEST_WALLET`. [Policy CLI connections and keys](off-chain/README.md)

The scaffold's example Settings commands use `MNEMONIC` and default to
`preview` when using a public provider. Demeter credentials may be supplied
through the environment or the ignored `off-chain/.env.local` file.
[Off-chain configuration template](off-chain/.env.example)

### Policy binding and Settings

The project blueprint exposes mint and spend under `k0ngo.policy` for v1 and
`k0ngo_v2.policy` for v2. Each pair uses one script parameterized by
deployment and provider seed. The
Mesh package checks the template pin and derives the instance policy ID, token
unit and enterprise address. [Mesh binding](off-chain/src/contract.ts)

Issue and Accept read the dedicated ContractsLibrary Settings NFT. Active
policies retain their attestor and beneficiary through pause, rotation and
closure. The strict devnet test uses the separately supplied library script
to launch, pause and rotate a disposable v1 Settings instance. ContractsLibrary
is beta and unaudited. [Settings test](off-chain/src/contract.integration.test.ts) · [ContractsLibrary](https://github.com/input-output-hk/contracts-library)

The scaffold's `settings-init`, `pause` and `unpause` CLI recipes still operate
its standalone pause-only example. Its reader checks the flag's exact shape.
K0NGO admission requires the applicable deployment
ID and attestor key in Settings. The original gift-card design is retained for
scaffold provenance. [V1 Settings ABI](spec/interfaces.md#authority-settings-and-chain-identity) · [Original example](spec/giftcard.md)

## Developer

Gastón Gonzalez is the solo developer of K0NGO. [GitHub profile](https://github.com/gastong256)
