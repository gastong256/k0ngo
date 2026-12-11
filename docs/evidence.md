# Native leadership evidence

**Gate R status: NOT RUN.** No native zero-slot dataset, successful verifier benchmark or completed K0NGO claim is asserted here.

## Claim to establish

For an identified pool and complete epoch on the declared chain, every leadership evaluation is valid and none grants eligibility. Observed absence of blocks cannot establish this claim.

The pipeline authenticates historical context, generates proofs locally, verifies the complete interval off-chain and obtains an authorized attestor's signature. Public evidence allows independent checking but does not remove trust in that signer.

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
