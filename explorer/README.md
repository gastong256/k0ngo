# K0NGO Explorer

Post-submission · public read-only explorer for the two epoch-48 pilot policies. The controlled Conway schedule and the Cardano Preprod financial receipts describe separate chains. All payments used test ADA.

## Local use

Use Node 22.12+ or Node 24 from this directory. No npm packages, credentials, provider configuration, wallet, builds or protocol imports are needed.

```sh
npm test
npm run check
npm run dev
```

Open [the Explorer](http://127.0.0.1:4174/), [small pool](http://127.0.0.1:4174/#small) or [large pool](http://127.0.0.1:4174/#large). In a second shell, run `node scripts/smoke.mjs` for live GET checks. For nondefault ports pass the loopback origin as the first argument. With an existing Playwright Core and Chromium installation, run `node scripts/browser-qa.mjs`. Set PLAYWRIGHT_PATH to the absolute Playwright Core index.mjs if outside Node resolution, and PORT if needed. The browser script overwrites local QA captures.

## Read boundary

- `GET /api/health` returns liveness without contacting Koios.
- `GET /api/overview` checks the six fixed hashes and tip. Each policy carries separate inclusion, financial output, financial settlement, evidence and native replay states.
- `GET /api/tx?hash=<pilot-hash>` checks one fixed receipt, including its expected prior reference where applicable. Only the overview assembles the full three-step trail.
- Invalid queries return 400. Rate limits return 429. Transport or provider failure returns 503. A structured response may contain missing or mismatched records. Read each status before interpreting it.

The browser retains the static catalog and archived schedule when live reads fail. The server uses a fixed Koios Preprod origin. Public captures in tests are never used for runtime success. The small-pool export reconstructs the signed event from the claim. The expiry has no certificate. See [implementation notes](IMPLEMENTATION_NOTES.md), [report](FINAL_REPORT.md) and [review checklist](PUBLISH_CHECKLIST.md).

The brand assets remain unchanged. The three local Latin variable WOFF2 files are Fontsource distributions of Inter, Inter Tight and JetBrains Mono, with their OFL licenses in public/fonts.
