# K0NGO protocol design

**Status:** design specification. The coverage protocol is not implemented or validated by this document. The repository's generated example is a development foundation.

## Purpose

K0NGO provides parametric protection for a Cardano stake pool with **zero eligible leadership slots** in an identified epoch. Eligibility is distinct from actual block production: missing an eligible slot does not satisfy the covered event. Cardano's forging documentation explains that distinction. See [sources](../docs/sources.md).

The buyer pays for a fixed payment conditional on this event. The capital provider reserves the complete obligation before coverage begins. A protocol service fee is a possible revenue mechanism; demand, pricing and profitability remain unvalidated.

## Actors and lifecycle

The capital provider funds an offer with maximum payout `C`. The buyer accepts and pays premium `P` before the relevant leadership schedule becomes predictable. Acceptance fixes the beneficiary, event, amount, time windows and authorization rules.

A local evidence generator uses the pool's authorized VRF key without exporting the secret. An authorized attestor verifies native evidence and context off-chain and signs the resulting fact certificate. During the claim interval, the contract permits payout to the fixed beneficiary when the certificate and policy conditions are valid. After the interval, unused reserve is recoverable by its owner.

An unaccepted offer may be cancelled according to explicit rules. Active reserve has no administrative withdrawal path. Failure to present evidence does not refund the premium. Fees and minimum-output ADA require separate accounting and cannot silently reduce a promised payout.

## Event and settlement

The reusable certificate describes a fact for a pool, epoch, chain and authenticated context. Each policy links that event to its own identity, beneficiary and obligation. Reusing a valid event certificate across legitimate policies does not permit duplicate settlement of one policy or one insufficient output to satisfy several obligations.

The covered chain and settlement chain have distinct identities. The pilot targets preprod settlement; evidence from a controlled devnet must be labelled accordingly. A testnet network bit alone does not identify either chain.

## Scope

One epoch and one capital provider per policy; fixed payout; complete reserve; ADA; trusted attestor 1/1. No project token, pooled liquidity, leverage, DAO, mainnet launch or claimed post-quantum security. AI is not a product dependency.

The purchase cutoff, native evidence compatibility and context authentication require the [evidence gate](../docs/evidence.md). [Invariants](invariants.md) and [interfaces](interfaces.md) constrain subsequent implementation.
