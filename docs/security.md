# Security and trust model

**Status:** design-level threat model. No independent audit or production-readiness claim is made.

## Trusted components

The pilot uses an authorized attestor 1/1 to validate historical context and native evidence. The contract checks a signature and financial conditions; it does not verify every epoch VRF proof on-chain. A compromised attestor may certify a false result. Publishing evidence can expose that failure but does not automatically prevent payment.

The node/provider used to authenticate context, verifier implementation, key custody and transaction construction are separate boundaries. Their behavior must be tested rather than inferred from the validity of a signature.

## Threats

| Area | Required scrutiny |
| --- | --- |
| Funds | Insufficient reserve, redirected payouts, duplicate settlement and one output satisfying several obligations. |
| State | Forged identity, unauthorized transition and mutable accepted terms. |
| Time | Buying after predictability, overlapping claim/expiry intervals and ambiguous boundaries. |
| Evidence | Incomplete intervals, wrong historical keys, wrong nonce/network and invalid results treated as zero. |
| Administration | Changed attestor/context rules, counterfeit Settings references, reserve seizure and indefinite freezes. |
| Operations | Provider failure, attestor downtime, lost evidence and stale deployment information. |

Keys for pool leadership, attestation and spending must remain separate. Private material must not enter browsers, public fixtures, reports or model prompts. Explicitly synthetic test keys must never authorize deployed contracts or funded operational wallets.

The root `.env` is the scaffold's public connection interface. Credentials belong in ignored local configuration, such as the existing `off-chain/.env.local` route. Some authenticated provider URLs contain credentials in the hostname and require complete redaction in public logs.

Full collateralization addresses a defined payment obligation, not profitability, all economic manipulation or aggregate exposure. This pilot does not establish trustless verification, zero-knowledge privacy or post-quantum security.
