const assert = require('node:assert/strict');
const fs = require('node:fs');
const {gunzipSync} = require('node:zlib');
const {chromium} = require('playwright');

(async () => {
  globalThis.OT_UI_SIM_PORT = 15600 + Math.floor(Math.random()*80);
  await import('./ui_mock_server.mjs');
  const base = 'http://127.0.0.1:' + globalThis.OT_UI_SIM_PORT;
  const browser = await chromium.launch();
  try {
    for (const packaged of [false,true]) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.addInitScript(() => {
        for (const key of ['ot_beta_notice_ack_v1','ot_theme_onboarded_v1']) localStorage.setItem(key,'1');
      });
      if (packaged) await page.route(/\/(hardware\.html|tools\.html|app\.js|theme\.js)(?:\?.*)?$/, route => {
        const name = new URL(route.request().url()).pathname;
        return route.fulfill({contentType:name.endsWith('html')?'text/html':'application/javascript',
          body:gunzipSync(fs.readFileSync('data'+name+'.gz'))});
      });
      await page.goto(base+'/hardware.html');
      await page.waitForFunction(()=>statusPollTimer && i2cDiscoveryTimer && !hardwareStatusInFlight);
      await page.evaluate(()=>{
        window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
        if(statusPollTimer || i2cDiscoveryTimer) throw Error('Hardware polls still active');
        window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
        if(!statusPollTimer || !i2cDiscoveryTimer) throw Error('Hardware polls missing on Back');
      });
      await page.goto(base+'/tools.html');
      await page.waitForFunction(()=>toolsTelemetryAvailable && !toolsTelemetryInFlight);
      await page.evaluate(()=>{
        window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
        if(toolsTelemetryTimer) throw Error('Tools still polling');
        window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
        if(!toolsTelemetryTimer || toolsTelemetryAvailable) throw Error('Tools reused stale state');
      });
      await page.waitForFunction(()=>toolsTelemetryAvailable && !toolsTelemetryInFlight);
      assert.deepEqual(errors,[]);
      await page.close();
      console.log(packaged?'Packaged':'Source','Tools and Hardware page restoration passed');
    }
  } finally { await browser.close(); }
  process.exit(0);
})().catch(err=>{console.error(err);process.exit(1)});
