const assert = require('node:assert/strict');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const {gunzipSync} = require('node:zlib');
const {chromium} = require('playwright');

(async () => {
  const versions = process.argv.slice(2);
  assert(versions.length && versions.every(v => /^v\d+\.\d+\.\d+$/.test(v)), 'Pass local release tags as arguments');
  globalThis.OT_UI_SIM_PORT = 16300 + Math.floor(Math.random()*80);
  await import('./ui_mock_server.mjs');
  const base = 'http://127.0.0.1:' + globalThis.OT_UI_SIM_PORT;
  const browser = await chromium.launch();
  try {
    for (const tag of versions) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.addInitScript(() => {
        for (const key of ['ot_beta_notice_ack_v1','ot_theme_onboarded_v1','ot_gs_dismissed']) localStorage.setItem(key,'1');
      });
      let old = true;
      await page.route(/\/(index\.html|app\.js|theme\.js|ui_dialog\.js|style\.css)(?:\?.*)?$/, route => {
        const name = new URL(route.request().url()).pathname;
        const file = 'data'+name+'.gz';
        const bytes = old ? execFileSync('git',['show',tag+':'+file]) : fs.readFileSync(file);
        return route.fulfill({contentType:name.endsWith('html')?'text/html':name.endsWith('css')?'text/css':'application/javascript',
          body:gunzipSync(bytes)});
      });
      await page.request.post(base+'/__sim/scenario/full');
      await page.goto(base+'/index.html');
      await page.locator('#dashboard-card-edit-btn').click();
      const controls = page.locator('#dashboard-controls-card');
      await controls.locator('[data-dashboard-setting=size]').selectOption('wide');
      await controls.locator('.dashboard-drag-handle').focus();
      await page.keyboard.press('ArrowDown');
      await page.evaluate(()=>hideDashboardCard('uptime-card'));
      const order = () => page.evaluate(()=>Array.from(document.querySelector('#dashboard-custom-cards').children,c=>c.id).filter(id=>!id.startsWith('registry-')));
      const before = await order();
      assert(before.length>5);
      old = false;
      await page.reload();
      await page.waitForSelector('#dashboard-custom-cards #dashboard-controls-card[data-dashboard-size=wide]');
      const after = await order();
      assert.deepEqual(after.filter(id=>before.includes(id)),before);
      assert(await page.locator('#uptime-card').evaluate(el=>el.classList.contains('dashboard-user-hidden')));
      assert.deepEqual(errors,[]);
      console.log(tag,'retained card width, placement and hidden state');
      await page.close();
    }
  } finally { await browser.close(); }
  process.exit(0);
})().catch(err=>{console.error(err);process.exit(1)});
