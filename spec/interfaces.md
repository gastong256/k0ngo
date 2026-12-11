# Interface contract

**Status:** the semantic decisions below guide the pilot. The feasibility harness pins the native parameters for one controlled Conway profile. The policy and event-certificate wire formats remain open. [Native profile](../docs/praos-feasibility.md)

## Policy state

A policy identifies its unique state, capital provider, buyer/beneficiary, fixed obligation and premium, covered pool and epoch, covered and settlement chains, purchase cutoff, claim interval, rule version and authorized attestor/context rules.

Amounts use integer lovelace. Identity and authorization must be authenticated by ledger rules. A client-supplied identifier or arbitrary token is insufficient.

Conceptual transitions are funded offer, acceptance, permitted cancellation before acceptance, valid claim and expiry. Acceptance fixes the financial terms. Terminal transitions consume the live policy state.

## Event certificate

A certificate represents a reusable verified fact, not a payment instruction for an arbitrary recipient. Its semantic fields include:

- Protocol/domain and certificate version.
- Covered-chain identity and settlement-domain binding.
- Pool, epoch and exact complete interval.
- Historical effective VRF key/context identifiers and authenticated context digest.
- Result, evidence digest, verifier version and attestor credential.

Each policy matches the certificate to its own immutable event and settlement terms. Reuse for the same event is intentional; replay onto another event or repeated settlement of a policy is prohibited.

Result categories are `VALID_K_ZERO`, `VALID_K_POSITIVE`, `INVALID` and `INDETERMINATE`. Only a qualifying zero result may support a claim.

## Decisions required before parallel implementation

The interface stage must fix exact datum/redeemer encoding, signature algorithm and domain separator, canonical serialization, integer sizes, hash algorithms, chain fingerprints, key formats, historical-context selection and interval boundaries. No placeholder value is a production identifier.

It must produce shared byte-level fixtures for the verifier, builders and Aiken, plus negative variants. The selected native VRF implementation and consensus comparison must match pinned reference behavior. A generic VRF or floating-point probability calculation is not a substitute.

Purchase commits to rules for authenticating later context. It must not require an invented hash of an unknown future nonce. The scaffold's blueprint remains the integration boundary for compiled project scripts.
