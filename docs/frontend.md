# Preprod browser app

From the repository root, run `just frontend` and open
`http://127.0.0.1:4173` in a browser with a CIP-30 wallet. The command builds
the central CIP-57 blueprint, Mesh bindings and Vite app, then serves the
app and its API on loopback. Node.js 22.12+ is required for the frontend toolchain
when using Node 22.

## Server configuration

Set variables in the command environment or copy [.env.example](../.env.example)
to the ignored root `.env.local`. Leave the tracked root `.env` for the scaffold's
connection data. Download the public preprod node configuration and set
`K0NGO_PREPROD_CONFIG` to its absolute path. Set the provider key in the
same file. [Cardano preprod configuration](https://book.world.dev.cardano.org/environments/preprod/config.json)

A checkout that includes `deployment/preprod/release.json` and `pins.json`
loads those files automatically. Compare the deployment ID, template hash and
attestor key against your independently obtained pins before signing. The app
checks the release against the pins and reads live Settings from preprod.

| Values | Use |
| --- | --- |
| `DEMETER_API_KEY` or `K0NGO_PREPROD_PROJECT_ID` | Choose Demeter or a preprod Blockfrost project with the required canonical checkpoint, era, evaluation, UTxO and submission endpoints. `BLOCKFROST_PROJECT_ID` is also supported. Demeter takes precedence when both providers are supplied. |
| `K0NGO_PREPROD_CONFIG` | Path to the independently obtained public preprod node config containing the Byron and Shelley genesis hashes. |
| `K0NGO_FRONTEND_RELEASE` and `K0NGO_FRONTEND_PINS` | Optional paired override for the public release and its independently obtained pins. With no published or configured release, the app can still verify preprod. |
| `K0NGO_FRONTEND_NATIVE` and `K0NGO_FRONTEND_BOOT_SLOT` | Covered native node directory and immutable boot slot used by the existing registration reader. Required for new offers. |
| `K0NGO_FRONTEND_CATALOG` | Optional path to a JSON array of public offer locators. For the bundled release, the default catalog is `deployment/preprod/catalog.json` when present. The app also discovers offers it submitted through the local transaction records. |
| `K0NGO_FRONTEND_STATE` | Optional path to the transaction record directory. The default is ignored `off-chain/frontend/.state`. Use one server process per state directory. |
| `K0NGO_FRONTEND_PORT` | Optional loopback port. The default is 4173. |

The server reads credentials from its own environment and submits the
wallet-signed transaction to the verified provider. The browser build carries
the interface assets. The loopback server serves those assets and the narrow
policy API. Use a separate dedicated test wallet with faucet ADA. Keep the
demo operator's active wallets dedicated to its pinned scenario.

## Wallet and policy flow

1. Connect a wallet in preprod and approve access inside the extension. CIP-142
   wallets report network magic 1. Without CIP-142, K0NGO requires that at least
   one of the wallet's change-address inputs also exists on preprod. That match
   corroborates usable funds, while the wallet's selected testnet remains
   ambiguous. Verify preprod in the extension before signing. The balance shown
   is the provider-corroborated amount at the change address. Other wallet
   addresses may have funds outside the builder's selection. [CIP-30](https://cips.cardano.org/cip/CIP-0030) · [CIP-142](https://cips.cardano.org/cip/CIP-0142)
2. Fund a new offer using a registered pool's 28-byte hex ID and covered epoch.
   Enter the buyer and beneficiary preprod payment addresses. Enter an optional
   UTC quote deadline or use the purchase cutoff. Builders use the connected
   provider's exact change address and require separate ADA-only collateral.
3. Open **All policies** to inspect verified offers, accepted policies and their settlement receipts without connecting a wallet. Choose **Available offers** to buy or **My policies** for the connected address.
   Acceptance requires the named buyer's exact change address. The provider
   can cancel an unaccepted offer. Review the balanced outputs, fees, validity,
   and collateral in the app, then approve the signature in the extension.
4. The submission view retains the transaction ID. It confirms success only
   after checking canonical block membership, ledger validity and the exact
   balanced outputs. For an ambiguous send, check that ID again before
   attempting another payment. The server saves a local record before sending
   and never automatically resubmits. If the validity window ends before the
   provider reports inclusion, the app marks inclusion unverified.
5. Inspect a public certificate in the policy details. A matching signed zero
   result enables a claim during the claim window. The full reserve pays the
   fixed beneficiary. After the claim window, anyone may pay the transaction
   fee to return the unused reserve to the fixed provider.

Each offer uses its own derived script address. Share a locator from the policy
details, or load a catalog maintained by the release operator. Each locator
has `policy` containing the Mesh policy file's `seed` and `quote`, `offerTx`
containing the issuance ID, and an optional `transactions` array of later IDs.
The app verifies imported locators and index history against preprod. Keep
shared locators for later sessions or include them in the operator catalog. If a provider
omits address history, add the confirmed acceptance and terminal IDs to
`transactions` and import again. [Public policy file interface](../spec/interfaces.md#building-and-confirming-a-policy-transaction)

## Evidence

Generate native proofs and issue the certificate locally, following the
covered node and release instructions. The pool operator runs `prove` with
a private VRF key path. The attestor runs `verify` and `attest` against the
authenticated native history, the purchase and preprod entropy depth.
Open the public certificate output, such as `event.json`, in the browser.
The attestor can use the CLI's public archive to share reproducible proof
material separately. An invalid signature or a mismatched event blocks the
claim. Unavailable history, proofs or depth are inconclusive. The browser
checks the certificate against the policy and attestor. Native proof verification
runs in the local CLI. [Evidence generation and issuance](evidence.md#v2-purchase-generation-and-issuance)

## Verification

Run `just test-frontend-builders` for deterministic API tests with the actual
Mesh builders and local script evaluation. Run `just test-frontend` to add
Chromium checks of the served app. Install the Playwright Chromium build from
`off-chain/` with `npx --no-install playwright-core install chromium`, or set
`CHROMIUM_EXECUTABLE` to an installed browser. The test uses a fixture wallet
with deterministic witnesses and an isolated index fixture. Manual approval
with a real extension, live preprod writes and the complete public lifecycle
are separate checks.
