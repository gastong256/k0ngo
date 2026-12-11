# Protocol invariants

These are required properties, not claims that tests have passed. Tests must exercise both valid transitions and counterexamples.

| ID | Required property |
| --- | --- |
| KNG-01 | The event is zero **eligible leadership slots** over the complete covered epoch, not zero produced blocks or rewards. |
| KNG-02 | Evidence errors, missing context and unavailable services never become `VALID_K_ZERO`. |
| KNG-03 | A meaningful zero-event proof uses authentic context, positive effective active stake, a registered effective key and a nonempty interval. |
| KNG-04 | Active collateral covers the fixed obligation; fees and minimum-output ADA do not silently reduce it. |
| KNG-05 | Each policy has an authenticated unique identity and settles at most once. |
| KNG-06 | Beneficiary, amount, event and applicable authorization rules cannot be changed after acceptance. |
| KNG-07 | Each consumed policy's obligation maps unambiguously to its payment; one insufficient output cannot satisfy multiple policies. |
| KNG-08 | Buying ends before effective schedule predictability. Transaction validity intervals enforce policy time constraints. |
| KNG-09 | Claim and expiry conditions do not overlap. Offer cancellation cannot withdraw an active reserve. |
| KNG-10 | Certificates bind protocol/domain, relevant network identities, pool, epoch and authenticated context; malformed or mismatched certificates fail. |
| KNG-11 | The buyer cannot choose its own attestor or context authority. Changed configuration does not rewrite existing promises. |
| KNG-12 | Administrative controls cannot seize active collateral or indefinitely prevent promised claim/expiry paths. |
| KNG-13 | Pool VRF secrets, attestor secrets and spending credentials remain separate and are excluded from public evidence and logs. |
| KNG-14 | Builders, frontend, verifiers and validators use the same canonical interfaces and distinguish covered-chain evidence from settlement. |

Implementation reviews must also examine economic overcoverage and aggregate exposure. Unique policy identity prevents duplicate spending; it does not resolve those business risks.

## V2 interface verification

| ID | Stage 02 check and boundary |
| --- | --- |
| KNG-01, KNG-02, KNG-03 | The Go and Python native replay still checks complete ordered schedules against the existing Gate R data. The v2 wire vectors use the exact archived K=0 and K=112 context and proof digests. Only signed result 0 can qualify. |
| KNG-04, KNG-05, KNG-07 | The v2 profile table adopts all five financial transitions. The receipt encoders and table tests cover reserve conservation, principal, top-up ownership and distinct policy/kind tags at one address. The applied v1 script tests still exercise actual mint, burn and continuation logic. |
| KNG-06, KNG-11, KNG-12 | Compiled v2 new-risk admission checks D, the applied authority, Settings.current, Terms and the authenticated window. Terminal predicates take the original deployment and terms. The v1 applied suite covers live-reference authentication and resolution through pause, rotation and closure. |
| KNG-08, KNG-09 | Aiken, Mesh and Python derive the same local and public clocks. Tests exercise an invented late quote, exclusive cutoff, shorter quote expiry, adjacent terminal ranges, Yaci observation time, preprod entropy target, required successors and native E−2 inclusion coordinates. |
| KNG-10 | Aiken, Mesh and Go reproduce four signed facts. Changes to every event field and the signature fail. Local signatures on both public-domain messages fail under the intended authorities. A valid zero fact can be reused by two policies with different IDs and recipients. |
| KNG-13 | Golden files contain public test keys and detached signatures. Operational attestor, pool and spending keys require separate custody. The interface test does not exercise live key custody. |
| KNG-14 | Public manifest admission derives the real ContractsLibrary Settings ID, checks independently installed pins and checks observed genesis, checkpoint and clock. Tests reject the archived contradictory release, reset and profile changes, and unavailable v2 template. The Go/Python wire boundary rejects ambiguous JSON. |

V2 tests evaluate the interface predicates and signed fixtures. Stage 03
must exercise the applied v2 financial handlers. Stage 04 must establish
actual v2 chain membership and prospective issuance. Confirmed v2 payments
and reserve returns belong to the live financial gate.
[Aiken wire tests](../on-chain/test_profile_v2.py) · [Mesh release tests](../off-chain/src/protocol-v2.test.ts) ·
[Go signatures](../evidence/certificate_v2_test.go) · [Evidence clocks](../evidence/test_profile_v2.py)

## V1 verification

`just test-on-chain` builds the blueprint, runs the Aiken checks, then evaluates
the frozen byte vectors and the applied program in the Aiken CEK evaluator.
The policy fixtures use two distinct seeds and the real V3 script hashes
derived by applying the shared Deployment and each seed. Each witness sees
the whole transaction, including other instances' inputs and payments.
`just test-off-chain` checks the Mesh binding. `just test-evidence` replays the
captured native evidence and imports both signed CLI archives. The strict root
test runs the Settings and financial suites on one Yaci node. The table records
the compiled-contract checks and the chain evidence they require.
[Applied policy tests](../on-chain/test_policy.py) · [Context fixtures](../on-chain/policy_context.py) · [Wire vectors](../on-chain/test_protocol.py)

