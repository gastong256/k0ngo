# Manual review and preview checklist

Only the separate **k0ngo-explorer** project is eligible. No production action has been approved. Run these steps after manual review, from the Explorer directory alone.

## 1. Review the local release

- [ ] Verify the scope and limitations in FINAL_REPORT.md. Check that .vercelignore allows only public, api, lib, package metadata and vercel.json. Review every file in those directories. Exclude logs, tests, screenshots, local state, environment files and credentials.
- [ ] Confirm Node 22.12+ or 24, then run the offline checks. No package installation is necessary.

```sh
cd /home/gastong256/projects/k0ngo-public/explorer
node --version
npm test && npm run check
npm ls --depth=0
npm audit --offline
find public api lib -type f | sort
```

- [ ] Use the existing loopback server if current, or start `npm run dev` on an available port. Run `node scripts/smoke.mjs` in another shell. With an existing Playwright Core and matching Chromium, run `node scripts/browser-qa.mjs`. See README for optional environment variables.
- [ ] Inspect both policies, exact hashes and blocks, two tagged premium payments, terminal receipts, available certificate, unavailable expiry certificate and disclosure. Confirm the outage capture shows no previous success badges. Check the Cardanoscan links manually in a normal browser.

## 2. Establish a separate preview project

- [ ] Use an already installed, reviewed Vercel CLI. Verify account and team before linking. Stop if the CLI would install software or selects a different project. Do not use the competition project or any Git integration. Leave all credentials outside this directory.
- [ ] Check for an existing .vercel/project.json and parent workspace linkage. Stop on a mismatch. Clear any inherited project selection in the current shell. Create an empty standalone k0ngo-explorer project in the intended account if needed. Use framework Other, root ./, static directory public, no framework build or custom development command, no provider secrets.
- [ ] Link only when no local project is linked. Review every prompt and decline Git connection. Verify the local project name and match its ID and team with the new project's settings before continuing.

```sh
unset VERCEL_PROJECT_ID VERCEL_ORG_ID
npx --no-install vercel --version
npx --no-install vercel whoami
test -e .vercel/project.json || npx --no-install vercel link --project k0ngo-explorer
node -e "const p=require('./.vercel/project.json'); if(p.projectName!=='k0ngo-explorer'||!p.projectId||!p.orgId) process.exit(1)"
```

- [ ] With port 4185 free, check the [Vercel development runtime](https://vercel.com/docs/cli/dev). Keep this process running during the next smoke test.

```sh
npx --no-install vercel dev --listen 4185
```

In a second shell in explorer, run the following.

```sh
node scripts/smoke.mjs http://127.0.0.1:4185
PORT=4185 node scripts/browser-qa.mjs
```

## 3. Preview only

- [ ] Review the [CLI environment flag](https://vercel.com/docs/cli/deploy) for the installed version and the [upload exclusions](https://vercel.com/docs/deployments/vercel-ignore). Stop if preview targeting is ambiguous. Review project access protections. Do not weaken protections to make a test pass.
- [ ] Only after all previous checks pass, explicitly target Preview. Recheck project identity in the same shell.

```sh
node -e "const p=require('./.vercel/project.json'); if(p.projectName!=='k0ngo-explorer'||!p.projectId||!p.orgId) process.exit(1)" &&
  npx --no-install vercel deploy --environment=preview
```

- [ ] Verify the returned deployment belongs to k0ngo-explorer and is marked Preview. Set PREVIEW_URL to its exact HTTPS origin without a trailing slash or credentials. For an accessible preview, run the GET checks below. If authentication is required, record the block and use an authorized browser session for review.

```sh
node scripts/smoke.mjs "${PREVIEW_URL:?Set the reviewed preview origin first}"
```

- [ ] Require JSON health and overview 200, readOnly true, schemaVersion 1, six observed receipts and both terminal blocks 5528131 and 5528812. Check single receipts, invalid hash 400, absent routes 404, CSP, no-store and absence of leaked files. Verify both hash links, local fonts, proof downloads, keyboard, responsive views and outage handling on the preview. Record URL, timestamp, results and fresh screenshots separately.
- [ ] Stop for separate approval before any production action. If the preview fails, keep it unpromoted and withdraw or restrict it within k0ngo-explorer. For any future approved production release, identify a previously reviewed Ready deployment of this same project for rollback. Never roll back the competition project.
