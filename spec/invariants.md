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

## V1 checks and remaining ledger evidence

Run `just test-evidence`, `just test-on-chain`, and
`cd off-chain && npm test -- src/protocol.test.ts` from a checkout with the
pinned tools and installed npm dependencies. The on-chain component test
evaluates the shared JSON vectors with `aiken export` and `aiken uplc eval`.
The table distinguishes what those checks exercise from what a financial
validator or confirmed transaction still needs to establish.

| ID | Executable check for this interface | Ledger or operational evidence still required |
| --- | --- | --- |
| KNG-01 | Native replay verifies both complete reference schedules. Signed positive and zero facts have different claim results. | Prospective observation for an accepted policy |
| KNG-02 | Native missing/truncated/context cases and unsigned status codes. Wire mutations reject unknown result and altered bytes. | Signing service refuses all inconclusive inputs |
| KNG-03 | Native historical Set, key, nonce, positive stake and slot coverage checks. Go matches context and proof digests to the shared facts. | Attestor authenticates the later lineage and anchor |
| KNG-04 | Transition rows balance principal, preserve C, and split P into separately tagged obligations. Receipt cases include top-up and underpayment. | Ledger minimums, fees and confirmed balances |
| KNG-05 | Table checks one issue, one-token continuation and a burn for every terminal row. | Actual one-shot seed, authentic state and double-spend checks |
| KNG-06 | Mesh reproduces both state datums with identical Terms. Aiken signature checks bind the snapshotted policy facts. | Exact continuation and rejection of every financial mutation |
| KNG-07 | Two IDs and identical recipient credentials require distinct receipts. Tests reject missing, duplicate, short and stake-mismatched payments. | Two real script instances and ledger outputs |
| KNG-08 | Aiken refuses a forged late quote even in an early interval, a substituted clock and a cutoff-straddling transaction. Both clock implementations match Gate R. | Timely confirmed acceptance and future entropy inclusion |
| KNG-09 | Boundary tests use the entire finite interval. The table admits cancellation only from Offer and expiry only from Active. | Races and terminal burns on ledger |
| KNG-10 | Go, Mesh and evaluated Plutus agree on signed bytes. Every signed field and the signature have negative vectors. | Authorized issuance following native verification |
| KNG-11 | The Aiken admission helper checks strict Settings identity, address, current D and key. Malformed keys and payees fail. Valid signed facts fail under a different expected key or deployment. | Settings launch and confirmed rotation on ledger |
| KNG-12 | The table marks all exits independent of Settings. Aiken checks the genuine Settings datum shape for new risk and verifies the event using accepted terms alone. | Claim, expiry and cancellation with Settings paused/closed |
| KNG-13 | The fixture uses only public VRF/context digests, an ephemeral test public key and signatures. Historical replay needs no spending or signing secret. | Operational key custody, permissions and log inspection |
| KNG-14 | Shared vectors, profile clock, provider wrong-chain, era and unavailable-response tests. | Connected provider, wallet, frontend and deployed script identity |

[Native replay](../evidence/test_gate.py) · [Go certificate tests](../evidence/certificate_test.go) · [Plutus wire tests](../on-chain/test_protocol.py) · [Time tests](../on-chain/lib/k0ngo/windows.test.ak) · [Mesh interface tests](../off-chain/src/protocol.test.ts)