| ID | Exercised property | Remaining chain or operational evidence |
| --- | --- | --- |
| KNG-01 | Native replay checks both complete schedules. `test_exact_signed_zero_and_fail_closed_redeemer_decoding` rejects a genuinely signed positive result for matching terms. | Prospective observation for an accepted policy |
| KNG-02 | Native replay rejects missing or malformed evidence. Unknown results and missing or malformed signatures cannot authorize the Claim handler. | Live prospective policy history and attestor availability |
| KNG-03 | Native replay verifies Set, registration, effective key, positive stake and all slots. Go binds the context and proof digests to both facts. | Live preprod entropy inclusion and ancestry through a real purchase |
| KNG-04 | `test_state_authenticity_on_issue_continuation_and_both_exit_purposes` requires exactly C and one token. Receipt tests vary top-ups, amounts, assets and output order. | Ledger minima, fees and confirmed balances |
| KNG-05 | Seed consumption, full provider address, mint quantities, input reference, exact state value, unique continuation and paired terminal purposes have compiled-program tests. The replay case tries to use a payout as a new Active input. | Confirmed UTxO consumption and competing submissions |
| KNG-06 | `test_accept_keeps_every_term_and_requires_the_named_buyer` mutates every term individually. Claim and Expire pay the complete snapshotted address. | Confirmed immutable continuation |
| KNG-07 | `test_two_instances_cannot_share_premium_fee_or_payout` uses one recipient for all obligations, two applied scripts and a common signed fact. A duplicated tag, wrong stake credential or payment for only one instance fails. | Confirmed tagged outputs and balances |
| KNG-08 | Issue and Accept reject a late quote even in an early transaction. Seeded interval tests vary endpoints around each boundary. Raw parameter tests check Deployment and seed shape even with a matching authority digest. | Timely confirmed acceptance and future entropy inclusion |
| KNG-09 | The last valid claim and first valid expiry use adjacent half-open intervals. Straddling ranges, cancellation of Active and claim/expiry of Offer fail. The last admitted schedule has room for a finite expiry interval. | Real accept/cancel and claim/expiry races |
| KNG-10 | Go, Mesh and evaluated Plutus agree on signed bytes. Compiled Claim rejects each signed-field/signature mutation, malformed redeemers, a signed positive fact and valid bytes for different policy terms. | Authorized issuance for a live preprod acceptance |
| KNG-11 | Issue and Accept require a unique, genuine Settings reference, its current D and its matching key. The Yaci Settings test reads back the datum through launch, proposal and application, then checks that the confirmed close consumes that reference and returns no NFT. | Authenticated preprod deployment and operator pinning |
| KNG-12 | `test_settings_admit_new_risk_and_leave_all_exits_live` runs the terminal spend and burn with paused, changed or absent Settings. | Confirmed policy exits after pause, rotation and closure |
| KNG-13 | Wire fixtures carry public keys and signatures. The Settings smoke test generates separate ephemeral attestor keys and a disposable spending wallet. | Operational custody for a live attestor |
| KNG-14 | Mesh and Aiken derive the applied policy ID from the central blueprint. Mesh checks handler names, parameter order, template pin and full enterprise address. The standalone package handles an absent blueprint. | Connected wallet and released deployment identity |

The applied-policy tests use synthetic ledger contexts and the stage 02 signed
fixtures. A positive result establishes that the compiled script authorizes
that context. The ledger enforces unique consumption of real UTxOs, value
conservation, witnesses, fees and minimum output ADA. The 1/1 attestor
authenticates the native history. [Time checks](../on-chain/lib/k0ngo/windows.test.ak) · [Native replay](../evidence/test_gate.py) · [Mesh bindings](../off-chain/src/contract.test.ts)

The evidence CLI’s native roundtrip submitted metadata on the controlled
chain, followed the immutable headers through both epoch transitions and
signed the two Haskell-checked schedules. The preprod index, acceptance
transaction and Active outputs were simulated. The archive and parser tests
exercise KNG-01, KNG-02, KNG-03, KNG-10, KNG-11 and KNG-13. [Evidence procedures and measurements](../docs/evidence.md#local-evidence-commands)

### Confirmed Yaci payments

The financial suite checks each accepted policy's full reserve and the two
premium receipts against the confirmed outputs, buyer's fee and recipient
balances. The ledger selected one winner between a cancellation and a signed
acceptance of the same offer. In the synthetic certificate control, the
ledger paid the fixed beneficiary after a Settings pause and rejected the
second signed claim. Plutus evaluation rejected a shared premium across two
policies and individual changes to the certificate, beneficiary and amount.
The prospective suite separately requires a native certificate for its zero
payout and a confirmed reserve return at expiry.
[Financial suite](../off-chain/integration/financial.test.ts) · [Run conditions](../off-chain/README.md#financial-integration)

### Transaction feasibility

For the v1 vector deployment and either test seed, the Aiken CBOR program is
7,721 bytes applied and 7,485 bytes before application. A single policy uses
one script witness for both spending and burning. The highest single-policy
CPU use in the fixture is Claim at 385,494,617 steps for both purposes.
Accept uses the most memory at 940,532 units. The two-instance Accept uses
853,273,506 steps and 2,233,800 memory units. The test prints each measured
path, including every terminal burn, using the pinned Aiken evaluator's cost model.

Preprod epoch 330 allowed 16,384 transaction bytes, 10,000,000,000 steps and
17,500,000 memory units. Two inline scripts of the measured size leave about
942 bytes for the rest of the transaction. In the two-policy Accept fixture,
the two Active datums and four receipt datums already occupy 850 bytes before
addresses, values or inputs. That batch needs reference scripts or separate
transactions. A final size, fee and budget require the balanced transaction
and its applicable protocol parameters. [Epoch 330 parameters](https://preprod.koios.rest/api/v1/epoch_params?epoch_no=eq.330&select=epoch_no,max_tx_size,max_tx_ex_mem,max_tx_ex_steps)
