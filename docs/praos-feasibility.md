# Native Praos feasibility

**Gate R passed for the controlled chain `k0ngo-native-conway`, magic 731001.** The original retrospective epoch 5 gave K=0 and K=124 over `[3000, 3600)`. A different incarnation used for two prospective Yaci purchases gave K=0 and K=112 over the same slot range. Reopening a copy of its validated database reproduced both complete proof streams byte for byte and both Haskell schedules. Preprod is the public settlement target and the entropy source for both proposed deployments. [Original observation](../evidence/fixture/observation.json) · [Yaci purchase and native records](../evidence/fixture/financial/measurements.json)

| Gate | Executed evidence |
| --- | --- |
| R_NATIVE | The pure-Go verifier matched both Haskell CLI slot sets. At immutable slot 3058 it matched the node's 80-byte proof and 64-byte output exactly. Tests exercise both sides of integer decision boundaries. |
| R_CONTEXT | A private local node authenticated the epoch nonce, era and active distribution. Both pools' VRF key hashes and integer stake matched their historical Set entries at the same immutable point. |
| R_COVERAGE | The verifier consumed 600 ordered records per pool and checked EOF. Removal, duplication, reordering, tampering, wrong context and a malformed suffix after a winning slot all failed closed. |
| R_TIMING | The late epoch-4 forecast matched the definitive epoch-5 nonce, stake and schedules. A fresh probe preselected a future preprod slot, then verified native inclusion of the selected block hash and an E−2 descendant with 36.3 seconds to spare. |
| R_REPRODUCTION | The public fixture supports keyless replay. The live recipe builds a fresh native chain and compares both pools with its own independent oracle. A separate measured run exercised 432,000 distinct slot inputs. |

Revision `8634025a0bde99ef2af6813f59f665ef148f26f5` contains the original native vectors. Its clean live reproduction generated a new reset with K=0 and K=134 in epoch 3. This revalidation reuses that regeneration and the scaling measurement, and exercises the current parser against the saved vectors.

## Reproduce

