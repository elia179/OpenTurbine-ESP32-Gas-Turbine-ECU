// Exercise the installed bootstrap against transient and persistent asset failures.
const assert = require('node:assert/strict');
const {chromium, firefox, webkit} = require('playwright');
const {isBrowserNotice} = require('./save_controls_helper.cjs');

(async () => {
  globalThis.OT_UI_PACKAGED_ASSETS = true;
  globalThis.OT_UI_SIM_PORT = 17847;
  await import('./ui_mock_server.mjs');
  const base = 'http://127.0.0.1:17847';
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', e => { if (!isBrowserNotice(engine.name(), e.message, base)) errors.push(e.message); });
      await page.addInitScript(() => {
        for (const k of ['ot_beta_notice_ack_v1','ot_theme_onboarded_v1','ot_gs_dismissed']) localStorage.setItem(k,'1');
        window.readyCount = 0;
        document.addEventListener('ot-ready', () => window.readyCount++);
      });
      const dependencies = ['/theme.js','/style.css','/ui_dialog.js','/app.js'];
      let requests = [], failure;
      await page.route('**/*', route => {
        const path = new URL(route.request().url()).pathname;
        if (!dependencies.includes(path)) return route.continue();
        requests.push(path);
        if (failure === 'persistent' || (failure === path && requests.indexOf(path) === requests.length-1))
          return route.fulfill({status:503,body:'Busy'});
        return route.continue();
      });
      for (failure of [...dependencies,'persistent',null]) {
        requests = [];
        await page.goto(base+'/safety.html');
        if (failure === 'persistent') {
          await page.getByRole('button',{name:'Reload interface'}).waitFor();
          assert.equal(await page.evaluate(()=>window.readyCount),0);
          assert.deepEqual(requests,Array(4).fill('/theme.js'));
          continue;
        }
        await page.locator('#btn-save').filter({hasText:/safety/i}).waitFor({state:'attached'});
        await page.waitForFunction(()=>window.OTConfigEditor && typeof cfg==='object' && cfg && hwCfg);
        assert.equal(await page.evaluate(()=>window.readyCount),1);
        assert.deepEqual(requests,dependencies.flatMap(path=>path===failure?[path,path]:[path]));
      }
      assert.deepEqual(errors,[]);
      console.log(engine.name(),'asset retries, failure notice and editor recovery passed');
    } finally { await browser.close(); }
  }
})().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
