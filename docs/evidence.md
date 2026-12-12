# Native leadership evidence

**Gate R passed for the controlled Conway profile.** Epoch 5 yielded zero and 124 eligible slots for two positive-stake pools. The public replay uses a historical test-only authority pin. [Feasibility report](praos-feasibility.md) · [Evidence component](../evidence/Justfile)

## Claim to establish

For an identified pool and complete epoch on the declared chain, every leadership evaluation is valid and none grants eligibility. Observed absence of blocks cannot establish this claim.

The local CLI freezes authenticated context, verifies all 600 native proofs and issues a domain-bound Ed25519 certificate. At revision `07ef8b24b059d1705a0d50ba3cd01fe7c87fdc19`, Yaci confirmed two funded v2 purchases before the cutoff for epoch 5 on the covered chain, `k0ngo-native-conway`. Public preprod supplied the future entropy block. The small pool had zero eligible slots and its beneficiary received 20 ADA. The large pool had 124 eligible slots and its provider recovered 20 ADA at expiry. Separate evidence fixtures exercise simulated purchases on both profiles. Funded public preprod settlement and browser-wallet consent remain pending. [Confirmed Yaci measurements](../evidence/fixture/financial-v2/measurements.json) · [Operator CLI](../evidence/pipeline.py)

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

## Prospective chain authentication

| Role | Trusted observation and required binding for a new deployment |
| --- | --- |
| Covered chain | The operator’s pinned Conway node validates genesis and the externally recorded immutable checkpoint on the named reset. At one immutable point in E it supplies nonce, Set, denominator, effective VRF key, era and slot clock. Check native metadata, the later E−2 header and both epoch transitions on that lineage. |
| Settlement | A single trusted connection supplies the genesis, era clock, tip, canonical purchase block, transaction membership, finite validity interval and actual Active output derived from the authenticated deployment and seed. Check that the entire interval fits before the cutoff and recheck inclusion before signing. For Yaci pin the actual Shelley genesis digest, magic 42, system start, slot length and canonical block-one hash before funding. A reset requires a new deployment. For preprod use the published genesis, magic 1 and the Shelley checkpoint at slot 86400. |
| Entropy | The authorized preprod reader authenticates the same preprod genesis, clock and checkpoint for both profiles. Select the first block at or after the deployment-derived cutoff’s preprod slot plus one. Verify the canonical block at its height and its parent’s hash, height and slot. Recheck canonicality and the profile’s actual successor count before certification. |

Map the covered cutoff to the greatest settlement slot boundary at or before
it, and epoch end to the least boundary at or after it. Both supported settlement
clocks currently have one-second slots. Yaci counts from its verified local
system start. Preprod counts from its Shelley segment. The entropy selector
always uses the **preprod** slot mapping, including for a Yaci purchase.
Compare the Yaci purchase and preprod reveal by authenticated UTC times.
Prove ancestry separately on each ledger. When both roles use preprod,
also verify the purchase block’s ancestry through the anchor. A clock, era,
reset, ancestry or source disagreement leaves the event inconclusive.
For a new local sale the verifier must actually see the canonical Active
output before cutoff and retain its receipt time, transaction, block and
reset for later rechecking. A controller can backdate or restart Yaci.
An archived block’s assigned slot does not timestamp the verifier’s first read.

In the archived local run the Yaci cutoff was slot 2307 and the corresponding
preprod cutoff was 141336485. The archive pins Yaci block one
`8e42fc33ec03ce52bdf6ee5781844f3f2d9faa95eea8d4a40f1cda7b992ec4f1`.
The two purchase slot/time pairs place slot zero at 19:29:38 UTC. Its original
raw Yaci genesis digest is unavailable. A later controls reset had slot zero
at 19:49:30, Shelley digest `78d59530f2fda4744935aafcc3d92bebf84874aad71a79460bfe58b6f18687ee`
and immutable block one `0ac2aea6a3ac11b889496a35e9d4c04c4c6136cef6be9b8690b403c0faa7a94e`.
The archived v1 manifest pairs Yaci settlement with a preprod deployment
genesis. It records the failed issuance. Revised admission must reject that
pair before funding. A claimant’s receipt alone cannot authenticate the purchase.
[Archived release](../evidence/fixture/financial/release.json) · [Confirmed receipts](../evidence/fixture/financial/measurements.json)