Use Linux, Python 3.11 or newer, `just`, and Go 1.26.11 or newer. The measurements used Go 1.27.4. For a live capture, put the Linux `cardano-node` 11.0.1 and `cardano-cli` 11.0.0.0 executables from the same node release on `PATH`. The harness checks their embedded build revision. The Go module and its checksum file pin the independent implementation. [Node release and source pins](sources.md#stage-01-native-references)

```sh
just test-evidence                  # build and replay the public native vectors
just -f evidence/Justfile live      # generate fresh keys, context, proofs and measurements
just -f evidence/Justfile timing-plan     # replay observed depths and the deadline calculation
just -f evidence/Justfile sample-preprod  # measure fresh public block intervals and HTTP visibility
just -f evidence/Justfile probe-anchor    # time one native inclusion of a future preprod hash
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

For a prospective run, precommit the registered pools, epoch, reset, immutable checkpoint, authority, clocks and future selection rule before reading any schedules. Confirm each purchase on its settlement ledger before the exclusive cutoff T. Select the first canonical preprod block at or after `preprod_upper_slot(T) + 1`. Its canonical parent must precede that slot. Include its raw hash at metadata label 1261456967 in a native E−2 transaction and verify a later E−2 header and both epoch transitions on that lineage. On the supported whole-second clock E−2 spans T+12 to T+72 s, E−1 begins at T+72 s, the candidate freezes at T+120 s, and E spans T+132 to T+192 s. Capture the immutable point and effective Set inside E. Retain the database, frozen pins and proofs through issuance. [Clock derivation](../evidence/timing.py) · [Native history checks](../evidence/covered.py)

The operator can explore schedules as soon as it learns the external hash, possibly before the index reports it. Acceptance depends on that value being unavailable to the buyer and controller beforehand. The chosen canonical schedule becomes calculable from the effective stake and frozen nonce inputs. The exact first private calculation is unobservable. Withholding, alternative forks and post-reveal grinding remain possible. Waiting for descendants verifies the chosen anchor’s continued membership and adds no secrecy.

## Measured chronology

All times below are UTC on December 11, 2026. Each column describes a different controlled reset. The second used one precommitted anchor, one disposable native network and no policy.

| Milestone | Archived epoch 5, Yaci purchases | Fresh epoch 3 timing probe |
| --- | --- | --- |
| Confirmed small / large purchases, by Yaci block time | 20:05:26 / 20:05:30 | No purchase |
| Exclusive cutoff | 20:08:05 | 22:55:50 |
| First qualifying preprod block, by slot clock | 20:08:08, height 5,517,770 | 22:56:20, height 5,518,252 |
| First positive index response / parent checked | Acquisition timestamps unavailable | 22:56:23.680 / 22:56:24.811 |
| Metadata build, sign and submit call | Host timestamps unavailable | 22:56:24.811–22:56:25.070 |
| Native inclusion / next header | Slots 1864 / 1868 at 20:08:23.4 / 23.8 | Slots 834 / 837 at 22:56:25.4 / 25.7 |
| E−2 ends / candidate freezes | 20:09:17 / 20:10:05 | 22:57:02 / 22:57:50 |
| E begins / ends | 20:10:17 / 20:11:17 | 22:58:02 / 22:59:02 |
| Anchor stability | Sixth successor at 20:10:30. V1 required 2,160. | Canonical pair rechecked after both native transitions. Depth waiting was outside the probe. |
| Certificate, zero payout, positive expiry | All three absent. V1 expiry was first legal Dec 13 at 20:11:17. | No financial operation |

The fresh parent check took 1.131 s after the positive response. The native submission call took 0.259 s. At the subsequent covered header, 36.3 s remained for the required E−2 link. The archived run left 53.2 s. The probe reserves 12 s before beginning submission and verifies both actual headers afterward. A slow provider, missing block, late descendant or rollback can exhaust this window. Record the inconclusive event and preserve its terms. [Timed probe](../evidence/fixture/anchor-timing.json) · [Archived immutable observation](../evidence/fixture/financial/small/observation.json)

## Settlement profiles and time budget

For **new deployments**, use six canonical preprod successors and a 15-minute post-epoch claim window for isolated Yaci integration. Use **2,160 successors and 24 hours** for the public preprod pilot. Both use the real preprod genesis with security parameter 2,160. Six successors deliberately accept more rollback risk for disposable local settlement. Each deployment needs its own authenticated domain, Settings and authority. V1 promises retain their original 48 hours. The new profiles require a versioned interface before funding. [Profile decision](../spec/k0ngo.md#prospective-deployment-profiles) · [Chain authentication](evidence.md#prospective-chain-authentication)

Four adjacent preprod height ranges ending at block 5,518,241 took **49,384, 50,256, 46,215 and 48,335 s** for 2,160 successors. The first six in each took **205, 287, 103 and 176 s**. These use canonical height lookups on a trusted public index and its checked one-second clock. The ideal 20 s per block at genesis `f=0.05` gives 12 hours for 2,160. Operators should budget against observed production and still wait for the actual block count. [Recorded preprod points and HTTP timings](../evidence/fixture/preprod-timing.json) · [Genesis and block sources](sources.md#prospective-timing-observations)

| Budget from T, conservatively charging the full 72 s through the exclusive E−2 end | Local integration | Public preprod |
| --- | ---: | ---: |
| Allowance for depth, accrued alongside the native collection | 7 min | 18 h |
| Post-epoch proof replay / certification allowances | 90 s / 60 s | 15 min / 15 min |
| Confirmation and retry budget for each terminal transaction | 6 min | 1 h |
| Estimated latest claim confirmation / first admissible expiry | T+15 min 12 s / T+18 min 12 s | T+19 h 16 min 12 s / T+24 h 3 min 12 s |
| Remaining claim margin in this estimate | 3 min | 4 h 47 min |

The local depth allowance rounds the slowest observed six-block interval up to a minute and adds two minutes. The public allowance rounds the slowest 2,160-block interval up to an hour and adds four hours. Both estimate certification after the later of native readiness and observed stability. Stage 04 measured about 0.12 s to prove and 0.11 s to verify each short epoch. The existing builder allows 180 s for a confirmation lookup. The local budget allows two attempts, with a fresh state read before retrying. Starting from native genesis, a single local epoch-5 attempt with the two preselected pools budgets 27 minutes through confirmed expiry. Success still requires a real zero and a real positive case. Retain the chosen draw. [Native measurements](../evidence/fixture/pipeline/measurements.json) · [Confirmation implementation](../off-chain/src/transactions.ts)

### Public critical path

The 440 s native collector and its 240 s epoch waits cover short local captures. The revised collector needs bounded wakeups for the longer public lead time and durable storage of the frozen point across the depth wait. Stage 02 freezes the two domains and clocks, stage 03 enforces their windows, and stage 04 implements the distinct history reads. Stages 05 and 09 must each confirm a genuine zero payout and positive expiry on their respective settlement ledgers.

At the December 11 22:52:09 UTC sample, the planning deadline was **December 13 at 18:00 UTC**. Allow 4 h for stages 02–05, 2 h for independent review and fixes, 3 h for frontend and readiness, and 1 h for provider, funded test wallet, release preparation and contingency. These ten hours are engineering estimates. For the public run, select one new epoch 32 and both registered pools before observing their schedules. Its native genesis leaves 29 min 48 s until T. Use the first 15 min to record the checkpoint, activate the authenticated deployment and issue offers. Target both confirmed purchases at least five minutes before T. [Official deadline](https://alwaystrue.io/terms-hackathon) · [Reproducible calculator](../evidence/timing_study.py)

| UTC milestone | Earliest under these allowances | Latest allowing 3 h after expiry confirmation for review, packaging and submission |
| --- | --- | --- |
| Native genesis | Dec 12 08:53 | Dec 12 13:27 |
| Target purchase confirmations | Dec 12 09:08–09:17:48 | Dec 12 13:42–13:51:48 |
| Exclusive cutoff | Dec 12 09:22:48 | Dec 12 13:56:48 |
| E ends and claim opens | Dec 12 09:26 | Dec 12 14:00 |
| Depth / certification / confirmed claim budget | Dec 13 03:24 / 03:39 / 04:39 | Dec 13 07:58 / 08:13 / 09:13 |
| First expiry / confirmed return budget | Dec 13 09:26 / 10:26 | Dec 13 14:00 / 15:00 |

This leaves **4 h 34 min** of schedule margin at the sample time. The latest start for the full ten-hour preparation is Dec 12 03:27 UTC. Even an immediate new v1 purchase would expire after the deadline. Recompute with `timing-plan --as-of <UTC>`. Slower production, an unready wallet/provider, review findings, a missed inclusion or an unfavorable draw can still prevent completion. If frontend work consumes the public purchase window, the bounded alternative needs separate authorization after a reviewed core, funded dedicated wallets, authenticated deployment and working history/submission access are ready. Start the new purchase, future-anchor inclusion and epoch freeze under that authorization while frontend work continues, then wait for actual depth and both confirmations. Otherwise report the results achieved by the deadline and finish the public run later. The archived epoch is closed.

## Measurements

The Linux x86-64 run used an Intel Core i5-12600K. Each historical bundle is 52,840 bytes, including 48,000 bytes of proofs. Generation and verification ran as separate processes. Times below are wall-clock seconds. Peak RSS is the Linux child-process high-water mark. [CPU times, search history and measurements](../evidence/fixture/measurements.json)

| Workload | Records | Eligible | Generate | Verify | Peak RSS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Small pool, epoch 5 | 600 | 0 | 0.064 s | 0.053 s | 19,984 KiB |
| Large pool, epoch 5 | 600 | 124 | 0.091 s | 0.055 s | 19,984 KiB |
| Fixed-nonce scaling workload | 432,000 | — | 41.559 s | 34.897 s | 19,984 KiB |

The scaling process generated and verified 38,016,040 bytes across distinct inputs using the same test key and fixed nonce. It used 80.58 CPU seconds. Its temporary stream has a separate digest domain. The workload measures public-epoch-sized computation without asserting a public-network event.
