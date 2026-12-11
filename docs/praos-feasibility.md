# Native Praos feasibility

**Gate R passed for the controlled chain `k0ngo-native-conway`.** In epoch 5, the small pool had zero eligible slots and the large pool had 124. Both scans verified every slot in `[3000, 3600)`. The covered chain uses magic 731001. Preprod is the intended settlement chain. This run was a retrospective selection with disposable keys. [Captured observation and both reference schedules](../evidence/fixture/observation.json)

| Gate | Executed evidence |
| --- | --- |
| R_NATIVE | The pure-Go verifier matched both Haskell CLI slot sets. At immutable slot 3058 it matched the node's 80-byte proof and 64-byte output exactly. Tests exercise both sides of integer decision boundaries. |
| R_CONTEXT | A private local node authenticated the epoch nonce, era and active distribution. Both pools' VRF key hashes and integer stake matched their historical Set entries at the same immutable point. |
| R_COVERAGE | The verifier consumed 600 ordered records per pool and checked EOF. Removal, duplication, reordering, tampering, wrong context and a malformed suffix after a winning slot all failed closed. |
| R_TIMING | The late epoch-4 forecast matched the definitive epoch-5 nonce, stake snapshot and both schedules. Covered-node slot queries and published preprod block times checked the UTC conversion. The prospective cutoff is conditional. The external entropy procedure below remains unexecuted. |
| R_REPRODUCTION | The public fixture supports keyless replay. The live recipe builds a fresh native chain and compares both pools with its own independent oracle. A separate measured run exercised 432,000 distinct slot inputs. |

## Reproduce

