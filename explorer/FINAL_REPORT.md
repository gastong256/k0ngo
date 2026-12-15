# K0NGO Explorer · release report

**Local gates passed on 15 December 2026. Vercel preview and production remain unverified and undeployed.** This read-only interface was created after submission. The supplied frozen protocol SHA is `1f715f90b07f41a8282e8cb5362ee4cbd780dd29`.

## Observed results

The final live loopback smoke check at **2026-12-15 01:49:33 UTC** obtained two policies and six observed transactions from Koios Preprod. Both policies returned `transaction_inclusion_confirmed` and `indexed_outputs_match`. The following historical outcomes were also documented in the pilot. Fees are separate network charges.

| Pool and phase | Preprod block | UTC in December 2026 | Fee in lovelace | Observed output |
|---|---:|---|---:|---|
| Small · funded | 5524723 | 13 Dec 14:59:28 | 687566 | 20 test ADA and one state NFT |
| Small · accepted | 5524724 | 13 Dec 15:00:08 | 730380 | 20 active, 3 provider, 2 service |
| Small · claim | 5528131 | 14 Dec 11:48:59 | 737490 | 20 to beneficiary, NFT burned |
| Large · funded | 5524727 | 13 Dec 15:01:37 | 687566 | 20 test ADA and one state NFT |
| Large · accepted | 5524728 | 13 Dec 15:02:24 | 730380 | 20 active, 3 provider, 2 service |
| Large · expiry | 5528812 | 14 Dec 15:57:40 | 667395 | 20 to provider, NFT burned |

