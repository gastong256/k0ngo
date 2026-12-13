# K0NGO protocol interfaces

## V2 deployment profiles

Version 2 covers a complete epoch on the authenticated `k0ngo-native-conway`
reset. Both profiles use a future canonical preprod block for entropy.
The settlement ledger owns the policy UTxO, acceptance and payments.

| Profile ID | Settlement and slot origin | Preprod entropy successors | Claim duration after epoch end |
| --- | --- | ---: | ---: |
| 1, isolated integration | Yaci magic 42, slot 0 at its authenticated Shelley start | 6 | 900,000 ms |
| 2, public pilot | Preprod magic 1, slot 86400 at 1655769600000 ms | 2,160 | 86,400,000 ms |

Version and profile ID select these constants, the native Gate R rules below
and the entropy algorithm. Only the authenticated deployment selects a profile.
Reject unknown IDs and overrides supplied by a quote, manifest extension,
connection URL or environment flag. The six-block stability choice applies
only to isolated testing. Operators budget time for acquisition, verification,
confirmation and retry. Certification requires the actual count on the selected
canonical chain. [Machine-readable profiles](../protocol/v2/profiles.json) ·
[Gate R measurements](../docs/praos-feasibility.md#settlement-profiles-and-time-budget)

### State, money and Settings

Both profiles adopt every row and funding rule of the financial transition
table, including full payment and stake credentials. The tagged receipt
version for v2 is **2**. The provider consumes its one-shot seed and signs
Issue. The named buyer signs Accept. The provider can sign Cancel for an
unaccepted Offer at any time on its settlement segment. Anyone can submit
Claim or Expire for the fixed recipient. The first confirmed spend wins a
race. The one-shot mint, authentic input, paired terminal burn and unique
continuation rules below apply to each instance. [Transition table](../protocol/v1/transitions.json) ·
[Identity and mint](#deployment-and-authentic-state) · [Accounting](#money-authorization-and-races)

The reserve contains exactly 20,000,000 lovelace and one `K0` token. Accept
pays 3,000,000 to the provider and 2,000,000 to the service. Claim pays the
beneficiary the entire reserve. Cancel and Expire pay it to the provider.
The full address, ADA-only value and exactly one tagged output for each
(version, applied script hash H, payment kind) attribute every payment.
An explicitly declared top-up belongs to that output's recipient. External
inputs pay top-ups, fees and change. Two policies can share a beneficiary,
fee address or certificate. Each policy still requires its own receipts.

Issue and Accept authenticate the unique typed ContractsLibrary Settings
instance using the NFT, full address, inline current datum and reference
rules below. Require `paused=false` and agreement among Settings.current,
D, the deployment attestor and the quoted key. Pin the entire Terms in the
Active continuation. Exits use those original terms, without consulting
Settings. Rotate an authority by installing a new deployment with fresh
Settings and a new D. The old instance can pause admission or close while
its outstanding policies retain their own claim and expiry paths.
[ContractsLibrary Settings](#authority-settings-and-chain-identity)

### V2 wire format

The integer, hex, address, CBOR and signature rules in the v1 Data ABI
also apply to v2. File readers bound certificates and individual deployment
wire objects to 8 KiB and public release manifests to 64 KiB before decoding.
The CLI and browser file reader require UTF-8 JSON with unique decoded member
names in each object. Escapes in a member name do not give it a second identity.
All profile IDs, versions and results are small integer
enums. Other public wire quantities are canonical decimal strings, except
the library Settings seed output index (0..65535) and apply delay (a
nonnegative JavaScript-safe integer in milliseconds). State H is the V3
hash after applying the *released* v2 program to Deployment then the
provider seed. The release pins the **unapplied** V3 template hash.

| Type | Plutus Data in field order |
| --- | --- |
| Deployment | 0[2, profile, templateHash28, settingsPolicy28, attestorKey32, settlementGenesis32, settlementOriginMs, settlementCheckpointHash32, coveredReset32, systemStartMs, checkpointSlot, checkpointHash32, feeAddress] |
| Event | 0[2, profile, deploymentId32, settlementGenesis32, coveredReset32, pool28, epoch, firstSlot, endExclusive, vrfKeyHash32, contextDigest32, evidenceDigest32, anchorHash32, 2, attestorKey32, result] |
| Receipt | 0[2, policyId28, kind, topUpLovelace] |
| Terms, Offer, Active, Settings.current, MintAction and non-Claim spend actions | Same ordered fields and constructors as the v1 Data ABI |
| Claim | 2[Event as defined above, signature64] |

D = SHA-256(ASCII `K0NGO/DEPLOY/2` followed immediately by
`serialiseData(Deployment)`). Sign ASCII `K0NGO/EVENT/2` followed by
`serialiseData(Event)` using ordinary detached Ed25519. The v2 verifier
version (the integer before the attestor key) selects the Gate R VRF, E34
predicate, full native scan and the v2 prospective rule. The reusable fact
carries the actual effective key hash, SHA-256 of the exact historical
context bytes, SHA-256 of the complete proof bundle and the selected entropy
header hash. The context includes the shared observation digest. Its exact
bytes, including the source version and chain points, must be retained for
replay. Result 0 means VALID_K_ZERO and 1 means VALID_K_POSITIVE. Verify
signer and all policy selectors against the applied Deployment and authentic
Active. Only 0 can authorize a payout. INVALID and INDETERMINATE stay unsigned.

Funding fixes the named pool, epoch, deployment and selection rules. Future
Set stake, nonce, effective key, anchor and proof digests have no placeholder
values in the offer. Record policy ID, accepted recipient, quote, payout and
purchase history per policy, outside the signed fact. The measurement archive
uses v1 native contexts. The v2 wire fixtures combine them with test-only
keys and declarations to exercise serialization. [Aiken types and predicates](../on-chain/lib/k0ngo/v2.ak) ·
[Mesh codecs](../off-chain/src/protocol-v2.ts) · [Go event codec](../evidence/certificate.go) ·
[Golden vectors](../protocol/v2/vectors.json)

### Release and provider admission

The public manifest has exactly `{deployment, deploymentId, settlement, settings}`.
`settings` contains the library seed `{txHash, outputIndex}`, proposal/apply
payment key hash `authKeyHash` and `applyDelay`. Recompute the library's typed
Settings policy and enterprise address. Authenticate possession of the distinct
32-byte Ed25519 attestor public key before activating the release. Install
the expected (profile, D, templateHash, attestorKey) from the release operator
through an independent trusted channel. Check the entire deployment digest
and each pin. Allocate separate signing keys and Settings seeds to local, public
and legacy releases. An operator controls that separation across installations.

For profile 1, `settlement` is exactly `{name:"yaci", blockOneHash}`. Require
blockOneHash equal to settlementCheckpointHash, the BLAKE2b-256 digest of
the **original raw Shelley genesis file bytes** equal to settlementGenesis,
and the real block at canonical height one equal to that checkpoint. Verify
magic 42, k=100, one-second slots from the integral-second Shelley start and
the checkpoint's slot/time. Reject either canonical preprod identity pin on
this profile. For profile 2, `settlement` is exactly `{name:"preprod"}`. Pin
the preprod Shelley and Byron genesis digests below, security parameter 2,160,
Byron start 1654041600000 ms, and the canonical height-46 Shelley header at
slot 86400. settlementOriginMs and settlementCheckpointHash must match this
Shelley point. For both profiles verify the applicable era and clock cover
the whole transaction. A Yaci reset requires new public parameters and D.
An archive missing its original raw genesis cannot establish a new deployment.

Use one trusted settlement connection for canonical history, Settings,
state UTxOs, signing checks and submission. Recheck its identity, tip, era
horizon and validity window before signing and submitting. An independently
pinned local node configuration can provide the genesis digest when a service
provides only parsed fields. Confirm that its canonical point and the index
serving the transaction agree. A JSON reserialization cannot reconstruct
the raw genesis pin. Verify the wallet's full address, chosen inputs and
testnet network ID. CIP-30 ID 0 alone leaves the specific ledger unknown.
Plutus receives script parameters, credentials and validity times. A clone
with identical history, parameters and keys can accept the same signature.
[Release checks](../off-chain/src/release-v2.ts) · [Wallet network ID](https://cips.cardano.org/cip/CIP-0030)

The v2 CIP-57 blueprint titles are `k0ngo_v2.policy.mint` and
`k0ngo_v2.policy.spend`, with identical V3 template bytes and parameters
`k0ngo/v2/Deployment` and `cardano/transaction/OutputReference` in that
order. MintAction and PolicyDatum use `k0ngo/types` and SpendAction uses
`k0ngo/v2`. Compare the template hash from the central blueprint against
the installed pin before using an instance or funding Settings. Release
admission rejects a missing v2 template and contradictory ledger declarations,
including the archived preprod-genesis/Yaci manifest. The v2 financial
template built with Aiken v1.1.24 has hash
`9584527ff6cbb471662a07090bfd2c7c0425ec808f5f9f68db854fe2`.
Mesh's `derivePolicyV2` checks the supplied pin against the deployment and
the central blueprint before applying the two parameters. The blueprint also
includes the issued v1 template at its original hash.
[Blueprint binding](../off-chain/src/contract.ts) · [V2 financial handlers](../on-chain/validators/k0ngo_v2.ak)

The Mesh client admits the manifest and separate operator pins through
`PolicyTransactions.forV2`. Its signing and submission paths recheck the
pinned settlement and the transaction’s entire interval. Yaci clients read
the raw local Shelley genesis, bind the Ogmios tip to the canonical Store
height and check the live era horizon. The original preprod deployment uses
the v1 entry point. [CLI and public builder API](../off-chain/README.md)

### Clock, purchase and anchor

For E in [3, 2³²−1] use the pinned native Conway clock, magic 731001, f=1/5,
k=6, 100 ms/slot, S=600E, complete interval [S,S+600). The freeze begins at
S−120. Write B for the covered systemStartMs. The raw cutoff is B+100(S−1320).
Both settlement profiles use an integral UTC-second grid. Derive all boundaries
from the authenticated deployment at Issue **and** Accept.

| Quantity | Derivation |
| --- | --- |
| opens | Later of settlementOriginMs and ceil-second(B+100×checkpointSlot) |
| cutoff T | floor-second(raw cutoff) |
| settlementCutoffSlot | profile origin slot + (T−settlementOriginMs)/1000 |
| preprod entropyTargetSlot | 86400 + (T−1655769600000)/1000 + 1 |
| claimFrom | ceil-second(B+100(S+600)) |
| claimUntil | claimFrom + profile claim duration |

Require opens < quoteUntilMs ≤ T, with a whole-second quote deadline and
claimUntil+1000 ≤ 2⁶³−1. Each
transaction uses a finite, nonempty, grid-aligned interval [lo,hi) on the
settlement segment. Issue/Accept require opens ≤ lo < hi ≤ quoteUntilMs.
Claim requires claimFrom ≤ lo < hi ≤ claimUntil. Expire requires
claimUntil ≤ lo < hi. Cancel permits any such interval. Earlier quote expiry
never moves the common entropy target. The provider underwrites the fixed
price on evidence of registration during quoting and bears changes in future
stake. A usable event requires positive effective Set stake in E.

Precommit the event, pools, number of attempts and release before schedules
are known. Authenticate the first canonical preprod block whose slot meets the
entropy target. Its immediate canonical parent has a smaller slot than the
target. In native E−2, a transaction commits the raw 32-byte hash at metadata
label 1261456967. The canonical anchor time must be at or before native
inclusion. Require a later linked native header in the same E−2 interval
[S−1200,S−600), through the predecessor of its last header, and both epoch
transitions on the retained checkpoint lineage. Acquire and freeze context
at one immutable point in E. Wait for epoch end, replay all 600 proofs and
verify the actual profile depth on canonical preprod before certification.

Verify the transaction and derived Active output on the settlement ledger.
Its block slot must lie inside its entire lawful transaction range. For Yaci,
the independent observer must have seen the confirmed Active output on its
trusted UTC clock at blockTime ≤ observedTime < T. Retain that observation,
block, transaction, output and reset in the separate policy record and recheck
canonical membership before certification. Verify each ledger’s parent links
on that ledger. For public settlement also follow the purchase block through
the preprod anchor parent. Recheck native and entropy membership after the
depth wait. Missing or contradictory history cannot produce a certificate.
A reused fact proves the common event. Evidence that each local purchase was
observed prospectively resides in its own audit record. The Yaci controller
can manipulate its clock or forks, and the attestor can withhold or lie.
[Chain authentication](../docs/evidence.md#prospective-chain-authentication) ·
[V2 observer and certificate commands](../docs/evidence.md#v2-purchase-generation-and-issuance) ·
[Executable evidence clocks](../evidence/profile_v2.py)

## V1 issued terms

V1 settles on preprod and covers one complete epoch of the controlled chain
`k0ngo-native-conway`. The script interfaces below are frozen for implementation.
The generated project blueprint exposes the v1 mint and spend handlers.
[Executable types](../on-chain/lib/k0ngo/types.ak) · [Mesh bindings](../off-chain/src/protocol.ts) · [Transition table](../protocol/v1/transitions.json)

## Deployment and authentic state

The K0NGO Plutus V3 program has two handlers, `mint` and `spend`, with the **same
applied bytes**. The v1 blueprint titles are `k0ngo.policy.mint` and
`k0ngo.policy.spend`, with parameters `deployment`, `seed` in that order.
Apply the CIP-57 template to `Deployment`, then a provider seed
`OutputReference = 0[txId32, outputIndex]` (index 0..65535). Let H be the
ledger V3 script hash (28 bytes). The complete state address is the enterprise
address with payment credential Script(H) and absent stake credential. Its only
native asset is one unit of (H, `4b30`), the ASCII token name `K0`. The
consumed seed makes +1 issuance unique. The complete identity includes H even
when batches contain other v1 instances with the same token name.

Issue checks the actual minting purpose H, spends the exact seed at the full
provider address, requires the provider payment key in extra signatories, and
checks the entire initial output. Exactly one output carries the NFT, at the
state address, with an inline Offer, C lovelace, and no reference script. Its
terms.policyId equals H. No other own-policy name or quantity may be minted.
Accept spends that authentic Offer, mints zero under H, and reproduces exactly
one such state output with the identical Terms under Active. Cancel, Claim and
Expire consume the authentic input, burn exactly one K0 with no other own mint,
and leave zero units in outputs. Burn must spend the authentic state at H and
the spend handler must independently authorize the terminal branch. Each spend
uses its own input reference, full address, value and inline datum to identify
the state. A donation or lookalike output carries no policy rights.

The release operator provides a public manifest with the independently pinned
template hash, full Settings parameters, chain and checkpoint inputs, fee
address and expected D. Builders take that trust anchor from the selected
release, separately from the offer and the provider's UTxO response.
Consumers derive H from the pinned deployment, seed and project blueprint,
then verify the complete live UTxO. Authentic Settings identifies the permitted
deployment. A buyer-supplied script, seed label, token name, datum ID or indexer's
first inline datum cannot establish H. Compiled project bytes flow only through
`blueprint/plutus.json`. A missing blueprint leaves contract actions unavailable
until build. Settings has its own library-supplied script.

## Data ABI

`i[...]` denotes Plutus constructor i and its **ordered** fields. A suffix such
as `32` denotes exact raw byte length. Hex at text boundaries is lowercase,
two digits per byte, without a prefix. Ledger integers are nonnegative and
bounded by 2^63−1 unless narrowed below. Lovelace, slots and POSIX milliseconds
are integers. Public fixture JSON represents these quantities with base-10
strings, without signs, whitespace or leading zeroes (except `"0"`). Version
and result enums use unsigned JSON integer tokens. Zero is written `0`.
Readers reject negative zero, fractional and exponent spellings and duplicate
object members, including escaped spellings of the same name. Never round through a floating-point
currency or timestamp representation.

| Type | Plutus Data, in order |
| --- | --- |
| Deployment | 0[1, settlementShelleyGenesis32, settingsPolicy28, coveredReset32, systemStartMs, checkpointSlot, checkpointHash32, feeAddress] |
| Settings.current | 0[0[pausedBool, deploymentId32, attestorEd25519Key32]] |
| Terms | 0[policyId28, deploymentId32, providerAddress, buyerAddress, beneficiaryAddress, poolId28, epoch, quoteUntilMs, attestorEd25519Key32] |
| Policy datum | Offer = 0[Terms], Active = 1[Terms] |
| Mint redeemer | Issue = 0[], Burn = 1[] |
| Spend redeemer | Accept = 0[], Cancel = 1[], Claim = 2[Event, signature64], Expire = 3[] |
| Receipt datum | 0[1, policyId28, kind, topUpLovelace] |
| Receipt kind | ProviderPremium = 0[], ServiceFee = 1[], Payout = 2[], ReserveReturn = 3[] |
| Event | 0[1, deploymentId32, settlementShelleyGenesis32, coveredReset32, poolId28, epoch, firstSlot, endExclusive, effectiveVrfKeyHash32, contextDigest32, evidenceDigest32, anchorHash32, verifierVersion, attestorEd25519Key32, result] |

Payees use the full ledger Address = 0[payment, stakeOption]. V1 accepts
enterprise and base addresses with payment = 0[keyHash28]. Absent stake =
1[]. Present stake = 0[0[credential]], where credential is 0[keyHash28] or
1[scriptHash28]. Reject pointer, Byron, reward and script-payment payees.
Compare the entire Address including stake kind and bytes. Require the preprod
network tag when parsing addresses off-chain. The script's own enterprise address
and the Settings reference use script payment credentials. Bool is 0[] for
false and 1[] for true. Unknown versions, constructors, arities, enums, lengths,
out-of-range values and unsupported address shapes fail closed.

## Authority, Settings and chain identity

The deployment ID D is SHA-256 of the 14 ASCII bytes `K0NGO/DEPLOY/1` followed
immediately by `serialiseData(Deployment)`. No delimiter, length prefix, seed,
policy ID or future event value is appended. The Settings hash makes D
deployment-specific. Each new deployment uses a fresh Settings seed and pins the
unapplied v1 template hash in its authenticated manifest. Incompatible rule
changes require a new version and domain. Script version
1 commits to the financial constants, time profile and verifier profile below.

Initialize a dedicated ContractsLibrary typed Settings instance using its seed,
propose/apply authorities, delay and token name `73657474696e6773`. Recompute
its V3 policy hash and full enterprise address from those authenticated
deployment inputs. Issue and Accept both require exactly one reference input
at that address with ADA and precisely one such NFT, inline SettingsDatum and
no reference script. Decode the library's 0[current, next, nextApply] and read
current. Its single-field wrapper satisfies the typed Settings validator. Require
paused=false, current.deploymentId=D, and the quoted key equal to the current
32-byte attestor key. Verify all Terms fields, the fixed profile, derived windows
and well-formed addresses at issuance and acceptance. An old quote is
unacceptable after an authority change unless current matches it again.
Active retains its original Terms and D. Claim, expiry and signed cancellation
read no Settings input. Closing Settings can end new business. [Pinned reader](https://github.com/input-output-hk/contracts-library-aiken/blob/v0.1.0/lib/contracts_library/settings/utils.ak)

The deployment operator verifies the controlled genesis, profile, system start
and externally retained immutable checkpoint **before** activating D. Gate R's
reset ID is SHA-256(raw Shelley genesis hash || raw boot immutable header hash).
The selected checkpoint is on that lineage, observed before issuance, retained
independently of the proof producer, and common to all policies in D.
Checkpoints and reset IDs change with their chain incarnation. The offer
commits to rules for selecting future context. Effective stake, registered VRF
key, nonce, proof digest and future anchor stay unknown at purchase.

Pin the settlement provider through operator-controlled node access or an
authenticated preprod service over TLS. Authenticate the canonical chain served
by that connection, using official genesis configuration (magic 1, Shelley
`162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86`,
Byron `d4b8de7a11d929a323373cbab6c1a9bdc931beffff11db111cf9d57356ee1937`)
and the canonical Shelley point at slot 86400, hash
`c971bfb21d2732457f9febf79d9b02b20b9a3bef12c561a78b818bcb8b35a574`.
Resolve the canonical point by slot on the chain used for UTxO reads and
submission. Verify tip lineage, applicable era/slot mapping and actual Settings
instance on that connection. A local node can authenticate through its validated
genesis and DB. The v1 Mesh adapter checks network magic and system start from genesis, resolves the pinned point by slot, and checks tip time and a bounded one-second era covering the transaction. The hosted provider's canonical-chain/era answers are trusted
within its authenticated service boundary. An endpoint switch, stale horizon,
unavailable verification or mismatch disables funding, signing and submission.
Use the public connection seam and an ignored operator credential if needed.
Check wallet addresses, chosen inputs and wallet network capability before
signing. CIP-30 network ID 0 is shared by test networks. Plutus sees credentials,
validity time and its parameters. A copy of identical parameters, keys and UTxO
history on another chain can accept the same signature. The provider and wallet
checks are part of the settlement guarantee. [Provider check](../off-chain/src/preprod.ts) · [Preprod pins](../docs/sources.md#stage-01-native-references) · [CIP-30](https://cips.cardano.org/cip/CIP-0030)

## Money, authorization and races

The pilot quotes exactly C=20,000,000 and P=5,000,000 lovelace per policy.
The provider receives 3,000,000 and the deployment fee address receives
2,000,000 at acceptance. These test quote terms are implicit constants of v1 and D. No premium
moves at offer creation or returns on expiry. A provider names the buyer and
beneficiary up front. The buyer authorizes those exact terms. For Issue and Cancel require the provider payment key in transaction extra
signatories. For Accept require the named buyer payment key there. Any fee
payer may submit an otherwise authorized transaction. Claim and expiry require no
beneficiary or provider witness. Only the provider can cancel its unaccepted
offer, including after the quote expires. Ledger input consumption decides a
concurrent accept/cancel race. Once either confirms, the competing transaction
has a spent input.

The [machine-readable table](../protocol/v1/transitions.json) specifies every
input, next state, reserve movement, signer, Settings use and recipient.
Each continuing state contains **exactly C** plus the state token. C includes
the state's ledger minimum. If C cannot meet the current minimum for the
actual datum, creation/acceptance fails. An unaccepted offer can still exit.
For every required receipt there is exactly one output carrying its unique
inline (v1, H, kind, topUp) datum, no reference script, ADA only, at the full
required address. Match (version, H, kind) across **all outputs** before
checking the one match's address and amount. Its amount must equal the table
obligation **plus exactly its declared nonnegative top-up**, within the
integer bound. Extra lovelace belongs to that recipient. The top-up can fund
the current minimum for the actual tagged output. Increasing it changes the
output size, so the builder checks the final serialized output minimum.

The named provider funds C, the accepting buyer funds P, and the submitting
wallet supplies ledger fees and any receipt top-ups outside reserve and
premium. An explicitly signing sponsor can contribute external inputs.
The ledger checks the outputs and authorized inputs. Coin provenance among
co-signing external wallets is fungible. The normal single-funder builder sends
external change to the complete funding address. A co-signer authorizes its
contribution and change in the balanced body. Unrelated change and untagged
outputs discharge no obligation. Identical destination addresses still require
separate tags for the provider and fee shares and separate outputs for distinct
policies. A single inline datum identifies only one (H, kind).

## Clocks and underwriting

The only supported covered profile is Gate R's pure Conway PV10.0 with magic
731001, f=1/5, k=6, 600 slots/epoch, 100 ms/slot and epoch zero at slot zero.
For E in [3, 2^32−1], S=600E and end=S+600. The candidate freeze starts at
S−120. The authenticated raw purchase limit is systemStartMs+100(S−1320).
Both Issue and Accept recompute the following from the applied Deployment
and E, compare D with authentic Settings.current, and reject **even an early
transaction** if its quote carries a later limit.

| POSIX millisecond boundary | Rule |
| --- | --- |
| opens | Round systemStartMs + 100 × checkpointSlot **up** to a preprod second |
| cutoff | Round the raw purchase limit **down** to a preprod second |
| quoteUntilMs | Provider-selected whole preprod second with opens < quoteUntilMs ≤ cutoff |
| claimFrom | Round systemStartMs + 100 × end **up** to a preprod second |
| claimUntil | claimFrom + 172,800,000 ms (48 hours) |

Require systemStartMs ≥ 1655769600000, a usable checkpoint before cutoff and
all final times within the integer bound, including the exclusive upper bound
of the first one-second expiry interval. Branch checks consume the **whole**
finite, nonempty Plutus V3 interval [lo, hi) with millisecond endpoints on the
preprod second grid. Issue/Accept require opens ≤ lo < hi ≤ quoteUntilMs.
Claim requires claimFrom ≤ lo < hi ≤ claimUntil. Expire requires claimUntil ≤
lo < hi. Cancel allows any such finite interval on the settlement segment.
A claim ending exactly at claimUntil and an expiry starting there touch only
at the excluded claim endpoint. Reject one-sided, empty, reversed or straddling
ranges. Preprod slot = 86400 + (alignedMs−1655769600000)/1000. For the Gate R
sample the exclusive purchase slot is 141313989. [Timing implementation](../evidence/timing.py) · [Conway interval translation](https://cardano-ledger.cardano.intersectmbo.org/cardano-ledger-conway/src/Cardano.Ledger.Conway.TxInfo.html)

At quote time the provider checks the pool registration on the pinned covered
lineage and underwrites the named pool at the fixed price,
accepting changes in its future stake and registration. The attestor requires
positive effective Set stake, the contemporaneous registered key and the entire
epoch. Missing registration or zero stake is ineligible for this cover. The on-chain offer can check the pool ID shape. Historical registration
and stake are established off-chain. A future context failure leaves the premium with its recipients and the
reserve recoverable at expiry. There is no live-stake pricing feed.

## Signed reusable event

The signed message is the 13 ASCII bytes `K0NGO/EVENT/1` followed immediately
by `serialiseData(Event)`. Use plain RFC 8032 Ed25519 over that message,
raw public key 32 bytes and detached signature 64 bytes. The message is
reconstructed from typed fields. No preliminary hash, text hex, JSON, COSE,
wallet-signData wrapper or trailing bytes enter the signature. The encoder uses
the ledger's Plutus Data serialization, with tag 121 for constructor 0, an
indefinite nonempty field array, definite byte strings for these fields and
shortest CBOR integers. Empty constructors have a definite empty field list.
[Ed25519 builtin](https://github.com/aiken-lang/stdlib/blob/v4.0.0/lib/aiken/crypto.ak#L130) · [Golden vectors](../protocol/v1/vectors.json)

Verifier version 1 selects Gate R's `k0ngo-native-conway-v1`, Haskell node
11.0.1/CLI 11.0.0.0 and gouroboros v0.225.4 draft-03 VRF, E34 comparison and
full scan at revision `8634025a0bde99ef2af6813f59f665ef148f26f5`, together
with the following prospective rule. firstSlot=600E, endExclusive=firstSlot+600.
The effective key hash is BLAKE2b-256(raw registered VRF public key). contextDigest
is SHA-256 of the exact authority-pinned Gate R context file bytes, including its
observation hash. evidenceDigest is SHA-256 of the exact complete `K0NGO-R1`
proof bundle through EOF including its header. A byte-preserving archive makes
both independently reproducible. The authority verifies the expected reset,
checkpoint ancestry, historical Set stake/key, nonce, profile parameters,
independently selected context and every ordered native proof. The 1/1 attestor
selects one immutable point inside E on the authenticated descendant lineage.
It acquires the nonce, Set stake and effective key at that same point and
freezes one observation and context pin for the event before proof generation.
The pool generator uses that pin in the bundle header.

In the prospective profile, anchorSlot is the exclusive **deployment-derived
purchase cutoff slot + 1** regardless of an individual quote's shorter life.
anchorHash is the raw header hash of the first canonical preprod block at or
after anchorSlot. Authenticate its canonical parent and require
parent.slot < anchorSlot ≤ block.slot. Acceptance must confirm before the cutoff. On the covered
chain an ordinary native transaction in E−2 commits that raw 32-byte hash in
auxiliary metadata at unsigned label 1261456967. Verify transaction, metadata
and block inclusion, at least one subsequent E−2 descendant, and the two
epoch transitions on the pinned lineage. The predecessor of the last E−2
header must commit to inclusion. The hashed observation retains the common
preprod anchor and parent, and the covered inclusion and descendant. Use
authenticated historical reads to check eventual ancestry through the
confirmed acceptance and that anchor before signing. Retain the individual
acceptance transaction/block proof in a separate policy audit record. Every
compatible policy can reference the same frozen context and proof hashes. The inclusion can occur promptly while confirmation is checked
later. A missing, late, conflicting or rolled-back anchor is inconclusive.
The 1/1 attestor may publish an event certificate once this rule and the native
check succeed. The verified ancestry is common to the event. A particular
policy's payment, ID, buyer and acceptance tx ID stay outside the signed fact.
[Gate R and residual nonce influence](../docs/praos-feasibility.md#purchase-time)

Signed results are 0 = VALID_K_ZERO and 1 = VALID_K_POSITIVE. INVALID and
INDETERMINATE are unsigned outcomes. Only 0 can pay. A false branch predicate
denies payment and establishes no leadership result. Match D, preprod genesis,
covered reset, pool, E, complete interval, version and the attestor key in
the authenticated Active terms, then verify the signature over all event
fields. The authorized attestor selects and verifies the later effective key,
context, evidence and anchor. The contract has no independent source for
those future values. The same fact may settle two independently funded
policies in the same domain and authority class, each through its own burn,
claim interval and tagged beneficiary payment.

## Building and confirming a policy transaction

The Mesh client takes an independently installed release and one provider for
the complete operation. Its public API builds Offer, Accept, Cancel, Claim and
Expire transactions using the locator seed and all expected terms. It checks
the live state at the derived enterprise address. Funding additionally needs
an on-demand registration reader on the covered lineage. The Node adapter
brackets the pool query at one immutable point and checks its ancestry. The
builder admits an observation within its two-minute build horizon.

An unsigned expiry can be prepared for the first lawful interval. Signing and
submission each check the selected chain and current slot again. The CLI
verifies the confirmed fee, validity, canonical block membership and actual
outputs. The archived rehearsal selected a Yaci reset with the v1 preprod certificate
domain. Release admission now rejects that pairing. [Builder](../off-chain/src/transactions.ts)
· [CLI usage](../off-chain/README.md)


The profile 2 operator persists the exact signed body and submission
attempt before calling preprod. Confirmation checks the same body and its
outputs on the canonical ledger. A pending submission must be reconciled
before another public transaction can be selected. The worker preserves
the original pool, epoch, anchor, terms and certificate authority across
restarts. [Preprod startup and recovery](../docs/preprod-operator.md)
