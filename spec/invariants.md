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