- Small pool, K=0/600. [Claim receipt](https://preprod.cardanoscan.io/transaction/977773462f3302f713c7585c47cbab6ec31ba8b45743ed694e2595ec66a2b432) `977773462f3302f713c7585c47cbab6ec31ba8b45743ed694e2595ec66a2b432`. The claim carries a valid signed zero event.
- Large pool, K=126/600. [Expiry receipt](https://preprod.cardanoscan.io/transaction/ba288d109c63ef8654c6b58399b412ac0df536f11ae8420323324ed6d57ce276) `ba288d109c63ef8654c6b58399b412ac0df536f11ae8420323324ed6d57ce276`. Expiry required no event. No matching public large-pool certificate was found.
- K counts eligible leadership slots in the [archived controlled Conway epoch](https://github.com/gastong256/k0ngo/tree/1f715f90b07f41a8282e8cb5362ee4cbd780dd29/evidence/fixture/preprod-48), magic 731001, f=0.20. Block production is a separate observation. Settlement used Cardano Preprod, profile 2, test ADA only.

## 01 · Read architecture and financial checks

The existing Node application remains dependency-free. public/pilot.js is shared by the published fallback and server through lib/pilot.js. api/health.js, api/overview.js and api/tx.js use the same handlers in dev-server.mjs. There are no protocol imports, wallet functions or blockchain writes.

lib/koios.js uses GET exclusively. The six allowlisted hashes, fixed block coordinates and fee pins feed /tx_info with inputs, assets and scripts enabled, /blocks at those heights and /block_txs filtered to the requested hashes. The overview also reads /tip. No request parameters can select a provider. The indexer must report the expected hash, block hash, height, slot, timestamp, epoch and plausible transaction index, with consistent membership. Only a complete matching three-step trail receives the policy success state. See the [Koios implementation](https://github.com/cardano-community/koios-artifacts/blob/main/files/grest/rpc/transactions/tx_info.sql) and the exact captured schema in tests/fixtures.

lib/ledger.js independently compares decoded values with frozen release, catalog, pilot and v2 terms. It checks the seed, Settings reference and datum, script and full base addresses, one 4b30 NFT, 20,000,000-lovelace Offer and Active states, fixed terms, previous output references and issue/accept/claim/expiry intervals. It checks mint and spend purposes, expected redeemers, every reported valid_contract flag, fee and lovelace balance, separate collateral and return arithmetic, change, and the exact terminal burn. Distinct v2 inline tags 0 and 1 identify 3,000,000 and 2,000,000 lovelace to the shared provider/service address. Tags 2 and 3 identify the 20,000,000-lovelace beneficiary and provider outputs. All six records use zero receipt top-up. The verifier is specific to these receipts.

lib/receipts.json pins Koios observations and normalized SHA-256 fingerprints. lib/pins.js normalizes object and aggregation ordering while preserving Plutus field order. A changed provider schema can therefore require explicit review even when ledger bytes have stayed the same. Never refresh these pins solely to silence a mismatch.

**Financial settlement remains not independently verified.** Koios supplies decoded transaction fields and ledger verdicts. The Explorer does not reconstruct or hash complete transaction CBOR, verify payment witnesses, derive applied scripts from a rebuilt blueprint, re-execute Plutus, recalculate protocol fees or minimum UTxOs, authenticate the Settings launch or prove finality and ancestry. The frozen verify_preprod_pilot.mjs covers issuance and acceptance. Later terminal checks here use the observed receipts and v2 invariants. All index checks rely on one provider.

## 02 · Evidence boundary

lib/certificate.js checks the actual small-pool Claim spend against its measured acceptance, Active terms, trusted public key and v2 event. The protocol signs reusable facts. The policy ID is bound through the terms and receipt trail, outside the signed bytes. The verifier checks profile, pinned deployment ID, Preprod genesis, covered reset, pool, epoch 48, full interval [28800,29400), VRF key hash, context and evidence digests, entropy anchor, verifier version, attestor and zero result. It serializes the exact K0NGO/EVENT/2 prefix and constructor-0 CBOR and verifies Ed25519 with Node crypto. A frozen Go/Mesh vector tests the encoding. The encoder supports the small integers required by this pilot.

The downloadable small-pool JSON is reconstructed from the public redeemer fields and signature. The inspector shows the exact signed bytes. No standalone signed epoch-48 JSON was in the frozen fixture. Other signed examples refer to different deployments or epochs. The large-pool UI reports public certificate unavailable. The signature covers zero versus positive, never the exact positive slot count.

Both 52,840-byte proof streams and both context files match the archived SHA-256 checksums in the executed tests. These checksum comparisons do not replay VRF proofs. One attestor (1/1) remains trusted for historical context, stake and registration, entropy ancestry and schedule verification. No native Praos replay or protocol build ran in the read-only snapshot. The inspector links the [local evidence procedure](https://github.com/gastong256/k0ngo/blob/1f715f90b07f41a8282e8cb5362ee4cbd780dd29/docs/evidence.md) for a separate checkout.

## 03 · UI and QA artifacts

The mobile-first UI uses the official dark and light logos and mark, local licensed fonts, a 30 × 20 archived slot map, #small and #large deep links, timelines, exact receipt links, tagged output disclosures, scope matrix, inspector and original app captures. A refresh clears prior successes. A failed API still leaves the published outcomes, schedule and receipt links available. Cardanoscan returned HTTP 403 to automated GETs for both terminal pages. The six links were checked for exact destinations and each receipt also has a working local JSON link. The GitHub pitch, frozen tree, guide and archive returned 200. External page rendering requires manual review.

Chromium 151.0.7922.34 passed layout and overflow checks at 360, 390, 768, 1440 and 1920 CSS pixels, keyboard focus and activation, reduced motion, both hash links, all six receipt targets, certificate JSON download and a forced 429 after live success. Reviewed desktop and mobile raster captures and the expanded certificate. Automated contrast checks cover the main text pairs. Cross-browser, physical-device and assistive-technology certification remain open.

| QA view | Local PNG |
|---|---|
| Phones | [360](qa/explorer-360.png), [390](qa/explorer-390.png) |
| Tablet | [768](qa/explorer-768.png) |
| Desktop | [1440](qa/explorer-1440.png), [1920](qa/explorer-1920.png) |
| Evidence and error states | [Certificate](qa/certificate.png), [Outage](qa/outage-390.png) |

## 04 · Security, tests and release gates

GET-only method guards, same-origin checks, local Host checks, strict query shapes, redirect rejection, 12-second upstream deadlines, streamed byte caps (256 KiB for transaction data, 8 KiB per block query, 4 KiB for tip), no-store API responses, DOM text rendering, CSP and framing restrictions are in place. Identical simultaneous reads share an in-flight promise. Each warm handler limits new upstream batches to 12 per 30 seconds. This protects one instance and is neither a distributed quota nor per-client protection. Review edge limits before public traffic.

| Executed command or check | Result |
|---|---|
| node --version | v24.19.0 |
| npm test and npm run check | Baseline 5, phase 01 34, phase 02 39, phase 03 42, final 49. All passed, zero skipped. Final structure and asset integrity passed |
| npm ls --depth=0 | Empty dependency tree |
| npm audit --offline | Initially ENOLOCK. Generated only the zero-dependency lock with npm install --package-lock-only --ignore-scripts --offline --no-audit --no-fund. Repeat audit reported 0 vulnerabilities. No online advisory scan or package installation |
| node dev-server.mjs and node scripts/smoke.mjs | 4174 loopback health and overview 200, terminal queries 200, invalid hash 400 and absent write routes 404. Additional GET loop returned 200 and observed true for all six single receipts |
| node scripts/browser-qa.mjs with PLAYWRIGHT_PATH set to existing Playwright Core 1.62.1 | Passed on loopback with live data and mocked outage. No browser framework installed in this project |
| Integrity and deployment file audit | All 291 files outside explorer matched the initial SHA-256 inventory. Three SVG hashes matched the original ZIP entries. No kit code executed. No secret patterns or write functions found in shipped code. Upload rules omit local logs, tests, screenshots and docs |

Tests cover negative hash, membership, block, fee, address, tag, amount, state token, burn, script status, collateral, timing, malformed response, timeout, oversize, 429, altered signature and all event fields. Non-GET requests were exercised as in-memory handler tests. Network probes used GET only. npm emitted an existing always-auth configuration warning. No authenticated URLs or credentials were used.

The mounted .git contained no usable repository metadata. File hashing provided the change audit. The sorted inventory digest was `d07841b11b7a46eb9b4be488434d26070757892a34b35a61dc54a6c793bb9989` before and after. No original protocol files or manifests were edited. No commits, pushes, links or deployments were made.

**Preview blocked.** No Vercel CLI was found on PATH or in the local npx cache. No Explorer project link was present. Authentication, Vercel runtime behavior, upload contents, preview HTTP checks, preview screenshots and rollback have not been validated. Local tests do not establish hosted readiness. Follow [PUBLISH_CHECKLIST.md](PUBLISH_CHECKLIST.md) for isolated preview review. Production requires separate explicit approval.
