'use strict';
// Setup pages must be read-only while the engine is active, stay readable, and
// open up again afterwards. Old Dashboard values must not look live.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');

(async () => {
  globalThis.OT_UI_SIM_PORT = 17020 + Math.floor(Math.random() * 25);
  await import('./ui_mock_server.mjs');
  const base = 'http://127.0.0.1:' + globalThis.OT_UI_SIM_PORT;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const mode = data => page.request.post(base + '/__sim/data', {data});
    const RUNNING = {mode:'RUNNING', dev_mode:false, config_locked:true};
    const STANDBY = {mode:'STANDBY', dev_mode:false, config_locked:false};
    const editable = root => page.evaluate(sel => [...document.querySelectorAll(sel)].flatMap(area =>
      [...area.querySelectorAll('input,select,textarea')].filter(e => !e.disabled && !e.closest('[data-lock-keep]'))
        .map(e => e.getAttribute('aria-label') || e.id || e.outerHTML.slice(0, 80))), root);
    await page.request.post(base + '/__sim/scenario/full');

    // Hardware: a change of mode while an editor is open, then opening another one.
    await mode(STANDBY);
    await page.goto(base + '/hardware.html');
    const edit = page.locator('main button:text-is("Edit")');
    await edit.first().click();
    const add = page.locator("[onclick^='addRegistryChannel']").first();
    assert.equal(await add.isDisabled(), false);
    const naturallyDisabled = await page.locator('main :is(input,select,textarea):disabled').count();
    assert.ok((await editable('main')).length > 0);
    await mode(RUNNING);
    await page.locator('#standby-warn').waitFor();
    await page.waitForFunction(() => document.querySelector("[onclick^='addRegistryChannel']").disabled);
    assert.deepEqual(await editable('main'), []);
    await edit.first().click();
    await page.waitForTimeout(100);
    assert.deepEqual(await editable('main'), [], 'an editor opened while running is read-only');
    assert.equal(await page.locator('main .page-jump select').isDisabled(), false);
    await mode(STANDBY);
    await page.locator('#standby-warn').waitFor({state:'hidden'});
    assert.equal(await page.locator('[data-ot-locked]').count(), 0);
    assert.ok(await page.locator('main :is(input,select,textarea):disabled').count() >= naturallyDisabled,
      'fields that were unavailable before stay unavailable');
    assert.equal(await add.isDisabled(), false);

    // Controllers: rules cannot be changed, but live edits in Developer Mode still can.
    await mode(RUNNING);
    await page.goto(base + '/controllers.html');
    await page.locator('#lock-warn').waitFor();
    await page.waitForFunction(() => document.querySelector('#controller-overview').children.length);
    const overview = '#controller-overview :is(input,select,textarea,button):enabled';
    assert.equal(await page.locator(overview).count(), 0);

    // Live tuning is offered here, opens only the marked values and ends with the run.
    const allow = page.locator('#btn-live-tuning');
    assert.equal(await allow.textContent(), 'Allow live tuning');
    await allow.click();
    await page.locator('dialog[open] button, [role=dialog] button').filter({hasText:'Allow live tuning'}).click();
    await page.locator('#lock-warn.live').waitFor();
    const open = await page.locator(overview).evaluateAll(all => all.map(e =>
      ({id:e.id || e.getAttribute('aria-label'), live:!!e.closest('[data-applies-live]')})));
    assert.deepEqual(open.filter(e => !e.live), []);
    for (const id of ['cf-th_ru', 'cf-th_rd', 'cf-di_tr', 'cf-th_mx', 'Fuel at minimum throttle (%)', 'Fuel at full throttle (%)'])
      assert.ok(open.some(e => e.id === id), id + ' can be tuned while running');
    const ramp = page.locator('#cf-th_ru');
    await page.evaluate(() => { for (let e = document.getElementById('cf-th_ru'); e; e = e.parentElement) if (e.tagName === 'DETAILS') e.open = true; });
    await ramp.fill('4300');
    await ramp.blur();
    await page.evaluate(() => { saveConfig(); });
    await page.getByRole('button', {name:'Save anyway'}).click();
    await page.locator('#save-recap-confirm-btn').click();
    await page.waitForFunction(() => /Applied live|Live update queued/.test(document.body.innerText));
    assert.deepEqual((await (await page.request.get(base + '/__sim/state')).json()).last_config_patch, {throttle:{ramp_up_ms:4300}});
    const full = page.locator('[data-live-rule][aria-label="Fuel at full throttle (%)"]');
    await full.evaluate(e => { for (; e; e = e.parentElement) if (e.tagName === 'DETAILS') e.open = true; });
    await full.fill('85');
    await full.blur();
    await page.evaluate(() => { saveConfig(); });
    await page.locator('#save-recap-confirm-btn').click();  // the same warning is not repeated
    await page.waitForFunction(() => !_cfgDirty && !_cfgSavePending);
    const state = await (await page.request.get(base + '/__sim/state')).json();
    assert.equal(state.last_config_patch.main_fuel.output_max, .85);
    assert.deepEqual(Object.keys(state.last_config_patch), ['main_fuel'], 'other controllers are not sent');
    assert.equal(state.data.dev_mode, false, 'live tuning does not use Developer Mode');
    await mode({...RUNNING, mode:'SHUTDOWN', live_tuning:false});
    await page.locator('#lock-warn:not(.live)').waitFor();
    assert.equal(await page.locator(overview).count(), 0);
    assert.equal(await allow.isVisible(), false);
    await mode(STANDBY);
    await page.locator('#lock-warn').waitFor({state:'hidden'});
    assert.ok(await page.locator(overview).count() > open.length);

    // Calibration says why a calibration cannot be saved now.
    await page.goto(base + '/calibration.html');
    const note = page.locator('#calibration-active-note');
    await page.waitForFunction(() => document.getElementById('conn').classList.contains('connected'));
    assert.equal(await note.isVisible(), false);
    await mode(RUNNING);
    await note.waitFor();
    await mode(STANDBY);
    await note.waitFor({state:'hidden'});

    // Dashboard: numbers and bars fade together when the readings are old.
    await page.goto(base + '/index.html');
    await page.waitForFunction(() => window._lastData?.mode || document.querySelector('#n1')?.textContent !== '—');
    const opacity = stale => page.evaluate(on => {
      document.body.classList.toggle('telemetry-stale', on);
      return ['#n1', '#n1-gauge-bar'].map(s => {
        let o = 1;
        for (let e = document.querySelector(s); e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
        return o;
      });
    }, stale);
    const live = await opacity(false), old = await opacity(true);
    live.forEach((o, i) => assert.ok(old[i] < o * .6, `old value ${i} looks old`));
    assert.deepEqual(errors, []);
    console.log('Running lock audit passed');
  } finally {
    await browser.close();
  }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
