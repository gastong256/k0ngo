# Quality gates

These are acceptance requirements for development, not a record of completed
tests. The setup task does not run them or create a CI workflow.

| Gate | Evidence required |
|---|---|
| Baseline | Pinned tool versions; `just build`; strict `just test` with actual devnet execution. |
| Praos feasibility | Authentic context and native reference agreement for positive stake, complete interval, K=0, K>0 and malformed evidence. |
| Interface | Shared canonical bytes, error semantics and cross-language verification vectors. |
| Contract | Valid transitions plus adversarial financial, authorization and temporal cases. |
| Transaction | Confirmed transactions, attributable outputs, fees and balances matching policy terms. |
| UI | Real provider/wallet flows, visible network/evidence status, errors and user confirmations. |
| Preprod | Script hashes and addresses corresponding to the built revision; successful and rejected/expired cases. |
| Release | Reproduction from a clean checkout, functional frontend, safe example configuration and a fixed submission revision. |

## Commands supplied by the scaffold

```bash
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

The strict test command starts and stops its temporary Yaci devnet. Do not
start another devnet first. Component test targets are available in the actual
Justfiles. Read them rather than inventing a command based on a generic guide.

If the toolchain, provider or runtime is unavailable, report BLOCKED with the
specific dependency. Do not disable checks or substitute static fixtures for
network execution. A fixture is useful for a unit test when identified as such.

## Security properties

Map tests to the invariant IDs in `spec/invariants.md`. Check multiple-input
payment attribution, datum/reference authenticity, fixed terms, replay and
time-window boundaries. Exercise provider failures and incomplete evidence.
Treat signature validation and evidence verification as distinct properties.

ContractsLibrary integration must be operational and consistent with K0NGO's
obligations. Installing the library alone is not integration. Administration
or pausing must not permit appropriation or indefinite freezing of active
policy reserves.

## Delivery evidence

Document actual preprod addresses and policy IDs only after deployment. Public
metadata and transaction hashes may be published; signing keys and provider
credentials may not. A frontend provider key supplied by the runner must not
be replaced by a developer secret embedded in a public bundle.

CI should later run the same reproducible gates with devnet required and no
production credentials. Its success must correspond to the candidate revision.
Adding this requirements document does not create CI or establish a green run.
