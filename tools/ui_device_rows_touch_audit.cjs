// Hardware device rows open on their own, and a phone keyboard stays closed
// after a tap away from a field. Sequence explains why it cannot save, a refused
// OFF is repeated, and phone fields are large enough that iOS does not zoom in.
const assert = require('node:assert/strict');
const {chromium, webkit, devices} = require('playwright');
const {isBrowserNotice} = require('./save_controls_helper.cjs');

(async () => {
  globalThis.OT_UI_SIM_PORT = 15700 + Math.floor(Math.random() * 70);
  await import('./ui_mock_server.mjs');
  const base = `http://127.0.0.1:${globalThis.OT_UI_SIM_PORT}`;
  for (const [name, type] of Object.entries({chromium, webkit})) {
    const browser = await type.launch();
    for (const options of [devices['iPhone 13'], {viewport: {width: 1300, height: 900}}]) {
      const page = await (await browser.newContext(options)).newPage(), errors = [];
      page.on('pageerror', error => { if (!isBrowserNotice(name, error.message, base)) errors.push(error.message); });
      const simulator = await (await page.request.get(base + '/__sim/state')).json();
      await page.request.post(base + '/__sim/data', {data:{mode:'STANDBY',config_locked:false}});
      await page.goto(base + '/hardware.html');
      await page.waitForFunction(() => typeof cfg !== 'undefined' && cfg && !_hwLoading &&
        document.querySelector('#hardware-buses-summary [data-card-edit]'));
      const open = key => page.locator(`[data-workflow-key="${key}"] > .registry-card-summary strong`).click();
      const visible = selector => page.locator(selector).isVisible();

      await open('comms:status_led');
      assert.equal(await page.locator('#hardware-comms-summary .registry-card-editor').count(), 1, 'Only the clicked device opens');
      await open('buses:spi');
      assert.equal(await visible('#hardware-spi-card'), true);
      assert.equal(await visible('#hardware-i2c-card'), false, 'The other bus stays closed');
      const before = await page.locator('#en-spi').isChecked();
      await page.locator('#en-spi').evaluate(box => { box.focus(); box.click(); });
      assert.equal(await page.locator('#en-spi').isChecked(), !before, 'The moved card still edits the bus');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'en-spi', 'Redrawing keeps the keyboard position');
      await page.locator('[data-workflow-key="buses:spi"] [data-card-edit]').click();
      assert.equal(await visible('#hardware-spi-card'), false);
      await page.locator('#btn-edit-buses').click();
      assert.equal(await visible('#hardware-spi-card') && await visible('#hardware-i2c-card'), true, 'Edit buses still opens both');

      if (options.hasTouch) {
        const steps = await page.evaluate(() => {
          const box = document.createElement('div');
          box.innerHTML = '<label class="hw-field"><span>Name</span><input type="number"></label>';
          document.querySelector('main').prepend(box);
          const input = box.querySelector('input'), text = box.querySelector('span');
          const touch = (kind, target) => target.dispatchEvent(new PointerEvent(kind, {bubbles: true, pointerType: 'touch'}));
          const focused = () => document.activeElement === input, seen = {};
          input.focus();
          touch('pointerdown', text); touch('pointercancel', text);
          seen.scrollKeeps = focused();
          touch('pointerdown', text); touch('pointerup', text);
          seen.tapAwayCloses = !focused();
          text.click();
          seen.labelStaysClosed = !focused();
          input.focus();
          seen.scriptStaysClosed = !focused();
          touch('pointerdown', input); input.focus();
          seen.tapOnFieldOpens = focused();
          return seen;
        });
        assert.deepEqual(steps, {scrollKeeps: true, tapAwayCloses: true, labelStaysClosed: true,
          scriptStaysClosed: true, tapOnFieldOpens: true});
        const afterDialog = await page.evaluate(async () => {
          document.querySelector('main input[type=number]').focus();
          const answer = window.OTDialog.confirm('Question');
          await new Promise(done => setTimeout(done, 50));
          document.getElementById('ot-dialog-cancel').click();
          await answer;
          return document.activeElement.tagName;
        });
        assert.notEqual(afterDialog, 'INPUT', 'Closing a question does not reopen the keyboard');
      }
      await page.request.post(base + '/__sim/data', {data:{mode:simulator.data.mode, config_locked:!!simulator.data.config_locked}});
      await page.goto(base + '/sequence.html');
      await page.waitForFunction(() => !document.querySelector('main').inert);
      const saveNote = page.locator('#standby-warn');
      await page.evaluate(() => updateEngineMode('RUNNING'));
      assert.equal(await saveNote.isVisible(), true, 'Sequence says why it cannot save');
      await page.evaluate(() => updateEngineMode('STANDBY'));
      assert.equal(await saveNote.isVisible(), false);
      for (const [path, call] of [['tools', 'postToolCommand'], ['calibration', 'postCalCommand']]) {
        await page.goto(`${base}/${path}.html`);
        await page.waitForFunction(name => typeof fetchCommand === 'function' && typeof eval(name) === 'function' &&
          !document.querySelector('main').inert, call);
        const sent = await page.evaluate(async ([path, call]) => {
          const real = window.fetch, count = {off: 0, on: 0};
          const off = path === 'tools' ? {cmd: 'EXTRA_COOLDOWN', iParam: 0} : {cmd: 'SET_THROTTLE_PCT', fParam: 0, iParam: 0};
          const on = path === 'tools' ? {cmd: 'IGN_TEST'} : {cmd: 'SET_THROTTLE_PCT', fParam: 5};
          window.fetch = (url, options) => {
            if (!options?.body) return real(url, options);
            const key = options.body === JSON.stringify(off) ? 'off' : 'on';
            return ++count[key] < 3 ? Promise.reject(new TypeError('refused')) : Promise.resolve(new Response('{"ok":true}'));
          };
          await eval(call)(off);
          if (path === 'tools') { toolsTelemetryAvailable = true; toolRequestPending = false; }
          await eval(call)(on).catch(() => {});
          window.fetch = real;
          return count;
        }, [path, call]);
        assert.deepEqual(sent, {off: 3, on: 1}, 'A refused OFF is repeated, ON is sent once');
      }
      if (options.hasTouch) for (const path of ['hardware', 'controllers', 'calibration', 'safety', 'system']) {
        await page.goto(`${base}/${path}.html`);
        // The shared stylesheet arrives after the page itself.
        await page.waitForFunction(() => !document.querySelector('main').inert &&
          document.documentElement.classList.contains('ot-theme-ready') && document.querySelector('style[data-ot-shared-css]'));
        const small = await page.evaluate(() => [...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]),select,textarea')]
          .filter(field => parseFloat(getComputedStyle(field).fontSize) < 16).map(field => field.id || field.outerHTML.slice(0, 80)));
        assert.deepEqual(small, [], `${path}: smaller field text makes an iPhone zoom in`);
      }
      assert.deepEqual(errors, []);
      await page.close();
      console.log(`${name} ${options.hasTouch ? 'phone' : 'desktop'}: device rows open one by one${options.hasTouch ? '; the keyboard stays closed after a tap away' : ''}`);
    }
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => process.exit());
