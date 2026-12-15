// Run against a local server with a separately installed Playwright Core.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {POLICIES,EXPLORER_BASE,CODE_SHA} from '../public/pilot.js';
const {chromium}=await import(process.env.PLAYWRIGHT_PATH || 'playwright-core');
const browser=await chromium.launch();
const origin='http://127.0.0.1:'+Number(process.env.PORT||4174);
const errors=[];
await mkdir('qa',{recursive:true});
try {
  const page=await browser.newPage({reducedMotion:'reduce'});
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.method()!=='GET'||!r.url().startsWith(origin+'/')) errors.push('unexpected request')});
  await page.goto(origin);
  await page.waitForSelector('#refresh:enabled');
  await page.evaluate(()=>document.fonts.ready);
  const live=await page.locator('.state.ok').count()===2;
  console.log('Both API policies included:',live);
  assert.match(await page.locator('body').innerText(),new RegExp(CODE_SHA));
  assert.equal(await page.locator('#slots i').count(),600);
  assert.equal(await page.locator('.lit').count(),126);
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).scrollBehavior),'auto');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator(':focus').getAttribute('class'),'skip');
  assert.notEqual(await page.locator(':focus').evaluate(e=>getComputedStyle(e).outlineStyle),'none');
  await page.locator('[data-map=small]').focus();
  await page.keyboard.press('Space');
  assert.equal(await page.locator('.lit').count(),0);
  await page.locator('[data-map=large]').click();
  for (const width of [360,390,768,1440,1920]){
    await page.setViewportSize({width,height:width<600?844:1080});
    await page.evaluate(()=>window.scrollTo(0,0));
    const fits=()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth);
    assert.ok(await fits(),'overflow '+width);
    await page.screenshot({path:'qa/explorer-'+width+'.png',fullPage:true});
    for(const p of [POLICIES[1],POLICIES[0]]){
      await page.locator('.card[href="#'+p.id+'"]').focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('#receipts [aria-current][href="#'+p.id+'"]');
      assert.equal(new URL(page.url()).hash,'#'+p.id);
      assert.ok((await page.locator('#trail').innerText()).includes(p.outcome));
      assert.match(await page.locator('.card[href="#'+p.id+'"]').innerText(),/20 test ADA/);
      assert.deepEqual(await page.locator('.timeline .action').evaluateAll(links=>links.map(a=>a.href)),Object.values(p.transactions).map(h=>EXPLORER_BASE+h));
      assert.deepEqual(await page.locator('.meta a').evaluateAll(links=>links.map(a=>a.getAttribute('href'))),Object.values(p.transactions).map(h=>'/api/tx?hash='+h));
      assert.ok(await fits());
      if(p.id==='large') assert.match(await page.locator('#matrix').innerText(),/Public certificate unavailable/);
      if(live && p.id==='small'){
        await page.locator('#inspector summary').click();
        assert.ok(await fits());
        assert.equal(JSON.parse(await page.locator('pre').innerText()).event.pool,p.poolId);
        if(width===1440) await page.locator('#inspector').screenshot({path:'qa/certificate.png'});
        await page.locator('#inspector summary').click();
      }
    }
  }
  if(live) {
    const download=page.waitForEvent('download');
    await page.locator('#inspector button').click();
    assert.equal((await download).suggestedFilename(),'k0ngo-48-small-event.json');
  }
  await page.route('**/api/overview',route=>route.fulfill({status:429,body:'Unavailable'}));
  await page.locator('#refresh').click();
  await page.waitForSelector('#refresh:enabled');
  assert.match(await page.locator('#sync-status').innerText(),/verification unavailable/);
  assert.equal(await page.locator('.state.ok').count(),0);
  assert.doesNotMatch(await page.locator('#matrix').innerText(),/Certificate signature verified|Transaction inclusion confirmed|Indexed outputs match/);
  assert.equal(await page.locator('.timeline .action').count(),3);
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin+'/#large');
  await page.reload();
  await page.waitForSelector('#receipts [aria-current][href="#large"]');
  await page.waitForSelector('#refresh:enabled');
  assert.equal(await page.locator('.timeline .action').last().getAttribute('href'),EXPLORER_BASE+POLICIES[1].transactions.terminal);
  await page.screenshot({path:'qa/outage-390.png',fullPage:true});
  assert.deepEqual(errors,[]);
  assert.ok(live,'Live receipt and certificate QA incomplete. Recheck provider availability.');
  console.log('Chromium',browser.version(),'layout, links, keyboard, reduced motion, outage OK');
} finally {
  await browser.close();
}
