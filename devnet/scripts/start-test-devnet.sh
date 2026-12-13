#!/usr/bin/env bash
set -o pipefail
# The upstream banner includes disposable signing material. Render only
# constant lifecycle messages into the test log and any CI failure summary.
yaci-devkit up --enable-yaci-store 2>&1 | awk '
  /Started ogmios/                  { print "Started Ogmios"; fflush() }
  /Started submit api/              { print "Started submit API"; fflush() }
  /Yaci Store syncing to chain tip/ { print "Yaci Store syncing"; fflush() }
  /Transaction submitted successfully/ { print "Transaction submitted"; fflush() }
  /Transaction submission failed/   { print "Transaction submission failed"; fflush() }
  /Address already in use/          { print "Devnet port already in use"; fflush() }
'
