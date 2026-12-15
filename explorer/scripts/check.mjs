import {access,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {POLICIES} from '../public/pilot.js';
import pins from '../lib/receipts.json' with {type:'json'};
import assert from 'node:assert/strict';
for(const f of ['public/index.html','public/styles.css','public/app.js','public/view.js','public/pilot.js',
  'api/health.js','api/overview.js','api/tx.js','lib/pilot.js','vercel.json','.vercelignore'])
  await access(f);
for(const p of POLICIES) for(const hash of Object.values(p.transactions)) assert.ok(pins[hash]);
for(const name of ['inter','inter-tight','jetbrains-mono']){
  await access('public/fonts/'+name+'-LICENSE.txt');
  assert.equal((await readFile('public/fonts/'+name+'.woff2')).toString('ascii',0,4),'wOF2');
}
const assets=JSON.parse(await readFile('scripts/assets.json','utf8'));
for(const [name,sum] of Object.entries(assets)){
  const actual=createHash('sha256').update(await readFile('public/assets/'+name)).digest('hex');
  assert.equal(actual,sum,'Original asset changed: '+name);
}
console.log('Structure and original asset checks: OK');
