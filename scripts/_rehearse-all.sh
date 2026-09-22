#!/bin/zsh
set -e
cd ~/projects/tsi-rfp-platform
T0=$(date +%s)
npm run demo:reset 2>&1 | grep "^\[reset\]" | tail -2
npx tsx scripts/_attest.ts 2>&1 | grep "^ATTEST"
npx tsx scripts/_rehearse2.ts 2>&1 | grep "^INVENTORY\|^EXTRACTION"
npx tsx scripts/_gates.ts 2>&1 | grep "^GATES"
npx tsx scripts/_rehearse3.ts 2>&1 | grep -v "^Warning\|^(node\|^(Use"
npx tsx scripts/_rehearse4.ts 2>&1 | grep -v "^Warning\|^(node\|^(Use"
echo "REHEARSAL 2 DONE in $(( $(date +%s) - T0 )) s"