Use Linux, Python 3.11 or newer, `just`, and Go 1.26.11 or newer. The measurements used Go 1.27.4. For a live capture, put the Linux `cardano-node` 11.0.1 and `cardano-cli` 11.0.0.0 executables from the same node release on `PATH`. The harness checks their embedded build revision. The Go module and its checksum file pin the independent implementation. [Node release and source pins](sources.md#stage-01-native-references)

```sh
just test-evidence                  # build and replay the public native vectors
just -f evidence/Justfile live      # generate fresh keys, context, proofs and measurements
```

The live command uses a private temporary directory, loopback, an ephemeral port and an empty peer list. Run one devnet at a time. Public output goes into a fresh directory under `evidence/build/runs/`. An optional argument names a new destination. Keys and DB are temporary. The bounded search tries epochs 3 through 6 on one chain. For the committed sample the small pool won once in each of epochs 3 and 4. An unsuccessful search exits without publishing a gate result. [Capture](../evidence/capture.py) · [Native node setup](../evidence/network.py)

## Authority and native calculation

The scaffold's Yaci 0.12.0 run used companion mode. Yano bootstrapped the chain and the Haskell producer took over. Its retained blocks have the Conway CBOR era tag. The saved configuration had one genesis pool, `k=100`, 600 one-second slots per epoch and `f=1`. For this experiment the release binaries started a separate pure-Conway PV10.0 chain with two genesis-registered pools, 600 slots of 100 ms, `k=6` and `f=1/5`. Only the majority pool forged. Both pool keys were available locally to generate their schedules.

The observation authority controls the private node directory and Unix socket. The node validates its genesis hashes at startup. Each fresh genesis uses new keys and a new start time. SHA-256 of the raw Shelley genesis hash followed by the boot checkpoint's immutable header hash identifies the run. The authority rechecks that checkpoint in the DB. The observation records the genesis hashes, era history, protocol parameters and exact acquisition point. Its reset ID is `4e27f5fef39eb35ef50ed33e4204a1ccd59a6a70b30a044dff004af15add61d2`. [Genesis](../evidence/fixture/shelley-genesis.json) · [Observation](../evidence/fixture/observation.json)

For each acquisition, the harness stops its producer and opens the same database with a peerless, nonproducing node. It brackets immutable-tip queries with the same point. Epoch bounds come from the node's slot-in-epoch and slots-to-epoch-end. The current parameters come from the ledger state at that point. At block 546, `pstakeSet.stakePoolsSnapShot`, `stakeDistrib` and `query stake-snapshot` agreed on 450,000,000,000 lovelace for the small pool and 449,714,367,235,411 for the large pool, out of 450,164,367,235,411 active. It hashes each local public VRF key and compares it with both historical registrations. [Small pool](../evidence/fixture/small.json) · [Large pool](../evidence/fixture/large.json)

For this profile, the VRF input is BLAKE2b-256 over the absolute slot as eight big-endian bytes followed by the 32-byte nonneutral epoch nonce. The draft-03 VRF proof yields 64 verified output bytes. BLAKE2b-256 over byte `4c` followed by those bytes gives an unsigned big-endian 256-bit leader value. The pinned implementation applies the ledger's E34 fixed-point logarithm and Taylor comparison to the active stake fraction and coefficient. The verifier uses gouroboros v0.225.4. The reference uses the released Haskell Cardano API, native crypto-praos and ledger predicate via `query leadership-schedule`. An immutable header produced by the Haskell node supplies an independent byte vector in addition to the complete eligibility sets. [Verifier](../evidence/proof.go) · [Header](../evidence/fixture/native-header.cbor) · [Pinned algorithms](sources.md#stage-01-native-references)

The pool supplies proof bytes. The authority supplies the expected context digest separately for the chosen event. Only the historical replay takes that pin from the trusted checkout. Each bundle starts with the eight ASCII bytes `K0NGO-R1` and the SHA-256 of the authority's exact context file. Each record contains a big-endian uint64 slot and its raw 80-byte proof. Replacing the context and recomputing its digest in a claim fails against the authority pin. Each context also pins the full observation. The command `build/praos verify CONTEXT AUTHORITY_SHA256 PROOFS` returns `VALID_K_ZERO` or `VALID_K_POSITIVE` only after a full scan. Invalid evidence exits 2. Missing authority input or an unreadable evidence file exits 3 with `INDETERMINATE`. These proof bundles and pins are historical test data. Funded policies require separate deployment and certificate authority credentials. [Replay pins](../evidence/fixture/pins.json) · [Negative cases](../evidence/test_gate.py)

## Purchase time

For target epoch E with first slot S, this pinned Conway configuration stops updating the candidate nonce at `S − ceil(4k/f)`. A block contributes to the candidate only while its slot plus that window is strictly less than S. At the transition the node combines the frozen candidate with the previous-epoch block nonce already stored on entry to E−1. That stored input comes from the predecessor hash of the last applied header in E−2. Conway adds neutral extra entropy. E−1's Mark snapshot supplies E's Set. The pool with its private key can calculate the schedule as soon as these inputs are determined. A prospective buyer may anticipate or influence a candidate earlier. A CLI refusal conveys no secrecy guarantee. [Consensus and API sources](sources.md#stage-01-native-references)

The randomness window was 120 slots. The ordinary stability window used for the era-history horizon was 90 slots. The early `--next` query at immutable slot 2450 returned `PastHorizon`. The later `--next` query at slot 2916 reproduced both definitive sets. The current-epoch query at immutable slot 3058 therefore sufficed for exhaustive verification through slot 3599.

| Epoch-5 boundary on 2026-12-11 | Covered slot | UTC |
| --- | ---: | --- |
| Pilot purchase upper bound | 1680 | 13:53:09.000 |
| Candidate freeze begins | 2880 | 13:55:09.000 |
| Epoch begins | 3000 | 13:55:21.000 |
| Epoch ends, exclusive | 3600 | 13:56:21.000 |

The pilot rule subtracts two full covered epochs from the freeze. This allows for the earlier header-hash contribution and leaves 120 seconds before the freeze on this chain. Its cutoff also precedes E−2. Derive it from authenticated genesis, era and epoch mapping at offer issuance. Acceptance fixes the future context rules and authority. The authority supplies the context digest once it has observed the nonce and stake. A reset, fork conflicting with the externally recorded checkpoint, clock disagreement or era change makes the promised context unavailable. A copied DB with the same boot checkpoint retains its reset ID. Check lineage against the externally held pre-purchase point and retain the original event and expiry.

The covered clock is `systemStartMs + slot × 100` for this genesis. Preprod reached Shelley at slot 86,400 and POSIX ms 1,655,769,600,000. On its observed one-second segment, the exclusive settlement upper slot is `86400 + floor((cutoffMs − 1655769600000) / 1000)`. The example gives `invalid_hereafter = 141313989`. An upper bound on the whole finite transaction validity interval enforces the time limit. A later builder must check preprod genesis identity and the applicable era history against its provider and allow for submission and confirmation time. The preprod block at absolute slot 140999982 independently matched POSIX second 1796683182. [Timing calculation](../evidence/timing.py) · [Preprod sources](sources.md#stage-01-native-references)

**Prospective run.** Choose a sufficiently distant registered pool/epoch, record the covered-chain incarnation and immutable checkpoint externally, and confirm the funded acceptance on preprod within the cutoff. The single fixture operator holds all producer keys and can simulate or restart an empty chain. Elapsed wall time alone cannot demonstrate an unpredictable draw to that operator.

For a single-operator demonstration, precommit a rule selecting the first canonical preprod block at or after a designated slot strictly after the purchase cutoff and confirmed acceptance. Put that future block's hash in an ordinary native covered-chain transaction during E−2. Require a later descendant in E−2 so the last header's predecessor commits to the inclusion. For this profile E−2 ends 72 seconds after the cutoff. Include the designated block when observed, then verify the eventual preprod ancestry through acceptance and that block, the covered-chain inclusion and both epoch transitions before attestation. An unavailable, late or rolled-back anchor leaves the event inconclusive. This procedure depends on preprod contributing entropy unavailable to the buyer and controller at acceptance. The controller retains post-reveal withholding, fork selection and grinding power. The historical captures exercise native evidence and timing. Prospective acceptance, this cross-chain inclusion and financial settlement remain unexecuted.

## Measurements

The Linux x86-64 run used an Intel Core i5-12600K. Each historical bundle is 52,840 bytes, including 48,000 bytes of proofs. Generation and verification ran as separate processes. Times below are wall-clock seconds. Peak RSS is the Linux child-process high-water mark. [CPU times, search history and measurements](../evidence/fixture/measurements.json)

| Workload | Records | Eligible | Generate | Verify | Peak RSS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Small pool, epoch 5 | 600 | 0 | 0.064 s | 0.053 s | 19,984 KiB |
| Large pool, epoch 5 | 600 | 124 | 0.091 s | 0.055 s | 19,984 KiB |
| Fixed-nonce scaling workload | 432,000 | — | 41.559 s | 34.897 s | 19,984 KiB |

The scaling process generated and verified 38,016,040 bytes across distinct inputs using the same test key and fixed nonce. It used 80.58 CPU seconds. Its temporary stream has a separate digest domain. The workload measures public-epoch-sized computation without asserting a public-network event.
