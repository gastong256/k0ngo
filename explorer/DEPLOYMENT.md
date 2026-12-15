# Current deployment workflow

This Explorer is integrated into the gastong256/k0ngo repository after the
hackathon submission.

Current Vercel project: k0ngo
Git integration: enabled
Production branch: main
Root Directory: explorer
Framework: Other
Static output: public
Node.js: 24.x
Build Command: node scripts/check.mjs
Install Command: empty

Run npm run check locally before publishing.
Run node scripts/smoke.mjs against the running local server and the hosted URL.
Validate a Preview deployment before publishing the same commit to main.

The original Justfile frontend recipe still starts the transactional frontend.
Start this Explorer from its directory with npm run dev.

FINAL_REPORT.md records the earlier local execution.
PUBLISH_CHECKLIST.md preserves the original separate-project plan.
This document supersedes that plan's k0ngo-explorer deployment target.
