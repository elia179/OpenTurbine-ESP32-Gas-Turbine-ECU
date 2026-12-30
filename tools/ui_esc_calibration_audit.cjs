const assert = require('node:assert/strict');
const {chromium, firefox, webkit} = require('playwright');
const fs = require('node:fs');
const {gunzipSync} = require('node:zlib');

(async () => {
  globalThis.OT_UI_SIM_PORT = 18291;
  await import('./ui_mock_server.mjs');
  const base = 'http://127.0.0.1:18291';
  for (const engine of [chromium, firefox, webkit].filter(e => !process.env.OT_UI_BROWSER || e.name() === process.env.OT_UI_BROWSER)) {
    const browser = await engine.launch();
    try {
      for (const packed of [false, true]) {
        const page = await browser.newPage({viewport:{width:390,height:844}});
        if (packed) await page.route(/\/(calibration\.html|app\.js|ui_dialog\.js|theme\.js|style\.css)(?:\?.*)?$/, route => {
          const name = new URL(route.request().url()).pathname.slice(1);
          const contentType = name.endsWith('.html') ? 'text/html' : name.endsWith('.js') ? 'application/javascript' : 'text/css';
          return route.fulfill({contentType, body:gunzipSync(fs.readFileSync(`data/${name}.gz`))});
        });
        await page.addInitScript(() => {
          localStorage.setItem('ot_beta_notice_ack_v1','1');
          localStorage.setItem('ot_theme_onboarded_v1','1');
        });
        await page.request.post(`${base}/__sim/reset`);
        await page.request.post(`${base}/__sim/data`,{data:{mode:'STANDBY',config_locked:false}});
        const pulses = [];
        await page.route('**/api/command', route => {
          pulses.push(route.request().postDataJSON());
          return route.fulfill({json:{ok:true}});
        });
        let saved;
        await page.route(/\/api\/hardware(?:\?.*)?$/,  route => {
          if (route.request().method() !== 'PATCH') return route.continue();
          saved = route.request().postDataJSON();
          return route.fulfill({json:{ok:true,saved:true}});
        });
        await page.goto(`${base}/calibration.html`);
        await page.waitForFunction(() => Number.isInteger(calibrationFrameBoot) && !!window.OTConnectedEcuId());
        const card = page.locator('#esc-calibration');
        await card.locator('.sensor-name[aria-expanded=false]').click();
        const field = name => card.locator(`[data-esc="${name}"]`);
        await field('output').selectOption('main_fuel');
        assert.equal(await field('stop').inputValue(), '1000');
        assert.equal(await field('forward').inputValue(), '2000');
        assert.equal(await field('output').locator('option[value="oil_pump_main"]').count(), 0);
        assert.ok(await field('next').isVisible(), 'teaching is shown without opening another fold');
        assert.equal(await field('stop').isVisible(), false);
        await card.locator('summary').click();
        assert.ok(await card.getByText('The motor may start during calibration.', {exact:false}).isVisible());
        assert.ok(await field('next').isEnabled());
        await field('preset').selectOption('hlm');
        const widths = field('rows').locator('input');
        assert.deepEqual(await widths.evaluateAll(els => els.map(el=>el.value)), ['2000','1000','1500']);
        await field('forward').fill('1900');await field('forward').blur();
        assert.deepEqual(await widths.evaluateAll(els => els.map(el=>el.value)), ['1900','1000','1500'], 'untouched steps follow the range');
        await field('forward').fill('2000');await field('forward').blur();
        await field('preset').selectOption('mhl');
        assert.deepEqual(await widths.evaluateAll(els => els.map(el=>el.value)), ['1500','2000','1000']);
        const grips=card.locator('.step-grip');
        await grips.nth(1).press('ArrowUp');
        assert.deepEqual(await widths.evaluateAll(els=>els.map(el=>el.value)),['2000','1500','1000']);
        await grips.first().dragTo(grips.nth(2));
        assert.deepEqual(await widths.evaluateAll(els=>els.map(el=>el.value)),['1500','1000','2000']);
        await grips.nth(2).dragTo(grips.first());
        assert.deepEqual(await widths.evaluateAll(els=>els.map(el=>el.value)),['2000','1500','1000']);
        await card.getByRole('button',{name:'Remove step 3'}).click();
        await field('add').click();
        await widths.nth(2).fill('499');
        assert.ok(await field('next').isDisabled());
        await widths.nth(2).fill('1110');
        await field('next').click();
        assert.equal(pulses.length,0);
        assert.ok(await grips.first().isDisabled());
        assert.match(await field('status').innerText(),/Press Next to send the first pulse/);
        for (const us of [2000,1500,1110]) {
          await card.getByRole('button',{name:`Next · Send ${us} µs`,exact:true}).click();
          await page.waitForFunction(value=>document.querySelector('[data-esc="status"]').textContent.includes(value+' µs.'),us);
          assert.match(await field('status').innerText(),/60 seconds/);
        }
        assert.match(await field('status').innerText(),/Press Finish teaching/);
        await card.getByRole('button',{name:'Finish teaching'}).click();
        await page.waitForFunction(()=>document.querySelector('[data-esc="status"]').textContent === 'Test ended.');
        assert.deepEqual(pulses.map(p=>p.fParam),[2000,1500,1110,0]);
        assert.ok(pulses.every(p=>p.output_id==='main_fuel' && Number.isInteger(p.boot_count) && /^[0-9a-f]{12}$/.test(p.ecu_id)));
        await field('stop').fill('1500');
        await field('forward').fill('1900');
        await field('save').click();
        await page.waitForFunction(() => document.querySelector('[data-esc="status"]')?.textContent === 'Saved.');
        assert.deepEqual(Object.fromEntries(Object.entries(saved.channel_registry_calibration).filter(([key])=>key!=='_capture')),
          {direction:'servo',id:'main_fuel',min:1500,max:1900,invert:false});
        await page.clock.install();
        await field('next').click();
        await field('next').click();
        await page.waitForFunction(()=>document.querySelector('[data-esc="status"]').textContent.includes('Step 1'));
        await page.clock.fastForward(45000);
        assert.equal(pulses.length,5);
        assert.match(await field('next').innerText(), /Next · Send 1500 µs/);
        await field('next').click();
        await page.waitForFunction(()=>document.querySelector('[data-esc="status"]').textContent.includes('Step 2'));
        await page.clock.fastForward(20000);
        assert.ok(await field('cancel').isEnabled());
        await page.clock.fastForward(41000);
        assert.equal(await field('next').innerText(),'Start teaching');
        assert.equal(pulses.length,6);
        await page.close();
      }
      console.log(`${engine.name()} source and packed ESC presets, editable steps, explicit pulse requests and endpoint save passed`);
    } finally { await browser.close(); }
  }
  process.exit(0);
})().catch(error=>{console.error(error);process.exit(1);});
