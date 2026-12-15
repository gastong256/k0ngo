# Explorer gap matrix

Baseline on 2026-12-15, Node v24.19.0. In explorer, npm test passed 5/5 and npm run check passed 5/5 plus structure. npm warned about the existing always-auth setting. No loopback listener on 4174 in this session. The mounted .git is empty. A SHA-256 inventory covers all 291 files outside explorer before implementation. The original SHA is supplied provenance, not a locally resolved Git object.

| Phase and requirement | Starter gap | Acceptance evidence |
|---|---|---|
| 01, KNG-04–09,14 | Hash and terminal height only, upstream POST, unbounded JSON, no script verdict | GET tx_info with inputs/assets/scripts, pinned block coordinates and membership, full address, reserve chain, tags, mint/burn, intervals, fee and collateral checks. Real six-row capture and mutation suite in tests |
| 02, KNG-01–03,10,11,13 | No certificate code or native archive links | Compare claim redeemer with epoch-48 SHA-256 pins, exact v2 message and Ed25519. Reject wrong authority or context. Expiry lacks signed event. No native replay claim |
| 03, prompts 03 and brand guide | Decorative false slots, stale selection on failure, no permalink, limited receipt metadata | Archived Haskell slots, independent published fallback, policy links, scoped evidence, keyboard and viewport screenshots |
| 04, prompt 04 | Adapter converts every API method to GET, cached stale success, no CSP, broad upload surface | Method and origin guards, bounded queries, no stale cache, live loopback smoke, Vercel only with safe noninteractive prerequisites |

## Reference decisions

Read the orchestrator, specs, all four gates, kit data, SVG elements, starter and frozen references in the requested sequence. Only passive paths, rectangles and title elements occur in the SVGs. No kit scripts executed. Consulted Cardano Dev Skills query-chain, Koios tx_info SQL and live GET schema. Distinguish the initial release and purchase catalog from the later terminal hashes. Frozen docs/frontend and docs/evidence describe separate experiments and pending steps. The canonical pilot script stops at acceptance. Its built Mesh witnesses, provider credentials and signing flow are outside this app.

Both full base addresses use the catalog payment and stake keys. The service and provider share one address, so separate v2 receipt constructors 0 and 1 matter. Payout is 2 and return is 3. Each output in these six transactions has zero top-up. Controlled epoch 48 covers [28800,29400). Settlement is profile 2, Preprod. Frozen off-chain/src/protocol-v2.ts and protocol.ts define the half-open windows, state and tags. The pilot UI never infers native replay or full financial verification from a provider.

## Gates 01 and 02

npm test and npm run check passed at 34 and 39 tests respectively. The four Koios GET responses in tests/fixtures are public captures, re-serialized as JSON. All six decoded records matched live including the indexed Plutus verdicts, block metadata and membership. receipts.json pins those observations, including normalized SHA-256 drift fingerprints. These are from one provider. No independent transaction CBOR, witnesses, fees computation, validator execution, finality, or genesis authentication is implied.

No standalone epoch-48 certificate was present in the frozen archive. Pipeline, v2/preprod and financial-v2 examples are other epochs or deployments. The small-pool Claim spend redeemer contains the real event and signature. The verified export reconstitutes the CLI JSON envelope from these fields, with exact signed bytes available separately. Only K=0 versus positive is signed. The large-pool Expire spend has no event. Neither the Ed25519 check nor file digests establish the native schedule, entropy ancestry or honesty of the single attestor. Public context, checksums and proofs are byte copies. schedules.json selects measurement fields without the native inclusion CBOR. tests/fixtures/vector.json is the public zero encoding vector from protocol/v2/vectors.json, never a pilot credential.

## Gates 03 and 04

Phase 03 passed npm test and npm run check at 42 tests. Phase 04 finished at 49 tests. Chromium verified keyboard activation, layout, deep links, certificate download and forced 429 after successful live reads. The three SVG hashes equal the corresponding ZIP entries. Only passive asset data was read. Fontsource Latin WOFF2 binaries and corresponding Google Fonts OFL notices are vendored locally. No runtime packages were added.

The adapter and handlers enforce GET, strict queries and no-store for dynamic data. Static CSP matches vercel.json. The project has no installed Vercel CLI or Explorer link here. Hosting remains gated on a new dedicated project and manual smoke checks. See FINAL_REPORT.md for evidence, timestamps and unresolved checks.
