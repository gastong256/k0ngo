# K0NGO

K0NGO is a parametric protection protocol designed for Cardano stake pool operators
whose pools can go an entire epoch without an eligible block-production slot.

Hosting and connectivity bills still come due in an epoch when a pool has no
opportunity to forge a block. A fixed ADA payment for **zero eligible leadership slots**
would help the operator meet those costs. A pool that misses an eligible slot can
also finish the epoch with zero blocks and zero rewards. Such an epoch falls outside
the coverage. The payment is agreed in advance and can differ from the operator's loss.

## Project status

A native Conway experiment verified zero and 124 eligible slots for two pools in
the same 600-slot epoch. The v1 interfaces now fix the policy transitions,
quote, purchase cutoff and signed event bytes. Coverage validators, prospective
purchase and preprod deployment remain pending. The gift-card and Settings example supplies the
application scaffold. [Native evidence and reproduction](docs/praos-feasibility.md) · [V1 interface contract](spec/interfaces.md)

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

The v1 test quote reserves 20 ADA. At acceptance the 5 ADA premium pays
3 ADA to the provider and 2 ADA to the service address. Whether premiums can
cover payouts, operating costs and the cost of tying up the full reserve
remains an open question.

## Development

Aiken compiles the validators in `on-chain/` to Plutus V3. The build writes the
compiled scripts and their parameter schemas to `blueprint/plutus.json`. The MeshJS
transaction library in `off-chain/` bundles this CIP-57 blueprint for use from
TypeScript. A standalone off-chain build accepts a missing blueprint by bundling a
placeholder. The root build generates the blueprint first.

| Tool | Project requirement | Installation |
| --- | --- | --- |
| Aiken | v1.1.24. [Compiler pin](on-chain/aiken.toml) | [Release downloads](https://github.com/aiken-lang/aiken/releases/tag/v1.1.24) |
| Node.js and npm | Node.js 22 or newer. [Package manifest](off-chain/package.json) | [Node.js downloads](https://nodejs.org/en/download) |
| Go and Python | Go 1.26.11+ for the evidence build and Python 3.11+ for replay. [Evidence commands](docs/praos-feasibility.md#reproduce) | [Go](https://go.dev/dl/) · [Python](https://www.python.org/downloads/) |
| `just` | 1.37.0 or newer for the root Justfile's [color constants](https://just.systems/man/en/constants.html) | [Installation packages](https://just.systems/man/en/packages.html) |
| Yaci DevKit | Native npm CLI `@bloxbean/yaci-devkit` 0.12.x for integration on Linux x64 or macOS arm64. [Scaffold requirement](https://github.com/input-output-hk/cardano-init/blob/v0.6.1/registry/tools/yaci.toml) | [npm setup](https://devkit.yaci.xyz/getting-started/npm) |

Run these commands from the repository root.

```bash
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

Plain `just test` can skip integration if Yaci is missing. The strict command
builds the blueprint, runs the on-chain and off-chain suites, then starts its own
temporary devnet. It waits for the node, indexer and faucet, runs the integration
checks and tears down the devnet on exit. Stop any persistent devnet first.
After building, use
`CARDANO_INIT_REQUIRE_DEVNET=1 just test-integration` for the integration phase alone.

Component targets include `just build-on-chain`, `just test-on-chain`,
`just build-off-chain` and `just test-off-chain`. Use `just -f off-chain/Justfile --list`
to list that component's recipes. `just clean` removes build artifacts, stops the
devnet and clears its connection settings.

### Networks and credentials

For manual work, `just -f devnet/Justfile dev` starts a persistent local node and
Yaci Store indexer and writes their public connection settings to the tracked root
`.env`. A nonblank `INDEXER_URL` selects the local MeshJS `YaciProvider`. With
`INDEXER_URL` blank or absent, the CLI uses Demeter's Blockfrost-compatible API for
`CARDANO_NETWORK`. The scaffold's public-network default is `preview`. The pilot
targets `preprod` for settlement. Each policy separately identifies the chain
whose leadership slots it covers.

Signing requires a test wallet `MNEMONIC` in either mode. Demeter also requires a
network-specific `DEMETER_API_KEY`. Supply credentials through the process environment
or the ignored `off-chain/.env.local` file. Existing environment variables take
precedence. [Off-chain configuration template](off-chain/.env.example)

### Generated gift-card and Settings example

The gift card locks ADA and mints a token. Redemption burns the token and reads a
ContractsLibrary Settings reference input. The `pause_protocol` flag blocks redemption
while set. The Settings validator ships precompiled in `@contracts-library/meshjs`,
outside the project blueprint. ContractsLibrary is beta and unaudited.
[ContractsLibrary](https://github.com/input-output-hk/contracts-library)

On the persistent devnet, use `just -f off-chain/Justfile` followed by the recipe
and its arguments. Run `settings-init` to save the deployment in `off-chain/settings.json`,
then `create <name> <lovelace>` to lock a gift. The Settings owner can call `pause`
and `unpause`. Use the transaction hash returned by `create` in
`redeem <create-tx-hash>` to release the gift. [Off-chain recipes](off-chain/Justfile)

## Developer

Gastón Gonzalez is the solo developer of K0NGO. [GitHub profile](https://github.com/gastong256)
