# Native leadership evidence

**Gate R passed for the controlled Conway profile.** Epoch 5 yielded zero and 124 eligible slots for two positive-stake pools. The public replay uses a historical test-only authority pin. [Feasibility report](praos-feasibility.md) · [Evidence component](../evidence/Justfile)

## Claim to establish

For an identified pool and complete epoch on the declared chain, every leadership evaluation is valid and none grants eligibility. Observed absence of blocks cannot establish this claim.

The feasibility harness authenticates historical context, generates proofs locally and verifies the complete interval off-chain. The planned certificate pipeline adds the authorized attestor’s signature. Public evidence permits independent checking of the signer’s decision.

## Acceptance procedure

1. Identify the actual node/era, chain fingerprint, slot mapping, epoch bounds, nonce, effective stake distribution and registered historical VRF key.
2. Use positive effective stake and a nonempty interval with nondegenerate parameters. Do not manufacture a zero result through an absent key or zero stake.
3. Match native input construction, serialization, VRF variant and threshold behavior against the pinned reference implementation or independent vectors.
4. Reproduce both K=0 and K>0 cases with complete provenance. They may use different identified pools or epochs.
5. Reject omitted, duplicated or altered slots, incorrect keys/context/networks, malformed proofs and unavailable context.
6. Record reproducible commands, source versions, slot count, runtime, evidence size and relevant hardware. Retain public artifacts without secrets.
7. Establish a conservative purchase cutoff before effective schedule predictability; distinguish retrospective verification from prospective contracting.

K=0 requires exhaustive coverage. A verified winning slot can establish K>0 early, but the report must distinguish that from a completed scan.

A controlled devnet is acceptable for experimentation only when its actual native Praos behavior is demonstrated. Accelerated block production alone is insufficient. Short-epoch results do not establish long-epoch performance. The covered chain must remain distinct from preprod settlement throughout the contract, certificate and interface.

If any required condition is missing, the gate remains BLOCKED or NOT RUN. Synthetic fixtures may support financial tests without passing this gate.

## V1 certificate boundary

The reusable v1 fact commits to the deployment, preprod genesis, controlled
reset, pool, complete interval, historical effective VRF key hash, exact
context/proof digests, external entropy block hash, result, verifier version
and authorized Ed25519 key. Native proofs continue to use the Gate R draft-03
VRF. At purchase, only the supported profile, deployment checkpoint and
context-selection rules can be fixed. The later Set stake, nonce and effective
key come from the authenticated historical epoch.

Only a fully verified result can be signed. A positive result cannot pay.
A missing or late prospective anchor, zero effective stake or incomplete
proof stream cannot yield a claim. The shared test vectors use the two
historical proof digests and a synthetic anchor and signing identity. They
test interoperability. A prospective demonstration requires actual pre-cutoff
acceptance and the specified cross-chain inclusion. [V1 signed bytes and anchor rule](../spec/interfaces.md#signed-reusable-event) · [Vectors](../protocol/v1/vectors.json)
