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

## V2 release authority and settlement identity

The trusted operator installs a profile, deployment ID, template hash and
attestor public key before admitting any release manifest. A new Settings
seed, template pin, attestor, native checkpoint, fee address or settlement
reset changes the deployment digest. Issue and Accept must obtain that
digest and key from the authenticated Settings NFT. A new authority requires
a fresh deployment. Every live policy resolves on its snapshot.

A Yaci acceptance and a preprod entropy block have different block histories.
The observer authenticates each on its ledger and compares their verified
clocks. It also witnesses the actual local Active output before cutoff.
Six successors accept a weaker entropy rollback assumption for local tests.
Public preprod continues to require 2,160. A testnet wallet ID, an endpoint
label or a self-consistent manifest cannot establish either chain. A cloned
ledger can verify identical parameters and signatures, and a dishonest
operator can misreport history or reuse a key. Independent release selection,
separate keys, validated genesis, canonical checkpoints and per-policy audit
records define the off-chain trust boundary. [Release admission](../spec/interfaces.md#release-and-provider-admission)

## V1 authority and payment boundaries

A dedicated, authenticated ContractsLibrary Settings NFT authorizes the
deployment ID and attestor key for new risk. The operator authenticates the
covered clock, reset and checkpoint before approval and checks possession of
the dedicated Ed25519 key. A provider can reject an authority change by
leaving its old offer unaccepted. Accepted terms survive pause, rotation and
closure. The fixed fee address has no spending authority over reserves.

Each reserve is exactly 20 ADA and its own one-shot state token. Payment
obligations identify the complete script policy ID and payment purpose in
an inline datum. A receipt at a shared address belongs to exactly one such
obligation. Sponsor-funded fees and explicitly declared receipt top-ups cannot
reduce the reserve obligation.

The preprod service is trusted to report its canonical history. Its checkpoint
and slot-clock checks detect a wrong network or unsupported era. A dishonest
service can misrepresent its responses. Identical script parameters and
history copied to another chain can verify the same signed bytes. The
covered-chain controller can withhold native blocks or choose between forks
after the external entropy reveal. A valid 1/1 signature places responsibility
for checking that history with the attestor. [Deployment and clock rules](../spec/interfaces.md)

## Evidence operator

The signing host installs its own release selection, source configuration and
frozen evidence pins. Claimants supply only bounded public inputs. The CLI
reconstructs the event, checks the native chain from the deployment checkpoint
through the acquisition point, and rechecks the approved preprod service
before issuance. It derives the accepted policy’s script from the central
blueprint, original seed and deployment. Both profiles rely on the chosen
preprod service for canonical entropy history.
For a Yaci purchase the observer additionally matches the raw genesis and
block-one pin, same-ledger Ogmios era horizon, confirmed transaction and
actual unspent Active output on its trusted UTC clock. Keep that first
receipt and the source and release configuration under observer-only write
access. The signer later checks canonical history, the stored purchase
and every required entropy successor before publishing the reusable fact.

Use separate hosts or operating-system accounts as appropriate for the pool
VRF key, dedicated Ed25519 attestor key, and settlement wallet. The generator
and signer take owner-only key files. The signer checks its derived public
key and passes private material to OpenSSL through an anonymous file descriptor.
Control access to the signing process, its environment and its event directory.
Public export includes the evidence and optional certificate. Source URLs,
private key files and policy-specific acceptance audits stay with the operator.
[Operator procedures](evidence.md#v2-operator-setup)