The six-successor local and 2,160-successor public policies both authenticate
preprod’s genesis security parameter as 2,160. Use separate attestor keys
and versioned domains. A local certificate must fail on every preprod profile.
The evidence CLI selects the signing domain, purchase reader, entropy depth
and clocks from the independently installed release. The local observer checks
Yaci Store and the node serving its era summaries before recording a purchase. [Profile decision](../spec/k0ngo.md#prospective-deployment-profiles) · [Timing budget](praos-feasibility.md#settlement-profiles-and-time-budget)

## V2 evidence boundary

The public Go codec accepts one bounded JSON object on stdin. The commands
`v2-deployment-cbor`, `v2-deployment-id` and `v2-event-bytes` return a JSON
hex string. The Python operator bindings call those same codecs. The legacy
commands keep the v1 domain. A bare v1 policy file omits the settlement
selector and cannot supply provenance for a v2 release. Retain the original
archives under their own version. [Wire implementation](../evidence/public_wire.go) ·
[Profile and time checks](../evidence/profile_v2.py)

The event-level observation records the source revision, profile and D, the
covered reset, checkpoint and immutable acquisition point in E, the preprod
identity, selected anchor and parent, native inclusion, subsequent native
header and both epoch transitions. Freeze that common record once before
generating proofs. Keep later canonical-depth observations and each policy's
purchase history outside its frozen digest, so that additional confirmations
or another policy do not alter a common fact. The attestor preserves the captured
API version in that digest. On refresh it validates the source response, compares the
complete block, parent, checkpoint and configured adapter, and reports the current
API version with issuance. V2 also records it with the depth observation. Record the first public anchor
visibility, native inclusion, predictability boundary, epoch end, depth
confirmation, issuance and terminal confirmations separately.

Before issuing the shared certificate the attestor verifies a genuine
pre-cutoff acceptance on the specified settlement ledger. Its confirmed
Active output must match the fact's D, profile through D, pool, epoch and
attestor key. Each sale has its own auditable acceptance record, including
policy ID, seed, confirmed Active
output and canonical block. The local observer also retains its first receipt
time on a trusted UTC clock. Custody of that record and the release pins
belongs to the independent observer. A claimant-supplied JSON file cannot
establish ledger membership. The wire fixtures exercise all three clocks and
both signature domains. The v2 pipeline archives also carry signatures
issued after full native scans.
[Profile verification](../evidence/test_profile_v2.py) · [Verifier profiles](../spec/interfaces.md#clock-purchase-and-anchor)

### V2 operator setup

Use an owner-controlled event directory per deployment, pool and epoch. Install
the event selection before schedules are known. The observer owns its clock,
source configuration, first observations and signing process. Multiple funded
policies can select the same frozen event. Linux, Python 3.11+, OpenSSL 3,
the pinned Go module, node 11.0.1 / CLI 11.0.0.0 and Aiken
v1.1.24+bacbeb3 are the supported tools. Build the verifier with
`just build-evidence` and the blueprint with `just build-on-chain`.

| Operator input in `K0NGO_AUTHORITY` | Contents |
| --- | --- |
| `release-pins.json` | Independently installed `profile`, `deploymentId`, `templateHash`, `attestorKey`. Use the release operator's admitted manifest and dedicated public key. |
| `policy.json` | Exact keys `version` (integer 2), `deployment` (the manifest's public deployment), `deploymentId`, `pool` (28-byte lowercase hex), `epoch` (canonical decimal string), `templateHash`, `attestorKey`. The CLI recomputes D and checks the pins. |
| `history.json` | Exact keys `preprodApi`, `preprodUrl`, `preprodConfig`. Profile 1 additionally requires `yaciGenesis`, the path to the **original raw** Shelley genesis of its settlement node. File paths can be relative to the event directory. |
| `acceptance.json` | The public transaction locator `{"acceptanceTx":"…","seed":{"txId":"…","outputIndex":0}}`. The operator derives H by applying the admitted v2 blueprint to the deployment and original seed. Supply the relevant locator for each policy. |
| `sources.json` | After native inclusion, install `coveredNode`, `vrfVkey`, `bootSlot`, `inclusionSlot`, `inclusionTx`. The historical reader proves these locations against the validated native database. |
| `K0NGO_ATTESTOR_KEY` | Path to the dedicated, owner-only Ed25519 PEM on the signing host. The pool operator separately supplies an owner-only VRF signing-key path to `prove`. |

At release admission use `checkManifestV2` to authenticate the Settings policy
and declarations. Compare the central blueprint with the installed template pin.
The v2 public test examples include an event policy and an example pins file for
each profile. Distribution of operational pins requires a trusted channel.
[Release admission](../off-chain/src/release-v2.ts) · [Example policy](../evidence/fixture/v2/yaci/small/policy.json) · [Example pins](../evidence/fixture/v2/yaci/release-pins.json)

For either profile, `preprodApi: "blockfrost"` selects the authority's
Blockfrost-compatible endpoint. Profile 2 uses that same endpoint for purchase
and entropy. The Python reader accepts a private `K0NGO_PREPROD_PROJECT_ID`
for official preprod projects on `https://cardano-preprod.blockfrost.io/api/v0`.
Select Demeter explicitly with `--demeter` or supply the same
`DEMETER_API_KEY` and project ID in an operator process. The local scenario uses
`--demeter` for its authenticated `anchor`, `freeze` and `attest` processes.
This binds the header to `https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0`.
The pipeline removes the credential from its environment before launching
native helpers. The history files contain the public base URL. [Demeter authentication](https://demeter.run/docs/blockfrost)

Profile 1 also supports `preprodApi: "koios"` with the canonical preprod
Koios v1 base for entropy. `preprodConfig` names an independently installed
node configuration containing the canonical Byron and Shelley genesis hashes.
Both readers verify the magic, security parameter, era clock and canonical
height-46 Shelley checkpoint. [Preprod configuration](https://book.world.dev.cardano.org/environments/preprod/config.json) · [Reader implementation](../evidence/history_v2.py)

For Yaci, the observer reads the authorized local `INDEXER_URL` and
`OGMIOS_URL` from the environment or the public root `.env`. Use the
settlement Store and the Ogmios instance for its backing node. The persistent
Yaci dev target publishes both keys. An ephemeral test owner can supply them
directly to the observer. Missing connections return INDETERMINATE.
Ogmios v7 supports stateless HTTP POST
on the same host and path as the WebSocket URL. The observer corroborates
the node's start time and tip against the raw genesis, block one and
canonical Store height. The selected one-second era must cover the full
half-open purchase interval. [Ogmios v7 HTTP interface](https://github.com/CardanoSolutions/ogmios/blob/v7.0.0/server/src/Ogmios/App/Server/Http.hs) · [Era reader](../evidence/era_observer.py)

### V2 purchase, generation and issuance

1. For a Yaci purchase, run `python3 evidence/pipeline.py observe` while the
   accepted output is unspent and before the cutoff. The reader checks the
   canonical path from block one, transaction membership and validity bounds,
   the unique funded Active output and its exact unspent reference. It reads
   UTC **after** these checks. It stores the first receipt under
   `observed/<acceptanceTx>-<policyId>.json`. Protect this directory from
   claimant writes. A late first read fails. Subsequent issuance rechecks
   history and the stored receipt even if the policy has since resolved.
   Preprod settlement establishes the purchase through canonical history
   leading to the precommitted anchor parent.
2. Run `python3 evidence/pipeline.py anchor` after the preprod entropy target
   becomes available. It locates the first qualifying canonical block, checks its
   parent and writes `entropy-seen.json` exactly once. Submit the returned
   `anchor.hash` on the covered chain in E−2 and record the inclusion locator.
   The verifier independently checks selection and native inclusion at freeze.
3. With the native immutable point in E, run `freeze`, then give the operator
   `policy.json`, the public release pins and the three public frozen files.
   `prove` accepts the authorized pool key path. `verify` scans the submitted
   proof stream to EOF for both K=0 and K>0. The 52,840-byte native format,
   file limits and exit codes are described below.
4. After the epoch ends, run `attest` with the authorized key. It verifies the
   bundle, canonical purchase, native lineage, anchor and **every** required
   successor link. Insufficient depth returns exit 3 with
   `condition="awaiting_anchor_depth"` and the observed and required counts.
   Retry after the chain advances. Both inspection and archive import check
   an accompanying certificate before starting the native scan.
5. `audits/<acceptanceTx>-<policyId>.json` keeps the full accepted datum,
   recipient address as Plutus Data CBOR, quote, payout, validity bounds,
   block, first issuance, depth observation and certificate hash per policy.
   A retry preserves the first receipt. The certificate carries the shared
   event under `K0NGO/EVENT/2`. The deployment and signer determine its
   settlement domain. Only a verified zero fact qualifies for Claim.

```sh
python3 evidence/pipeline.py freeze
python3 evidence/pipeline.py prove "$OPERATOR_VRF_KEY_PATH" pool.slots
python3 evidence/pipeline.py verify pool.slots
python3 evidence/pipeline.py attest pool.slots event.json
python3 evidence/pipeline.py inspect pool.slots event.json
python3 evidence/pipeline.py export pool.slots public-archive event.json
python3 evidence/pipeline.py import public-archive
```

The issuer caps each command at 30 seconds and each HTTP read at 256 KiB
and three seconds. It checks up to 8,192 headers per ancestry walk.
Blockfrost and Koios supply at most 100 successors per page. Yaci Store
2.0.7 serves canonical heights individually. A source that cannot deliver
the required range within those limits gives an inconclusive result.
SIGINT and SIGTERM cancel issuance. The observer stores private records
locally and the browser can transfer the hashed public archive.
[Yaci transaction history](https://github.com/bloxbean/yaci-store/blob/v2.0.7/stores-api/transaction-api/src/main/java/com/bloxbean/cardano/yaci/store/api/transaction/service/TransactionService.java) · [Yaci unspent outputs](https://github.com/bloxbean/yaci-store/blob/v2.0.7/stores-api/utxo-api/src/main/java/com/bloxbean/cardano/yaci/store/api/utxo/service/UtxoUtil.java)

### V2 reproduction

Run `just test-evidence` for offline replay. A separate verifier can import
a signed example using public pins installed from a trusted checkout.

```sh
just build-evidence
profile=evidence/fixture/v2/preprod
export K0NGO_AUTHORITY="$(mktemp -d)"
mkdir "$K0NGO_AUTHORITY/frozen"
cp "$profile/release-pins.json" "$profile/small/policy.json" "$K0NGO_AUTHORITY/"
cp "$profile/small/"{context,observation,pins}.json "$K0NGO_AUTHORITY/frozen/"
python3 evidence/pipeline.py import "$profile/small"
```

With the pinned Haskell binaries on PATH, run one native integration at
a time and use a fresh export path. These commands use disposable test
authorities and simulate the funded settlement outputs. The first creates
a fresh native chain and uses a loopback preprod index. The second reads
real public preprod entropy, and depends on timely block production,
indexing and native inclusion. The third accepts an explicitly authorized
historical **test** node and public observation locator. It reopens a copy of
the validated DB and generates proofs with that test operator's keys.

```sh
just build-on-chain
just -f evidence/Justfile live-v2 build/runs/local
just -f evidence/Justfile live-v2 build/runs/public-entropy --public-entropy "$PREPROD_NODE_CONFIG"
just -f evidence/Justfile live-v2 build/runs/historical --history "$TEST_NODE" "$TEST_OBSERVATION"
```

### Measured v2 runs

The verifier checked all 600 slots per pool against its registered key and
positive effective stake. The native runner compared the complete winning
slot lists with `cardano-cli query leadership-schedule` before issuance.
Each proof stream is 52,840 bytes. Each signed JSON certificate is 988 bytes,
including the signature over a 330-byte event message.

| Settlement profile and covered epoch | Pool | Eligible slots | Generate (s) | Verify (s) | Attest (s) |
| --- | --- | ---: | ---: | ---: | ---: |
| Yaci, fresh native epoch 3 | Small | 1 | 0.110 | 0.101 | 18.590 |
| Yaci, fresh native epoch 3 | Large | 127 | 0.111 | 0.100 | 18.835 |
| Preprod, historical native epoch 5 | Small | 0 | 0.115 | 0.106 | 0.252 |
| Preprod, historical native epoch 5 | Large | 112 | 0.117 | 0.105 | 0.257 |

Times are per invocation on an Intel Core i5-12600K, Linux x86-64, with
Go 1.27.4, Python 3.12.3 and OpenSSL 3.0.13. Attestation includes a new
native scan and source checks after the depth is available. The Yaci-profile
run waited on public Koios. Both pools were selected before the cutoff.
The first qualifying preprod block was height 5,518,523. Its hash entered
native block slot 759, and the signer checked six canonical successors.
Both pools received positive certificates. Their settlement purchases and
Ogmios responses were simulated. One earlier attempt missed the E−2
inclusion window and stopped before issuance.
[Local-profile measurements](../evidence/fixture/v2/yaci/measurements.json)

The preprod-profile run reopened the historical native database. It used
simulated purchase and entropy history, including 2,160 linked successors,
to exercise issuance and verify the zero certificate. A separate public
read found 742 successors of the historical native run's actual anchor at
the time of checking. Another older public block supplied a complete
2,160-link ancestry sample. The public fixtures establish native results
and wire compatibility. A preprod purchase and payout require their own
confirmed settlement transactions. The supported native epoch has 600 slots.
[Preprod-profile measurements](../evidence/fixture/v2/preprod/measurements.json) · [Native reference](praos-feasibility.md)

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

## V1 local evidence commands

From the repository root, run `just build-evidence` and `just test-evidence`.
The offline suite replays the original Haskell vectors, imports both signed
archives, and exercises the four verification outcomes. The signing host runs
Linux with Python 3.11+, OpenSSL 3 and the pinned Go verifier. A live freeze
also needs the node 11.0.1 release binaries on PATH. Issuance needs Aiken
v1.1.24+bacbeb3 and the project blueprint generated by `just build-on-chain`.
[Native versions](sources.md#stage-01-native-references) · [OpenSSL Ed25519 signing](https://docs.openssl.org/3.0/man1/openssl-pkeyutl/)

Each operator command takes one event directory from `K0NGO_AUTHORITY`.
Install its policy and authority files through a trusted channel before
accepting any submissions. A fresh directory is needed for a different
pool, epoch or deployment. This example imports the small pool's historical
test archive using the pins from a trusted checkout.

```sh
just build-evidence
sample=evidence/fixture/pipeline/small
export K0NGO_AUTHORITY="$(mktemp -d)"
mkdir "$K0NGO_AUTHORITY/frozen"
cp "$sample/policy.json" "$K0NGO_AUTHORITY/"
cp "$sample/context.json" "$sample/observation.json" "$sample/pins.json" "$K0NGO_AUTHORITY/frozen/"
python3 evidence/pipeline.py import "$sample"
```

| File in the event directory | Origin and contents |
| --- | --- |
| `policy.json` | Install the release’s full Deployment, independently approved deployment ID and V3 template hash, pool, epoch and snapshotted attestor public key. Version is the number 1. The field names and encodings are illustrated in the [public example](../evidence/fixture/pipeline/small/policy.json). |
| `sources.json` | Local operator configuration. Fields are `coveredNode`, `vrfVkey`, `bootSlot`, `inclusionSlot`, `inclusionTx` and `preprodUrl`. Slots here are JSON integers. The transaction ID is 32 bytes in lowercase hex. Paths may be absolute or relative to the event directory. |
| `acceptance.json` | An individual policy locator with `acceptanceTx` (32-byte hex) and `seed` containing `txId` (32-byte hex) and `outputIndex` (integer 0–65535). The seed comes from the accepted offer. The CLI derives the policy ID from it. |
| `frozen/` | The first successful freeze publishes the exact context, observation and pins atomically. Its local source-configuration digest is checked again at issuance. A second freeze refuses to replace this directory. |
| `audits/<acceptanceTx>.json` | Separate acceptance record with the seed, applied policy ID, validity range, block, transaction index, Active output index and datum hash. It stays outside the reusable fact. |

`coveredNode` names the controlled node directory containing its validated
genesis files, `config.json`, `node.sock` and `db/immutable/` in the layout
used by Gate R. `vrfVkey` is a public Cardano verification-key envelope.
`bootSlot` locates the original immutable header used in the reset ID.
`inclusionTx` and `inclusionSlot` locate the native transaction that carries
the preprod entropy at label 1261456967. These locations are checked against
the actual immutable block bodies and headers. The covered clock is 100 ms
per slot. [Controlled-node layout](../evidence/network.py) · [Native history reader](../evidence/covered.py)

`preprodUrl` is the operator’s Blockfrost-compatible preprod API base.
Use HTTPS for a remote service. HTTP is supported on literal loopback for a
local index. The optional `K0NGO_PREPROD_PROJECT_ID` is supplied privately
to the attestation process. Redirects are disabled. The adapter checks
network magic, system start, the canonical Shelley checkpoint by height 46, slot 86400 and hash
and the one-second era that covers the purchase and anchor. It relies on
the configured index for canonical block, transaction and UTxO responses.
The frozen anchor retains the exact provider version, including bounded SemVer
prerelease and build identifiers. Confirmation records the version returned by
the new read and rechecks the original chain identity.
[Preprod reader](../evidence/settlement.py) · [Provider API](https://docs.blockfrost.io/)

### Freeze, prove and certify

1. During the covered epoch, run `freeze` against a stable immutable tip.
   Gate R uses a peerless reader of the validated database. The command brackets
   the Set stake, active denominator, effective VRF registration, nonce,
   version and clock reads at that point. If the point moves, retry while
   the target epoch is available. The frozen observation includes the
   canonical preprod anchor and parent, native metadata inclusion, its later
   E−2 descendant and both epoch transitions.
2. Give the pool operator only the public policy and frozen context files.
   On the operator host, `prove` takes the path to the owner-only,
   explicitly authorized `VrfSigningKey_PraosVRF` envelope for that pool.
   The generator checks the derived public key against the effective
   registration. The secret stays on that host.
3. Run `verify` on the submitted bundle. Both valid outcomes include all
   600 ordered native checks and the exact eligible slot list. For issuance,
   make the authorized Ed25519 PEM available through `K0NGO_ATTESTOR_KEY`.
   `attest` rechecks the covered lineage and canonical preprod reads, requires
   2,160 linked successor blocks after the anchor, rechecks the canonical anchor,
   depth endpoint and tip, and checks the timely confirmed
   Active output for the applied policy. It follows parent hashes from that
   acceptance through the designated preprod entropy block. It publishes the signature only
   after the complete native scan succeeds. The signature over a positive
   result is inspectable and cannot authorize a payout.
4. Use `export` to collect public files or `import` to validate a received
   directory against independently installed pins. `inspect` verifies a
   detached certificate with the selected policy and accompanying proof bundle.
   A browser can transfer these public files. The CLI performs signing locally.

```sh
python3 evidence/pipeline.py freeze
python3 evidence/pipeline.py prove /private/operator/vrf.skey pool.slots
python3 evidence/pipeline.py verify pool.slots
python3 evidence/pipeline.py attest pool.slots event.json
python3 evidence/pipeline.py inspect pool.slots event.json
python3 evidence/pipeline.py export pool.slots public-archive event.json
python3 evidence/pipeline.py import public-archive
```

Generate a fresh dedicated signing key in an ignored operator directory.
Set `K0NGO_ATTESTOR_KEY` to a new file path first. The following command
creates an unencrypted, owner-only Ed25519 key. Shell noclobber protects an
existing identity. Authorize its 32-byte raw public key through the deployment
and Settings procedure before use.

```sh
(
  umask 077
  set -C
  openssl genpkey -algorithm ED25519 > "$K0NGO_ATTESTOR_KEY"
)
openssl pkey -in "$K0NGO_ATTESTOR_KEY" -pubout -outform DER | tail -c 32 | xxd -p -c 32
```

### Formats and operating limits

The bundle is exactly 52,840 bytes. Its header is ASCII `K0NGO-R1` and the
32-byte SHA-256 of the exact context bytes. Each of the 600 records is an
eight-byte big-endian slot followed by an 80-byte draft-03 proof. Size,
version, context and every slot number are checked before the first VRF
operation. A certificate contains exactly `event` and `signature`. The
signature is 64 raw bytes in lowercase hex. The canonical message is
reconstructed from typed fields using the shared v1 codec. JSON whitespace
does not enter the signed message. Archive digests cover exact file bytes,
including their final newline. [Event encoding](../spec/interfaces.md#signed-reusable-event)

An optional certificate travels alongside `proofs.slots`, `policy.json`,
`pins.json`, `context.json`, `observation.json` and `sha256.json`. A receiver
can recompute every listed SHA-256 with `sha256sum`. Import compares the
four authority files to its local copy, checks the archive digests, verifies
the submitted signature if present and replays the complete proof. The
self-reported manifest alone cannot authenticate a source.

| Result | Exit | Meaning |
| --- | --- | --- |
| `VALID_K_ZERO` | 0 | Every native proof verified. No slot was eligible. |
| `VALID_K_POSITIVE` | 0 | Every native proof verified. At least one slot was eligible. |
| `INVALID` | 2 | A public input failed its structure, binding, proof or signature check. |
| `INDETERMINATE` | 3 | A required authority, input, tool, confirmation or live observation was unavailable or inconsistent, or the operation was cancelled. |

The operator CLI admits regular input files. Certificate and context limits
are 8 KiB each. The frozen observation limit is 128 KiB. HTTP reads are
limited to 256 KiB per response with a three-second socket timeout budget.
A transient GET failure permits one retry within that budget. Each command
has a 30-second deadline and handles SIGINT/SIGTERM. The local history reader
checks every header link from the retained deployment checkpoint to the
frozen acquisition point, with a limit of 8192 headers and 16 MiB of framed
header bytes. It accepts up to 32 MiB of secondary indexes in a directory of
at most 32,768 entries. The acceptance-to-anchor-parent path can span up
to 8192 preprod blocks. A capture outside those limits is inconclusive.
Proof and certificate output paths must be fresh. [Parser and deadlines](../evidence/pipeline.py) · [Native preflight](../evidence/main.go)

### Reproduce the measured roundtrip

Run one native integration at a time. Put the pinned node and CLI on PATH,
build the central blueprint and choose a fresh output directory. The target
starts its own disposable native node and removes its temporary keys and DB
after export.

```sh
just build-on-chain
just -f evidence/Justfile live-pipeline build/runs/attestation
```

The historical test exported a real native metadata block and full, signed
schedules for epoch 3. The majority pool had 125 eligible slots and the small
pool had zero. Both agreed with the independent Haskell CLI. The preprod
responses, entropy value, seed locators and Active outputs in this test were
simulated. Each run creates a fresh reset and keys, so eligible counts can
change. The public test identity was discarded. [Measured durations and sizes](../evidence/fixture/pipeline/measurements.json) · [Native inclusion block](../evidence/fixture/pipeline/inclusion.cbor) · [Signed zero example](../evidence/fixture/pipeline/small/certificate.json)

The sample ran on an Intel Core i5-12600K with Go 1.27.4, Python 3.12.3 and
OpenSSL 3.0.13. Each time below is one complete CLI invocation per pool.
Both bundles were 52,840 bytes and each certificate was 976 bytes.

| Pool | Eligible / checked | Generate | Verify | Attest with loopback index |
| --- | ---: | ---: | ---: | ---: |
| Small | 0 / 600 | 0.115 s | 0.107 s | 0.214 s |
| Large | 125 / 600 | 0.117 s | 0.106 s | 0.219 s |

These measurements cover the 600-slot profile. Gate R's separate
432,000-input fixed-nonce experiment measures scaling and supplies no native
public-network event. [Gate R measurements](praos-feasibility.md#measurements)
