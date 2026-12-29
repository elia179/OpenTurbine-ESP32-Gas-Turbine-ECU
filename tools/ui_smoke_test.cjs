const {clickConfigFilter} = require('./save_controls_helper.cjs');
const {clickSaveControls}=require('./save_controls_helper.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const base = 'http://127.0.0.1:8766';

async function waitShown(page, selector, shown) {
  await page.waitForFunction(
    ({ selector, shown }) => {
      const element = document.querySelector(selector);
      return element && (getComputedStyle(element).display !== 'none') === shown;
    },
    { selector, shown }
  );
}

async function text(page, selector) {
  return (await page.locator(selector).textContent()).trim();
}

async function state(page) {
  return (await page.request.get(`${base}/__sim/state`)).json();
}

async function scenario(page, name) {
  const response = await page.request.post(`${base}/__sim/scenario/${name}`);
  assert.equal(response.ok(), true, `scenario ${name} request failed`);
  if (page.url().startsWith(base)) await page.evaluate(() => sessionStorage.clear());
}

async function openConfigWorkspace(page) {
  await page.waitForSelector('.config-group', { state: 'attached' });
  await page.evaluate(() => document.querySelectorAll('.config-group,.protection-card').forEach(group => { group.open = true; }));
}

function installedBrowser() {
  const candidates = [
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe')
  ].filter(Boolean);
  return candidates.find(candidate => fs.existsSync(candidate));
}

(async () => {
  globalThis.OT_UI_SIM_PORT = 8766;
  await import('./ui_mock_server.mjs');
  const executablePath = installedBrowser();
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const page = await browser.newPage();
  page.on('pageerror', error => console.error(`Browser page error: ${error.message}`));
  page.on('dialog', async dialog => {
    if (dialog.type() === 'beforeunload') await dialog.accept();
    else {
      console.error(`Browser dialog: ${dialog.message()}`);
      await dialog.dismiss();
    }
  });
  const results = [];
  let saved;

  try {
    await page.addInitScript(()=>{
      if(!localStorage.ot_dashboard_card_views_v1) localStorage.ot_dashboard_card_views_v1=JSON.stringify(Object.fromEntries(['n1','n2','tot','tit','p1','p2','oil','torque','battery','oil-temp'].map(k=>[k+'-card',{detail:'normal',size:'auto',chart:'both'}])));
    });
    await page.goto(base);
    await page.evaluate(() => localStorage.clear());
    await scenario(page, 'full');
    await page.reload();
    await waitShown(page, '#n1-card', true);
    await waitShown(page, '#beta-ack-overlay', false);
    await waitShown(page, '#theme-firstrun', false);
    await waitShown(page, '#getting-started-banner', false);
    results.push('first-run overlays and commissioning guide never cover an active engine dashboard');
    await page.request.post(`${base}/__sim/data`, { data: { mode: 'STANDBY' } });

    // Fresh profile → the beta safety notice must appear and gate clicks;
    // acknowledge it the way a tester would, then continue the smoke run.
    await waitShown(page, '#beta-ack-overlay', true);
    await page.locator('#beta-ack-check').check();
    await page.locator('#beta-ack-btn').click();
    await waitShown(page, '#beta-ack-overlay', false);
    assert.equal(await page.evaluate(() => localStorage.getItem('ot_beta_notice_ack_v1')), '1');
    results.push('beta safety notice gates a fresh profile and is dismissible via checkbox + continue');
    // First-run theme chooser appears right after the beta notice; dismiss it like a tester would.
    await waitShown(page, '#theme-firstrun', true);
    await page.locator('#theme-firstrun button.primary').click();
    await waitShown(page, '#theme-firstrun', false);
    assert.equal(await page.evaluate(() => localStorage.getItem('ot_theme_onboarded_v1')), '1');
    results.push('first-run theme chooser appears after the beta notice and is dismissible');
    await scenario(page, 'full');
    await waitShown(page, '#getting-started-banner', false);
    assert.equal(await text(page, '#fw-version'), 'vsim-1.0.0');
    assert.equal(await text(page, '#sys-reset-reason'), 'Power on');
    const units = page.getByRole('group',{name:'Display units'});
    assert.equal(await units.locator('button').count(),2);
    const sequenceEvents = await page.evaluate(() => [
      friendlyEventText('Seq: SetOutput'),
      friendlyEventText('Aborted at: SafetyHold'),
      friendlyEventText('Shutdown fault at: FinalStop'),
      friendlyEventText('Seq: Custom oil check'),
      faultDescriptionText({fault_description:'STARTUP_ABORT: SafetyHold'}).split('\n')[0]
    ]);
    assert.deepEqual(sequenceEvents, [
      'Sequence: Set Output',
      'Aborted at: Final Startup Checks',
      'Shutdown fault at: Wait for Complete Stop',
      'Sequence: Custom oil check',
      'Startup aborted at sequence step: Final Startup Checks.'
    ]);
    assert.equal(await text(page, '#registry-input-value-operator_throttle'), '50.0');
    assert.equal(await text(page, '#registry-input-value-operator_idle'), '28.0');
    assert.equal(await page.evaluate(() =>
      ['tot-card', 'tit-card', 'n1-card', 'n2-card'].every(id =>
        document.querySelector('#temperature-cards').contains(document.getElementById(id)))), true);
    assert.equal(await page.locator('[data-registry-input-id="operator_throttle"]').count(), 0);
    assert.equal(await page.locator('[data-registry-input-id="operator_idle"]').count(), 0);
    assert.equal(await page.locator('[data-registry-input-id="start_switch"]').count(), 0);
    assert.equal(await page.locator('[data-registry-input-id="stop_switch"]').count(), 0);
    assert.match(await text(page, '#di-state-items'), /Start Switch\s*OFF.*Stop Switch\s*OFF/s);
    const compactRender = await page.evaluate(() => {
      renderRegistryInputCards({ registry_inputs: [
        { id: 'operator_throttle', value: .42, healthy: true },
        { id: 'operator_idle', value: .17, healthy: true },
        { id: 'start_switch', value: 0, healthy: true },
        { id: 'stop_switch', value: 0, healthy: true }
      ] });
      return {
        throttle: document.getElementById('registry-input-value-operator_throttle')?.textContent,
        idle: document.getElementById('registry-input-value-operator_idle')?.textContent,
        switches: document.getElementById('di-state-items')?.textContent
      };
    });
    assert.equal(await page.locator('.registry-input-card').count(), 0);
    assert.equal(compactRender.throttle, '42.0');
    assert.equal(compactRender.idle, '17.0');
    assert.match(compactRender.switches, /Start Switch\s*OFF.*Stop Switch\s*OFF/s);
    const compactV2 = await page.evaluate(() => {
      const v = Array(73).fill(0);
      Object.assign(v, {0:12345, 4:654, 6:123, 7:101, 15:1520, 16:1610, 17:423, 20:376, 25:335, 37:15000, 72:777});
      const prior = {
        registry_inputs:[{id:'pressure_test'}],
        registry_outputs:[{id:'starter_test'}]
      };
      const decoded = decodeCompactTelemetry({
        cv:2, s:91, m:1, v,
        f:(2 ** 3) + (2 ** 5) + (2 ** 18) + (2 ** 20),
        g:(2 ** 26) + (2 ** 27) + (2 ** 29) + (2 ** 31),
        io:1, ih:1, ia:1, oo:1, oh:1, di:5,
        iv:[12.345], ir:[2048], ov:[674], oc:[12],
        am:2, sq:[3,8], u:99, bc:4, rr:1, lg:2, lq:3, lc:0, tr:7
      }, prior);
      return {
        mode:decoded.mode, n1:decoded.n1, tot:decoded.tot, oil:decoded.oil,
        p1:decoded.p1, throttle:decoded.throttle_input_norm,
        fuel:decoded.throttle_effective, starter:decoded.starter_demand,
        maxN1:decoded.max_n1, n1Healthy:decoded.n1_healthy,
        starterOn:decoded.starter_enabled, igniterOn:decoded.igniter_on,
        hardwareReady:decoded.hardware_ready, loggerHealthy:decoded.session_logger_healthy,
        limitedStart:decoded.limited_start_allowed, seq:[decoded.seq_block_idx,decoded.seq_block_total],
        throttleUs:decoded.throttle_input_us, idleUs:decoded.idle_input_us,
        abFlameRaw:decoded.ab_flame_raw,
        input:decoded.registry_inputs[0], output:decoded.registry_outputs[0]
      };
    });
    assert.deepEqual(compactV2, {
      mode:'STARTUP', n1:12345, tot:654, oil:1.23, p1:1.01, throttle:.423,
      fuel:.376, starter:.335, maxN1:15000, n1Healthy:true, starterOn:true,
      igniterOn:true, hardwareReady:true, loggerHealthy:true, limitedStart:true,
      seq:[3,8], throttleUs:1520, idleUs:1610, abFlameRaw:777,
      input:{id:'pressure_test',value:12.345,raw:2048,raw_fresh:true,healthy:true},
      output:{id:'starter_test',demand:.674,current_amps:1.2,current_healthy:true}
    });
    results.push('compact v2 decodes all live numerical, health, input, and output arrays');
    await scenario(page, 'full');
    await page.waitForFunction(() => document.getElementById('di-state-items')?.textContent?.includes('Maintenance Interlock'));
    assert.equal(await page.evaluate(() =>
      ['tot-card', 'tit-card', 'n1-card', 'n2-card'].every(id =>
        document.getElementById(id)?.classList.contains('big')) &&
      ['tot-sparkline', 'tit-sparkline', 'n1-sparkline', 'n2-sparkline'].every(id =>
        document.getElementById(id) instanceof HTMLCanvasElement)), true);
    assert.equal(await page.evaluate(() =>
      ['gauge-bar', 'abs-label', 'approach-warn'].every(suffix =>
        document.getElementById(`n1-${suffix}`) && document.getElementById(`n2-${suffix}`))), true);
    assert.equal(await text(page, '#n2-abs-label'), '24,200 / 30,000 RPM');
    const shutdownGauge = await page.evaluate(() => {
      const read = id => {
        const bar = document.getElementById(id);
        const wrap = bar.parentElement;
        const markerStyle = getComputedStyle(wrap, '::after');
        return {width:parseFloat(bar.style.width), color:getComputedStyle(bar).backgroundColor,
          visible:getComputedStyle(wrap).display !== 'none' && getComputedStyle(wrap).visibility !== 'hidden',
          marker:markerStyle.content, markerTop:markerStyle.top, markerBottom:markerStyle.bottom,
          high:wrap.classList.contains('shutdown-limit-high'),
          numberColor:document.getElementById(id.replace(/-gauge-bar$/, '')).style.color,
          numberTransition:getComputedStyle(document.getElementById(id.replace(/-gauge-bar$/, ''))).transitionDuration};
      };
      document.getElementById('n1-gauge-bar').style.transition = 'none';
      setShutdownGaugeBar('n1-gauge-bar', 800, 1000, true);
      const yellow = read('n1-gauge-bar');
      setShutdownGaugeBar('n1-gauge-bar', 970, 1000, true);
      const nearTrip = read('n1-gauge-bar');
      setShutdownGaugeBar('n1-gauge-bar', 1000, 1000, true);
      const trip = read('n1-gauge-bar');
      setShutdownGaugeBar('n1-gauge-bar', 1100, 1000, true);
      const overshoot = read('n1-gauge-bar');
      setShutdownGaugeBar('n1-gauge-bar', 800, 1000, false);
      const displayOnly = read('n1-gauge-bar');
      setShutdownGaugeBar('n1-gauge-bar', 1100, 0, false);
      const noScale = read('n1-gauge-bar');
      const noScaleNumberColor = document.getElementById('n1').style.color;
      setLowLimitStatus('batt-voltage', 10, 10, true, true);
      const lowTrip = document.getElementById('batt-voltage').style.color;
      setLowLimitStatus('batt-voltage', 12, 10, true, true);
      const lowHealthy = document.getElementById('batt-voltage').style.color;
      setLowLimitStatus('batt-voltage', 10, 10, true, false);
      const lowAdvisory = {color:document.getElementById('batt-voltage').style.color,
        title:document.getElementById('batt-voltage').title};
      setLowLimitStatus('batt-voltage', 10, 10, false, false);
      const lowSafetyOff = document.getElementById('batt-voltage').style.color;
      applyData({mode:'STARTUP', has_tot:true, has_tit:true, egt_source:1,
        tot:850, tot_limit:1000, startup_egt_limit:900, egt_limit_active:true,
        tit:850, tit_limit:0, n1:800, rpm_limit:0, rpm_limit_active:false,
        n2:900, n2_limit:1000, n2_limit_active:false, oil:0, oil_running_min:0,
        batt_voltage:12, batt_volt_min:0, fuel_press:0, fuel_press_min:0});
      const startup = {tot:read('tot-gauge-bar'), tit:read('tit-gauge-bar'),
        n1:read('n1-gauge-bar'), n2:read('n2-gauge-bar'),
        totLabel:document.getElementById('tot-abs-label').textContent,
        n2Label:document.getElementById('n2-abs-label').textContent};
      applyData({mode:'STARTUP', tot:850, tot_limit:0, startup_egt_limit:900});
      const startupOnly = read('tot-gauge-bar');
      return {yellow, nearTrip, trip, overshoot, displayOnly, noScale, noScaleNumberColor,
        lowTrip, lowHealthy, lowAdvisory, lowSafetyOff, startup, startupOnly};
    });
    assert.ok(Math.abs(shutdownGauge.yellow.width - 72) < .1);
    assert.ok(Math.abs(shutdownGauge.nearTrip.width - 87.3) < .1);
    assert.ok(Math.abs(shutdownGauge.trip.width - 90) < .1);
    assert.ok(Math.abs(shutdownGauge.overshoot.width - 99) < .1);
    assert.equal(shutdownGauge.yellow.high, true);
    assert.equal(shutdownGauge.yellow.marker, '""');
    assert.equal(shutdownGauge.yellow.markerTop, '-3px');
    assert.equal(shutdownGauge.yellow.markerBottom, '-3px');
    assert.equal(shutdownGauge.yellow.numberColor, '');
    assert.equal(shutdownGauge.nearTrip.numberColor, 'var(--yellow)');
    assert.equal(shutdownGauge.trip.numberColor, 'var(--red)');
    assert.equal(shutdownGauge.trip.numberTransition, '0s');
    assert.equal(shutdownGauge.overshoot.numberColor, 'var(--red)');
    assert.equal(shutdownGauge.displayOnly.numberColor, '');
    assert.notEqual(shutdownGauge.yellow.color, shutdownGauge.nearTrip.color);
    assert.ok(Math.abs(shutdownGauge.displayOnly.width - 72) < .1);
    assert.equal(shutdownGauge.displayOnly.visible, true);
    assert.equal(shutdownGauge.displayOnly.high, false);
    assert.equal(shutdownGauge.displayOnly.marker, 'none');
    assert.equal(shutdownGauge.displayOnly.color, shutdownGauge.yellow.color);
    assert.equal(shutdownGauge.noScale.visible, false);
    assert.equal(shutdownGauge.noScaleNumberColor, '');
    assert.notEqual(shutdownGauge.lowTrip, shutdownGauge.lowHealthy);
    assert.equal(shutdownGauge.lowAdvisory.color, shutdownGauge.lowTrip);
    assert.match(shutdownGauge.lowAdvisory.title, /advisory only/i);
    assert.equal(shutdownGauge.lowSafetyOff, '');
    assert.equal(await page.locator('#batt-gauge-bar').count(), 0);
    assert.equal(await page.locator('#oil-gauge-bar').count(), 0);
    assert.equal(await page.locator('#fuel-press-gauge-bar').count(), 0);
    assert.ok(Math.abs(shutdownGauge.startup.tot.width - 85) < .1);
    assert.ok(Math.abs(shutdownGauge.startupOnly.width - 85) < .1);
    assert.match(shutdownGauge.startup.totLabel, /900/);
    assert.equal(shutdownGauge.startup.n2.visible, true);
    assert.equal(shutdownGauge.startup.n2.high, false);
    assert.doesNotMatch(shutdownGauge.startup.n2Label, /advisory only/);
    for (const id of ['tit','n1'])
      assert.equal(shutdownGauge.startup[id].visible, false, `${id} has no configured scale`);
    results.push('configured limits scale and color advisory bars with safety off; only enabled trips get a shutdown marker');
    await scenario(page, 'full');
    await page.evaluate(() => _showRunSummary({
      mode: 'STANDBY', has_n1: true, max_n1: 67100,
      has_n2: true, max_n2: 24900
    }, 65000));
    assert.match(await text(page, '#run-summary-stats'), /Peak N2:\s+24,900 RPM/);
    assert.equal(await page.locator('#run-summary-timeline').evaluate(el => el.tagName === 'DETAILS' && !el.open), true,
      'the run summary keeps its startup steps folded');
    await page.locator('#run-summary-card button[title="Dismiss"]').click();
    assert.equal(await page.evaluate(() =>
      ['oil-card', 'oil-temp-card', 'oilpump-current-card'].every(id =>
        document.querySelector('#speed-cards').contains(document.getElementById(id)))), true);
    assert.equal(await page.evaluate(() => {
      const mode = document.querySelector('.mode-row');
      const outputs = document.getElementById('actuator-output-cards');
      const adv = document.getElementById('adv-act-section');
      return !!mode && !!outputs && !!adv &&
        !!(mode.compareDocumentPosition(adv) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        !!(adv.compareDocumentPosition(outputs) & Node.DOCUMENT_POSITION_FOLLOWING);
    }), true);
    assert.equal(await text(page, '#hour-start-count'), '12');
    assert.equal(await page.locator('[data-registry-input-id="thrust_main"]').count(), 0);
    assert.equal(await page.locator('#thrust-card').isVisible(), true);
    assert.equal(await page.locator('[data-registry-input-id="maintenance_interlock"]').count(), 0);
    assert.equal(await page.locator('#di-states-wrap').isVisible(), true);
    assert.match(await text(page, '#di-state-items'), /Maintenance Interlock\s*ON/);
    assert.equal(await page.locator('#di-state-items .switch-input-state.is-caution').count(), 1);
    assert.equal(await page.locator('#di-state-items .switch-input-state').first().evaluate(el =>
      ['', 'none'].includes(getComputedStyle(el, '::before').content)), true);
    assert.deepEqual(await page.evaluate(() => [
      formatTelemetryAge(5900), formatTelemetryAge(65400), formatTelemetryAge(3723000)
    ]), ['5 s', '1m 5s', '1h 2m 3s']);
    const staleGeometry = await page.evaluate(() => {
      // Measure in the same task so a healthy telemetry tick cannot clear
      // this deliberately injected stale state between the two operations.
      setTelemetryStale(true, 4200);
      const nav = document.querySelector('nav').getBoundingClientRect();
      const banner = document.getElementById('telemetry-stale-banner').getBoundingClientRect();
      return { navBottom: nav.bottom, bannerTop: banner.top, bannerBottom: banner.bottom };
    });
    assert.ok(staleGeometry.bannerTop >= staleGeometry.navBottom - 0.5);
    assert.ok(staleGeometry.bannerBottom > staleGeometry.bannerTop);
    await page.evaluate(() => setTelemetryStale(false));
    results.push('compact switch/operator inputs stay out of sensor cards and stale telemetry stays below navigation');

    const afterburnerHelp = await page.evaluate(() => {
      const saved = {ab_trigger_source:0,limp_mode:false,..._lastData};
      const button = document.getElementById('btn-ab-fire');
      const titles = [{mode:'STANDBY'}, {mode:'RUNNING',limp_mode:true},
        {mode:'RUNNING',ab_trigger_source:1}].map(change => {
        applyData({...saved,...change});
        return button.title;
      });
      applyData(saved);
      return titles;
    });
    assert.match(afterburnerHelp[0], /only while the engine is RUNNING/);
    assert.match(afterburnerHelp[1], /unavailable in reduced-power mode/);
    assert.match(afterburnerHelp[2], /configured afterburner trigger/);
    await page.locator('#btn-ab-fire').click();
    assert.equal(await text(page, '#ot-dialog-title'), 'Fire afterburner?');
    assert.match(await text(page, '#ot-dialog-message'), /AB igniter, fuel valve, and fuel pump.*N1.*RPM.*TOT.*°C/is);
    await page.locator('#ot-dialog-cancel').click();
    results.push('dashboard prioritizes primary data, oil cards, and actuator outputs below start/stop');
    assert.equal(await page.locator('.dashboard-hide-card:visible').count(), 0,
      'card controls must stay invisible during normal dashboard use');
    assert.equal(await page.locator('.dashboard-limit-edit-links:visible').count(), 0,
      'limit links must stay hidden during normal dashboard use');
    await page.locator('#dashboard-card-edit-btn').click();
    for (const [card, field] of Object.entries({
      'n1-card':'rpm_limit', 'n2-card':'n2_rpm_limit', 'tot-card':'tot_limit',
      'tit-card':'sf_tit', 'oil-card':'oil_rm', 'oil-temp-card':'sf_ot',
      'fuel-press-card':'sf_fp', 'batt-card':'sf_bv'
    })) {
      assert.match(await page.locator(`#${card} .dashboard-limit-edit-links a`).first().getAttribute('href'),
        new RegExp(`^/safety\\.html(?:\\?[^#]+)?#cf-${field}$`),
        `${card} must link to its exact limit field`);
    }
    for (const card of ['tot-card', 'tit-card']) {
      const links = await page.locator(`#${card} .dashboard-limit-edit-links a`).evaluateAll(anchors => anchors.map(anchor => anchor.getAttribute('href')));
      assert.ok(links.some(href => /^\/safety\.html(?:\?[^#]+)?#cf-sf_st$/.test(href)),
        `${card} must also link to the STARTUP EGT reference (found ${links.join(', ')})`);
    }
    assert.ok(await page.locator('.dashboard-limit-edit-links:visible').count() > 0);
    assert.ok(await page.locator('.dashboard-hide-card:visible').count() > 0,
      'layout controls should appear only in Edit cards mode');
    for (const id of ['last-event-card', 'uptime-card', 'hour-meter-card', 'system-card']) {
      assert.equal(await page.locator(`#${id} .dashboard-hide-card`).count(), 1,
        `${id} should be optionally hideable`);
    }
    const events = await page.evaluate(() => {
      const shown = _lastData.last_event;
      for (let i = 1; i <= 6; i++) { showEvents('Test event ' + i); showEvents('Test event ' + i); }
      const result = {now:document.getElementById('last-event').textContent,
        before:[...document.querySelectorAll('#event-history li')].map(li => li.firstChild.textContent),
        timed:/\d/.test(document.getElementById('last-event-at').textContent)};
      localStorage.removeItem(_sparkStorageKey + ':events'); _events = null;
      showEvents(friendlyEventText(shown));
      return result;
    });
    assert.deepEqual(events, {now:'Test event 6', before:['Test event 5','Test event 4','Test event 3','Test event 2'], timed:true},
      'the event card lists the four events before the current one, without repeats');
    assert.equal(await page.locator('.mode-row .dashboard-hide-card').count(), 0,
      'engine state and start/stop controls must never be hideable');
    await page.locator('#uptime-card .dashboard-hide-card').click();
    assert.equal(await page.locator('#uptime-card').evaluate(el => el.classList.contains('dashboard-user-hidden')), true);
    await page.locator('#dashboard-hidden-cards button', {hasText:'Show Uptime'}).click();
    assert.equal(await page.locator('#uptime-card').evaluate(el => el.classList.contains('dashboard-user-hidden')), false);
    await page.locator('#hour-meter-card .dashboard-hide-card').click();
    assert.equal(await page.getByRole('button', {name:'Show Hour Meter'}).count(), 1);
    await page.getByRole('button', {name:'Show Hour Meter'}).click();
    await page.locator('#torque-card .dashboard-hide-card').click();
    assert.equal(await page.locator('#torque-card').evaluate(el => el.classList.contains('dashboard-user-hidden')), true);
    assert.match(await text(page, '#dashboard-hidden-cards'), /Show Torque/i);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ot_dashboard_hidden_cards_v1') || '[]').includes('torque-card')), true);
    await page.locator('#dashboard-card-edit-btn').click();
    assert.equal(await page.locator('.dashboard-hide-card:visible').count(), 0);
    await page.reload();
    await waitShown(page, '#n1-card', true);
    assert.equal(await page.locator('#torque-card').evaluate(el => el.classList.contains('dashboard-user-hidden')), true,
      'hidden cards should remain hidden in this browser after reload');
    await page.locator('#dashboard-card-edit-btn').click();
    await page.locator('#dashboard-hidden-cards button', {hasText:'Show Torque'}).click();
    assert.equal(await page.locator('#torque-card').evaluate(el => el.classList.contains('dashboard-user-hidden')), false);
    assert.equal(await page.locator('#dashboard-custom-section').isVisible(), false,
      'default dashboard should keep its named groups');
    await page.locator('#dashboard-arrange-btn').click();
    assert.equal(await page.locator('#dashboard-custom-section').isVisible(), true);
    assert.equal(await page.locator('#dashboard-custom-cards > .dashboard-customizable-card').count(),
      await page.evaluate(() => dashboardCardIds().filter(id => document.getElementById(id)).length));
    assert.equal(await page.locator('.mode-row').evaluate(el =>
      el.parentElement.id === 'dashboard-custom-cards'), true, 'engine controls join the user layout');
    const uptimeBefore = await page.locator('#uptime-card').evaluate(el =>
      [...el.parentElement.children].indexOf(el));
    await page.locator('#uptime-card .dashboard-drag-handle').focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.locator('#uptime-card').evaluate(el =>
      [...el.parentElement.children].indexOf(el)), uptimeBefore + 1,
    'arrow keys should reorder cards');
    const n1IndexBefore = await page.locator('#n1-card').evaluate(el =>
      [...el.parentElement.children].indexOf(el));
    // Both rows must be on screen before the drag, including after layout changes.
    await page.locator('#n1-card').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
    await page.locator('#n1-card .dashboard-drag-handle').evaluate(el =>
      window.scrollBy({top: el.getBoundingClientRect().top - 72, behavior: 'instant'}));
    const dragStart = await page.locator('#n1-card .dashboard-drag-handle').boundingBox();
    const dragTarget = await page.locator('#n2-card').boundingBox();
    assert.ok(dragStart.y>=48 && dragTarget.y+dragTarget.height*.7<page.viewportSize().height,'visible drag path');
    await page.mouse.move(dragStart.x + dragStart.width / 2, dragStart.y + dragStart.height / 2);
    await page.mouse.down();
    await page.mouse.move(dragTarget.x + dragTarget.width * .8,
      dragTarget.y + dragTarget.height * .7, {steps:8});
    await page.mouse.up();
    assert.notEqual(await page.locator('#n1-card').evaluate(el =>
      [...el.parentElement.children].indexOf(el)), n1IndexBefore,
    'pointer drag should reorder cards');
    await page.locator('#dashboard-card-edit-btn').click();
    await page.reload();
    await waitShown(page, '#n1-card', true);
    assert.equal(await page.locator('#dashboard-custom-section').isVisible(), true,
      'custom order should persist in this browser');
    await page.locator('#dashboard-card-edit-btn').click();
    await page.locator('#dashboard-reset-btn').click();
    assert.equal(await page.locator('#dashboard-custom-section').isVisible(), false);
    assert.equal(await page.locator('#temperature-group').isVisible(), true,
      'reset should restore named groups');
    assert.equal(await page.evaluate(() => localStorage.getItem('ot_dashboard_card_order_v1')), null);
    await page.locator('#dashboard-card-edit-btn').click();
    results.push('dashboard card decluttering stays invisible outside Edit cards mode and persists per browser');
    results.push('dashboard drag, keyboard reorder, persistence, and reset preserve fixed controls');
    results.push('manual afterburner fire requires a live-state confirmation while AB stop remains immediate');
    await page.request.post(`${base}/__sim/data`, { data: {
      mode: 'STANDBY', bench_mode: false, stop_switch_active: false,
      stop_switch_configured: true, stop_switch_healthy: true,
      has_n1: true, n1: 0, n1_healthy: true,
      has_tot: true, has_tit: true, egt_source: 1, tot: 24, tot_healthy: true,
      has_oil_press: true, oil: 0, oil_healthy: true
    } });
    await page.waitForFunction(() => document.getElementById('mode-badge')?.textContent === 'STANDBY' &&
      _lastData?.stop_switch_healthy === true && Number.isInteger(_lastData?.startup_seq_count));
    await page.evaluate(() => showStartConfirm());
    const startChecks = await text(page, '#start-confirm-checks');
    assert.match(startChecks, /ECU mode\s*STANDBY/i);
    assert.match(startChecks, /N1\s*0 RPM\s*·\s*OK/i);
    assert.match(startChecks, /TOT\s*24 °C\s*·\s*OK/i);
    assert.match(startChecks, /Oil Press\s*0\.00 bar\s*·\s*OK/i);
    assert.match(startChecks, /STOP input\s*Released/i);
    assert.match(startChecks, /Safety state\s*Normal checks/i);
    assert.match(startChecks, /Startup sequence\s*\d+ blocks?/i);
    await page.evaluate(() => cancelStart());
    const startBlockVisibility = await page.evaluate(() => {
      const state = {..._lastData, mode:'STANDBY', seq_has_errors:true,
        seq_has_structural_errors:false, bench_mode:false, stop_switch_active:false};
      applyData(state);
      const reason = document.getElementById('start-block-reason');
      const blocked = {disabled:document.getElementById('btn-start').disabled,
        visible:getComputedStyle(reason).display !== 'none', text:reason.textContent,
        link:reason.querySelector('a')?.getAttribute('href')};
      applyData({...state, seq_has_errors:false, stop_switch_active:true});
      const stop = document.getElementById('stop-switch-warn');
      blocked.stopVisible = getComputedStyle(stop).display !== 'none';
      blocked.reasonHiddenForStop = getComputedStyle(reason).display === 'none';
      applyData({...state, seq_has_errors:false, stop_switch_active:false});
      return blocked;
    });
    assert.equal(startBlockVisibility.disabled, true);
    assert.equal(startBlockVisibility.visible, true);
    assert.match(startBlockVisibility.text, /START unavailable.*hardware that is not configured/i);
    assert.match(startBlockVisibility.link, /^\/sequence\.html(?:\?v=\d{8}[a-z])?#seq-validation-banner$/);
    assert.equal(startBlockVisibility.stopVisible, true);
    assert.equal(startBlockVisibility.reasonHiddenForStop, true);
    const staleStartRequestSent = await page.evaluate(async () => {
      await showStartConfirm();
      _telemetryStale = true;
      let sent = false;
      const originalFetch = window.fetch;
      window.fetch = (...args) => {
        if (String(args[0]).startsWith('/api/start')) sent = true;
        return originalFetch(...args);
      };
      confirmStart();
      window.fetch = originalFetch;
      _telemetryStale = false;
      return sent;
    });
    assert.equal(staleStartRequestSent, false);
    assert.match(await text(page, '.ot-dialog-message'), /START is no longer available.*telemetry is stale/is);
    await page.locator('#ot-dialog-confirm').click();
    await page.evaluate(()=>cancelStart());
    results.push('start confirmation exposes live checks and disabled START explains its interlock');

    await page.request.post(`${base}/__sim/data`, { data: {
      mode: 'STANDBY', tot: 731, tot_healthy: false, start_feedback: 4, limited_start_allowed: true,
      limited_start_sensor: 'TOT', limp_throttle_cap: 35
    } });
    await page.waitForFunction(() => _lastData?.limited_start_allowed === true);
    await page.evaluate(() => {
      const initial = _lastData;
      try {
        _lastData = {...initial, start_feedback: 4096, limited_start_sensor:'idle input'};
        renderStartChecks();
        if (!document.querySelector('#start-confirm-checks').textContent.includes('pump minimum') ||
            document.querySelector('#btn-confirm-start').disabled) throw Error('Missing idle fallback');
        _lastData = {...initial, start_feedback:4096 | 4, limited_start_allowed:false};
        renderStartChecks();
        if (!document.querySelector('#btn-confirm-start').disabled) throw Error('Unprotected combination');
      } finally { _lastData = initial; renderStartChecks(); }
    });
    const failedTotSparkLength = await page.evaluate(() => _sparkTot.length);
    assert.equal(await text(page, '#tot'), '—');
    await page.request.post(`${base}/__sim/data`, { data: { tot: 812, tot_healthy: false } });
    await page.waitForFunction(() => Number(_lastData?.tot) === 812);
    assert.equal(await text(page, '#tot'), '—');
    assert.equal(await page.evaluate(() => _sparkTot.length), failedTotSparkLength);
    assert.equal(await text(page, '#tot-abs-label'), 'N/A');
    assert.equal(await page.locator('#tot-abs-label').getAttribute('title'), 'Sensor reading unavailable');
    assert.equal(await page.locator('#tot-approach-warn').isVisible(), false);
    await page.evaluate(() => showStartConfirm());
    assert.equal(await page.locator('#btn-limited-start').count(), 0);
    assert.equal(await page.locator('#btn-confirm-limited-start').count(), 0);
    assert.equal(await text(page, '#btn-confirm-start'), 'Start Reduced Power');
    assert.equal(await page.locator('#btn-confirm-start').isDisabled(), false);
    assert.match(await text(page, '#start-confirm-checks'), /TOT feedback is unavailable.*fuel cap.*afterburner.*All other protections and start conditions still apply/is);
    await page.locator('#btn-confirm-start').click();
    await page.waitForFunction(() => _lastData?.mode === 'STARTUP' && _lastData?.limp_mode === true);
    saved = await state(page);
    assert.ok(saved.commands.some(command => command.cmd === 'START_LIMITED'));
    results.push('one eligible sensor failure changes the single confirmation action to reduced-power start and keeps failed readings stable');
    await scenario(page, 'full');
    await page.waitForFunction(() => _lastData?.mode === 'RUNNING' && Number(_lastData?.throttle_demand) === 0.61);
    const speed = await page.evaluate(() => {
      const before = {..._lastData};
      applyData({...before, n1:99999, n1_rpm_accel:500, n1_healthy:false});
      const read = id => document.getElementById(id);
      const failed = [read('n1').textContent, read('n1-rate-val').textContent,
        read('n1-abs-label').textContent, read('n1-approach-warn').style.display];
      applyData({...before, n1_healthy:true});
      return {failed, restored:read('n1').textContent};
    });
    assert.deepEqual(speed.failed, ['—','—','N/A','none']);
    assert.notEqual(speed.restored, '—');

    assert.equal((await text(page, '#getting-started-banner')).match(/[⚙🔧📋🔨▶]/u), null);
    assert.equal(await page.locator('.gs-steps a').first().evaluate(el => getComputedStyle(el).color), 'rgb(245, 245, 247)');
    results.push('getting-started checklist uses the high-contrast text colour for plain-text actions');

    await page.request.post(`${base}/__sim/data`, { data: {
      mode: 'RUNNING', bench_mode: false, egt_source: 2,
      has_tit: true, tit_healthy: false, throttle_feedback_inhibited:true,
      has_tot: true, tot_healthy: true,
      has_n1: true, n1_healthy: true
    } });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('throttle-feedback-inhibit-note')).visibility === 'visible');
    assert.equal(await text(page, '#tit-rise-rate-val'), '—');
    assert.equal(await text(page, '#tot-rise-rate-val'), '—');
    await page.request.post(`${base}/__sim/data`, { data: { tit_healthy: true } });
    await page.waitForFunction(() => document.getElementById('tit-rise-rate-val')?.textContent?.includes('2.5'));
    await page.request.post(`${base}/__sim/data`, { data: { tit_healthy: true, egt_source: 1, throttle_feedback_inhibited:false } });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('throttle-feedback-inhibit-note')).visibility === 'hidden');
    await page.waitForFunction(() => document.getElementById('tot-rise-rate-val')?.textContent?.includes('2.5'));
    assert.equal(await text(page, '#tit-rise-rate-val'), '—');
    assert.equal(await text(page, '#n1-rate-val'), '+850 rpm/s');
    assert.equal(await text(page, '#n2-rate-val'), '-120 rpm/s');
    assert.equal(await text(page, '#starter-en-state'), 'ON');
    assert.equal(await text(page, '#starter-pct'), '33');
    assert.equal(await text(page, '#fuel-sol-state'), 'OPEN');
    assert.equal(await text(page, '#igniter-state'), 'OFF');
    assert.equal(await text(page, '#igniter2-state'), 'OFF');
    assert.equal(await page.locator('#starter-en-state').evaluate(el => el.classList.contains('binary-state-active')), true);
    assert.equal(await page.locator('#fuel-sol-state').evaluate(el => el.classList.contains('binary-state-active')), true);
    assert.equal(await page.locator('#igniter-state').evaluate(el => el.classList.contains('binary-state-inactive')), true);
    assert.equal(await page.locator('#igniter-gauge-bar').count(), 0);
    assert.equal(await page.locator('#igniter2-gauge-bar').count(), 0);
    assert.equal(await text(page, '#glow-pct'), '20');
    assert.equal(await text(page, '#bleed-state'), '35');
    assert.equal(await text(page, '#bleed-unit'), '%');
    assert.equal(await text(page, '#coolfan-state'), '72');
    assert.equal(await text(page, '#coolfan-unit'), '%');
    assert.equal(await text(page, '#airstarter-state'), 'CLOSED');
    assert.equal(await text(page, '#scavenge-state'), '64');
    assert.equal(await text(page, '#scavenge-unit'), '%');
    assert.equal(await text(page, '#pitch-pct'), '38');
    assert.equal(await text(page, '#fp2-pct'), '42');
    assert.equal(await text(page, '#ab-pump-demand'), '27');
    assert.equal(await text(page, '#ab-pump-unit'), '%');
    assert.equal(await text(page, '#ab-sol-state'), 'VALVE CLOSED');
    assert.equal(await text(page, '#ab-arm-state'), 'ARMED');
    assert.equal(await page.locator('#ab-arm-state.ab-state-caution').count(), 1);
    assert.equal(await text(page, '#ab-flame-state'), 'NONE');
    assert.equal(await text(page, '#ab-trig-state'), 'IDLE');
    assert.equal(await page.locator('[data-registry-output-id="drain_valve"] .value').textContent(), 'ON');
    assert.equal(await page.locator('[data-registry-output-id="drain_valve"] .value.binary-state-active').count(), 1);
    assert.equal(await page.locator('[data-registry-output-id="drain_valve"] .gauge-bar-wrap').count(), 0);
    assert.equal(await page.locator('#starter-en-gauge-bar').count(), 0);
    assert.equal(await page.locator('#airstarter-gauge-bar').count(), 0);
    const gaugePercent = id => page.locator(id).evaluate(el =>
      100 * el.getBoundingClientRect().width / el.parentElement.getBoundingClientRect().width);
    await page.waitForTimeout(400);
    assert.ok(Math.abs(await gaugePercent('#throttle-gauge-bar') - 61) < 1.5);
    assert.ok(Math.abs(await gaugePercent('#oil-output-gauge-bar') - 43) < 1.5);
    assert.ok(Math.abs(await gaugePercent('#starter-gauge-bar') - 33) < 1.5);
    assert.ok(Math.abs(await gaugePercent('#glow-gauge-bar') - 20) < 1.5);
    assert.ok(Math.abs(await gaugePercent('#bleed-gauge-bar') - 35) < 1.5);
    assert.ok(Math.abs(await gaugePercent('#pitch-gauge-bar') - 38) < 1.5);
    assert.ok(Math.abs(await gaugePercent('#fp2-gauge-bar') - 42) < 1.5);
    assert.ok(Math.abs(await gaugePercent('#coolfan-gauge-bar') - 72) < 1.5);
    assert.ok(Math.abs(await gaugePercent('#scavenge-gauge-bar') - 64) < 1.5);
    assert.ok(Math.abs(await gaugePercent('#ab-pump-gauge-bar') - 27) < 1.5);
    assert.equal(await page.locator('[data-registry-output-id="bleed_valve"]').count(), 0);
    assert.equal(await page.locator('[data-registry-output-id="air_starter"]').count(), 0);
    await page.request.post(`${base}/__sim/data`, { data: {
      oil_pct: 18, starter_demand: 0.33, glow_plug_pct: 20,
      prop_pitch_demand: 0.38, fuel_pump2_demand: 0.12, ab_pump_demand: 0.10,
      registry_outputs: [
        {id:'oil_pump',purpose:'oil_pump',driver:11,demand:1},
        {id:'starter',purpose:'starter',driver:11,demand:1},
        {id:'glow_plug',purpose:'glow_plug',driver:11,demand:1},
        {id:'prop_pitch',purpose:'prop_pitch',driver:11,demand:0},
        {id:'fuel_pump',purpose:'fuel_pump',driver:11,demand:1},
        {id:'ab_pump',purpose:'ab_pump',driver:11,demand:1}
      ]
    } });
    await page.waitForFunction(() => document.getElementById('oil-pct')?.textContent === 'ON');
    assert.equal(await text(page, '#starter-pct'), 'ON');
    assert.equal(await text(page, '#glow-pct'), 'ON');
    assert.equal(await text(page, '#pitch-pct'), 'FINE');
    assert.equal(await text(page, '#fp2-pct'), 'ON');
    assert.equal(await text(page, '#ab-pump-demand'), 'ON');
    for (const id of ['oil-output-gauge-bar','starter-gauge-bar','glow-gauge-bar','pitch-gauge-bar','fp2-gauge-bar','ab-pump-gauge-bar']) {
      assert.equal(await page.locator(`#${id}`).evaluate(el => getComputedStyle(el.parentElement).display), 'none');
    }
    await page.request.post(`${base}/__sim/data`, { data: {
      throttle_demand:0, throttle_effective:0, oil_pct:0, starter_demand:0,
      starter_enabled:false, fuel_sol_open:false, igniter_on:false, igniter2_on:false,
      glow_plug_pct:0, bleed_valve_open:false, bleed_valve_demand:0,
      prop_pitch_demand:0, fuel_pump2_demand:0, cool_fan_on:false, cool_fan_demand:0,
      airstarter_open:false, oil_scavenge_on:false, oil_scavenge_demand:0,
      ab_sol_open:false, ab_pump_demand:0,
      registry_outputs: [
        {id:'main_fuel',purpose:'main_fuel',driver:5,demand:.77},
        {id:'oil_pump',purpose:'oil_pump',driver:11,demand:1},
        {id:'starter',purpose:'starter',driver:11,demand:1},
        {id:'starter_enable',purpose:'starter_enable',driver:11,demand:1},
        {id:'fuel_shutoff',purpose:'fuel_shutoff',driver:11,demand:1},
        {id:'igniter',purpose:'igniter',driver:11,demand:1},
        {id:'ab_igniter',purpose:'ab_igniter',driver:11,demand:1},
        {id:'glow_plug',purpose:'glow_plug',driver:11,demand:1},
        {id:'bleed_valve',purpose:'bleed_valve',driver:11,demand:1},
        {id:'prop_pitch',purpose:'prop_pitch',driver:11,demand:1},
        {id:'fuel_pump',purpose:'fuel_pump',driver:11,demand:1},
        {id:'cooling_fan',purpose:'cooling_fan',driver:11,demand:1},
        {id:'air_starter',purpose:'air_starter',driver:11,demand:1},
        {id:'scavenge_pump',purpose:'scavenge_pump',driver:11,demand:1},
        {id:'ab_solenoid',purpose:'ab_valve',driver:11,demand:1},
        {id:'ab_pump',purpose:'ab_pump',driver:11,demand:1}
      ]
    } });
    await page.waitForFunction(() => document.getElementById('throttle-demand')?.textContent === '77.0%');
    assert.equal(await text(page, '#throttle-demand'), '77.0%');
    for (const id of ['oil-pct','starter-pct','starter-en-state','igniter-state','igniter2-state',
      'glow-pct','fp2-pct','coolfan-state','scavenge-state','ab-pump-demand'])
      assert.equal(await text(page, `#${id}`), 'ON');
    for (const id of ['fuel-sol-state','bleed-state','airstarter-state'])
      assert.equal(await text(page, `#${id}`), 'OPEN');
    assert.equal(await text(page, '#pitch-pct'), 'COARSE');
    assert.equal(await text(page, '#ab-sol-state'), 'VALVE OPEN');
    await scenario(page, 'full');
    results.push('dashboard actuator values, compact bars, and relay states follow configured output hardware');
    results.push('dashboard throttle inhibit warning follows selected EGT source, including TIT-primary setups');
    await scenario(page, 'full');

    await scenario(page, 'startup');
    await page.waitForFunction(() => document.getElementById('tot')?.textContent?.includes('175'));
    await page.waitForTimeout(1100);
    await scenario(page, 'full');
    await page.waitForFunction(() => document.getElementById('tot')?.textContent?.includes('640'));
    await page.waitForTimeout(1100);
    await page.goto(`${base}/safety.html`);
    await page.waitForSelector('#cf-tot_limit', {state:'attached'});
    await openConfigWorkspace(page);
    const safetyReview = await page.evaluate(() => {
      const original = !!hwCfg.safety?.overspeed;
      setSafetyEnabled('overspeed', !original);
      const changed = _buildChanges();
      setSafetyEnabled('overspeed', original);
      const reverted = _buildChanges();
      _clearDirty();
      return {original, changed, reverted};
    });
    assert.deepEqual(safetyReview.changed.filter(change => change.key === '__safety_overspeed').map(change =>
      [change.label, change.was, change.now]),
      [['N1 overspeed shutdown', safetyReview.original ? 'On' : 'Off', safetyReview.original ? 'Off' : 'On']]);
    assert.equal(safetyReview.changed.some(change => change.key === '__controller_hardware'), false);
    assert.equal(safetyReview.reverted.length, 0);
    results.push('Safety save review names the exact shutdown switch and omits reverted edits');
    await page.goto(base+'/controllers.html');await page.waitForSelector('#cf-tot_limit',{state:'attached'});await openConfigWorkspace(page);
    const ruleReview = await page.evaluate(() => {
      const originalRules = JSON.parse(JSON.stringify(cfg.rules || []));
      cfg.rules = [{name:'Review test controller', enabled:true, kind:3, target:'request_shutdown',
        on_value:0, mode_mask:4}];
      _controllerRulesSnap = JSON.parse(JSON.stringify(cfg.rules));
      cfg.rules[0].enabled = false;
      cfg.rules[0].mode_mask = 6;
      _controllerRulesDirty = true;
      const edited = _buildChanges();
      cfg.rules.push({name:'Second test controller', enabled:true, kind:3, target:'test-output'});
      const added = _buildChanges();
      _controllerRulesSnap = JSON.parse(JSON.stringify(cfg.rules));
      cfg.rules.shift();
      const removed = _buildChanges();
      cfg.rules = originalRules;
      _clearDirty();
      return {edited, added, removed};
    });
    assert.deepEqual(ruleReview.edited.filter(change => change.key.startsWith('__simple_control_'))
      .map(change => [change.label, change.was, change.now]), [
        ['Controller / Review test controller / Enabled', 'On', 'Off'],
        ['Controller / Review test controller / Operating states', 'Running', 'Startup, Running']
      ]);
    assert.deepEqual(ruleReview.added.filter(change => change.key === '__simple_control_1')
      .map(change => [change.label, change.was, change.now]),
      [['New controller / Second test controller', 'Not present', 'Created']]);
    assert.deepEqual(ruleReview.removed.filter(change => change.key.startsWith('__simple_control_'))
      .map(change => [change.label, change.was, change.now]),
      [['Deleted controller / Review test controller', 'Present', 'Deleted']]);
    assert.equal(ruleReview.edited.some(change => change.label === 'Custom controllers'), false);
    results.push('custom-controller save review lists edited fields and named additions');
    assert.equal(await page.locator('#cf-sf_st').locator('xpath=ancestor::*[@data-protection][1]').getAttribute('data-protection'), 'egt',
      'STARTUP EGT limit must live beside the overtemperature safety switch');
    await page.goto(base);
    await waitShown(page, '#n1-card', true);
    const retainedTrend = await page.evaluate(() =>
      JSON.parse(localStorage.getItem(`ot_dashboard_sparklines_v2:${location.host}:sim-dev`) || '{}').series?.tot || []);
    assert.equal(retainedTrend.some(v => Number(v) === 175), true);
    assert.equal(retainedTrend.some(v => Number(v) === 640), true);
    results.push('equivalent EGT/speed cards expose trends and dashboard history survives page navigation');

    await page.locator('#unit-temp-btn').click();
    await page.locator('#unit-press-btn').click();
    assert.equal(await text(page, '#tot'), '1184');
    assert.equal(await text(page, '#oil'), '31.2');
    assert.match(await text(page, '#tot-abs-label'), /F$/);
    assert.match(await text(page, '#oil-abs-label'), /PSI$/);
    results.push('dashboard temperature and pressure unit toggles convert live values and limit labels');

    await page.request.post(`${base}/__sim/data`, { data: {
      mode: 'RUNNING',
      n2_limit: 0,
      oil_running_min: 0,
      fuel_press_min: 0,
      batt_volt_min: 0,
      oil_temp_limit: 0,
      egt_source: 2,
      has_tit: true,
      tit: 720,
      tit_limit: 0
    } });
    await page.waitForFunction(() => _lastData?.oil_running_min === 0);
    for (const id of ['oil-abs-label', 'fuel-press-abs-label', 'tit-abs-label', 'n2-abs-label'])
      assert.equal(await text(page, '#' + id), '');
    assert.equal(await page.locator('#batt-volt-min-label').isVisible(), false);
    results.push('dashboard zero-disabled thresholds clear stale gauge limits instead of retaining old values');
    await scenario(page, 'full');
    await page.locator('#unit-temp-btn').click();

    const retainedTot = await text(page, '#tot');
    await page.evaluate(() => stopGlobalTelemetry());
    await page.waitForTimeout(50);
    assert.equal(await text(page, '#tot'), retainedTot);
    await page.evaluate(() => startTelemetryBoot());
    await page.request.post(`${base}/__sim/data`, { data: { tot: 651 } });
    await page.waitForFunction(() => document.getElementById('tot')?.textContent?.includes('651'), null, { timeout: 5000 });
    results.push('brief telemetry reconnect retains values and REST fallback keeps live pages updating without navigation');
    await page.locator('#unit-temp-btn').click();

    await page.request.post(`${base}/__sim/data`, { data: { config_storage_fault: true } });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('config-storage-banner')).display !== 'none');
    await page.request.post(`${base}/__sim/data`, { data: { config_storage_fault: false } });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('config-storage-banner')).display === 'none');
    results.push('dashboard shows storage-fault lock banner from telemetry');

    await page.reload();
    await waitShown(page, '#n1-card', true);
    await scenario(page, 'minimal');
    await waitShown(page, '#n2-card', false);
    await waitShown(page, '#p1-card', false);
    await waitShown(page, '#speed-group', true);
    await waitShown(page, '#pressure-section', false);
    await waitShown(page, '#ext-sensors-section', false);
    await waitShown(page, '#ab-section', false);
    results.push('minimal hardware telemetry keeps oil visible and hides optional sections');

    await scenario(page, 'startup');
    await waitShown(page, '#seq-progress-section', true);
    assert.equal(await text(page, '#seq-block-name'), 'Wait for Flame');
    assert.equal(await text(page, '#seq-step-text'), '4 / 6');
    assert.equal(await page.locator('#throttle-startup-range-row').count(), 0);
    await waitShown(page, '#throttle-floor-row', true);
    assert.match(await text(page, '#throttle-floor-row'), /10\.0/);
    assert.equal(await page.locator('#oil-startup-setting-note').count(), 0);
    results.push('startup scenario shows live sequence progress and physical output minimum without unused presets');

    await scenario(page, 'fault');
    await waitShown(page, '#fault-card', true);
    const longFault = 'N2 over-speed: power-turbine RPM exceeded its hard shutdown limit.\nWhat to do: Do not restart until the driven load, shaft, coupling, N2 pickup, governor or propeller control, and configured N2 limit have been inspected.';
    await page.request.post(`${base}/__sim/data`, { data: { fault_description: longFault } });
    await page.waitForFunction(expected => document.getElementById('fault-desc-text')?.textContent === expected, longFault);
    assert.equal(await text(page, '#fault-desc-text'), longFault);
    assert.equal(await page.locator('#fault-desc-text').evaluate(el =>
      ['anywhere', 'break-word'].includes(getComputedStyle(el).overflowWrap)), true);
    // Free text names no known fault, so only the event log can help.
    assert.equal(await page.locator('#fault-card a[href^="/log.html"]:visible').count(), 1);
    assert.equal(await page.locator('#fault-card a:visible').count(), 1);
    assert.equal(await page.locator('#fault-limits-link').isVisible(), false);
    await page.request.post(`${base}/__sim/data`, { data: { fault_description: 'N2_OVERSPEED' } });
    await page.locator('#fault-limits-link[href="/safety.html#cf-n2_rpm_limit"]').waitFor();
    await page.locator('#fault-calibration-link[href="/hardware.html#input-n2_speed"]').waitFor();
    results.push('fault scenario exposes the current diagnosis and direct investigation routes');

    await scenario(page, 'full');
    // This segment exercises the general oil reference, not a named pressure
    // controller's separately owned threshold.
    await page.request.patch(`${base}/api/hardware`, { data: { controllers:{oil_loop:false} } });
    await page.request.post(`${base}/__sim/data`, { data: { mode:'STANDBY', config_locked:false } });
    await page.goto(`${base}/controllers.html`);
    await page.waitForSelector('#cf-tot_limit', {state:'attached'});
    await openConfigWorkspace(page);
    assert.equal(await page.locator('#cf-tot_limit').inputValue(), '1328');
    assert.equal(await page.locator('#cf-tot_safe_margin').inputValue(), '72');
    // tot_limit is zeroOff ("0 = disabled"): the raw 0 sentinel must remain
    // enterable in every display unit, so min stays 0 even in °F mode.
    assert.equal(await page.locator('#cf-tot_limit').getAttribute('min'), '0');
    assert.equal(await page.locator('text=Automation Rules').count(), 0);
    assert.equal(await page.locator('#unit-temp-btn').textContent(),
      (await page.locator('#cf-tot_limit').evaluate(el => el.closest('.cfg-field').querySelector('.cfg-label').textContent.includes('°F'))) ? '°F' : '°C');
    assert.equal(await page.locator('#unit-press-btn').textContent(),
      (await page.locator('#cf-oil_rm').evaluate(el => el.closest('.cfg-field').querySelector('.cfg-label').textContent.includes('PSI'))) ? 'PSI' : 'bar');
    results.push('config loads converted values without duplicating control-rule editing');

    await page.setViewportSize({ width: 412, height: 915 });
    await page.evaluate(() => document.querySelector('.save-bar').classList.add('is-dirty'));
    const mobileSaveBar = await page.locator('.save-bar').evaluate(el => {
      const r = el.getBoundingClientRect();
      return { left:r.left, right:r.right, bottom:document.querySelector('.ot-links').getBoundingClientRect().top-r.bottom, width:r.width,
        position:getComputedStyle(el).position, viewport:innerWidth,
        docWidth:document.documentElement.scrollWidth };
    });
    assert.ok(mobileSaveBar.left >= 7 && mobileSaveBar.right <= mobileSaveBar.viewport - 7);
    assert.equal(mobileSaveBar.position, 'fixed');
    assert.ok(mobileSaveBar.bottom >= 7 && mobileSaveBar.bottom <= 16);
    assert.ok(mobileSaveBar.docWidth <= mobileSaveBar.viewport);
    await page.evaluate(() => document.querySelector('.save-bar').classList.remove('is-dirty'));
    await page.setViewportSize({ width: 1280, height: 720 });
    results.push('mobile Config save bar stays inside the viewport without creating horizontal overflow');

    await page.request.post(`${base}/__sim/data`, { data: { mode:'RUNNING', dev_mode:true, config_locked:true } });
    await page.waitForFunction(() => runtimeMode === 'RUNNING' && runtimeDevMode === true);
    for (const id of ['#cf-th_ru','#cf-di_tr','#cf-di_db','#cf-di_ig'])
      assert.equal(await page.locator(id).isEnabled(), true, `${id} should be live-editable in RUNNING Developer Mode`);
    assert.equal(await page.locator('#cf-tot_limit').isDisabled(), true);
    await page.locator('#cf-th_ru').fill('1700');
    await clickSaveControls(page);
    if (await page.locator('#ot-dialog-confirm').isVisible().catch(() => false))
      await page.locator('#ot-dialog-confirm').click();
    await page.locator('#save-recap-confirm-btn').click();
    await page.waitForFunction(() => document.querySelector('#save-msg')?.textContent.includes('flash save deferred until STOP'));
    saved = await state(page);
    assert.equal(saved.last_config_patch.throttle.ramp_up_ms, 1700);
    await page.request.post(`${base}/__sim/data`, { data: { mode:'STANDBY', dev_mode:true, config_locked:false } });
    await page.waitForFunction(() => runtimeMode === 'STANDBY');
    results.push('RUNNING Developer Mode exposes only live-safe tuning and clearly defers its flash save until STOP');

    await page.goto(base+'/safety.html');await page.waitForSelector('#cf-tot_limit',{state:'attached'});await openConfigWorkspace(page);
    await page.locator('#unit-temp-btn').click();
    assert.equal(await page.locator('#cf-tot_limit').inputValue(), '720');
    assert.equal(await page.locator('#cf-tot_safe_margin').inputValue(), '40');
    await page.locator('#unit-temp-btn').click();
    assert.equal(await page.locator('#cf-tot_limit').inputValue(), '1328');
    assert.equal(await page.locator('#cf-tot_safe_margin').inputValue(), '72');
    results.push('switching config units converts configuration inputs without changing meaning');

    await clickConfigFilter(page, '#btn-view-expert');
    await openConfigWorkspace(page);
    await page.locator('#cf-tot_limit').fill('1220');
    await page.locator('#cf-tot_safe_margin').fill('90');
    await page.locator('#cf-oil_rm').fill('29.008');
    assert.equal(await page.locator('#cf-tot_limit').evaluate(el =>
      el.closest('.config-group').classList.contains('group-changed')), true,
      'A configuration group containing an edited field should report unsaved changes');
    await clickSaveControls(page);
    await page.locator('#ot-dialog-confirm').click();
    await page.locator('#save-recap-confirm-btn').click();
    await page.waitForFunction(() => document.querySelector('#save-msg').textContent.includes('Saved'));
    saved = await state(page);
    assert.ok(Math.abs(saved.settings.engine.tot_limit - 660) < 0.001);
    assert.ok(Math.abs(saved.settings.engine.tot_safe_margin - 50) < 0.001);
    assert.ok(Math.abs(saved.settings.oil.running_min - 2) < 0.001);
    results.push('config saves converted F and PSI edits back as canonical C and bar values');
    await waitShown(page, '#engine-limits', true);
    assert.equal(await page.locator('text=Download settings').count(), 0);
    assert.equal(await page.locator('text=Full engine file backup / restore').count(), 1);
    results.push('config page directs import and export to the unified engine file flow');

    await page.goto(`${base}/calibration.html`);
    await page.waitForFunction(() => document.querySelector('#th-wiz-steps').textContent.includes('servo signal'));
    await page.locator('#calibration-jump-wrap button').click();
    // The initial simulator frame has a pulse width but no receiver-valid flag.
    assert.equal(await text(page, '#cal-th-raw'), 'NO SIGNAL');
    await page.request.post(`${base}/__sim/data`, { data: { throttle_input_us: 1120, throttle_input_norm: 0.12, rc_throttle_valid: true } });
    await page.waitForFunction(() => calibrationConnected() && Number.isInteger(calibrationFrameBoot) &&
      live.rc_throttle_valid === true && document.querySelector('#cal-th-raw').textContent.includes('1120'));
    await page.locator('#throttle-cal-row button', { hasText: 'Capture Min' }).click();
    await page.waitForFunction(() => !_operatorCaptureBusy.throttle);
    assert.equal(await page.evaluate(() => thMin), 1120, await text(page, '#th-status'));
    await page.request.post(`${base}/__sim/data`, { data: { throttle_input_us: 1880, throttle_input_norm: 0.88, rc_throttle_valid: true } });
    await page.waitForFunction(() => document.querySelector('#cal-th-raw').textContent.includes('1880'));
    await page.locator('#throttle-cal-row button', { hasText: 'Capture Max' }).click();
    await page.waitForFunction(() => !_operatorCaptureBusy.throttle);
    assert.equal(await page.evaluate(() => thMax), 1880, await text(page, '#th-status'));
    const throttleSaveResponse = page.waitForResponse(response =>
      new URL(response.url()).searchParams.get('source') === 'calibration' && response.request().method() === 'PATCH');
    await page.locator('#btn-th-save').click();
    const throttleSaved = await throttleSaveResponse;
    assert.equal(throttleSaved.ok(), true, 'throttle calibration PATCH must succeed');
    assert.equal((await throttleSaved.json()).ok, true);
    assert.equal(throttleSaved.request().postDataJSON()._settings_patch.calibration.throttle_max_raw, 1872);
    saved = await state(page);
    assert.equal(saved.settings.calibration.throttle_min_raw, 1135); // +2% of 760 span
    assert.equal(saved.settings.calibration.throttle_max_raw, 1872); // -1% of 760 span
    results.push('servo throttle calibration averages endpoints and persists the 2%/1% safety margins');

    assert.deepEqual(await page.locator('#flame-noise-mode option').allTextContents(), [
      'Fire igniter while sampling (recommended)',
      'Keep igniter off / use external flame source'
    ]);
    await page.evaluate(() => {
      oilPts = [{ raw: 500, b: 0 }];
      oilCalActive = true;
      document.getElementById('oil-mv-bar').value = '500';
      oilUseDatasheet();
    });
    assert.equal(await page.locator('#oil-step-3').isVisible(), true);
    assert.equal(await page.evaluate(() => oilPts.length), 2);
    assert.match(await text(page, '#oil-fit-summary'), /Datasheet straight-line calibration/);
    results.push('flame calibration makes igniter-off capture explicit and oil datasheet calibration creates a saveable curve');

    assert.deepEqual(await page.locator('#p1-zero-reference option').allTextContents(), [
      'Gauge (ambient = 0 PSI)',
      'Absolute (ambient ≈ 14.696 PSI)'
    ]);
    await page.evaluate(() => {
      window.applyData({ has_p1:true, p1_raw:1241, p1:1.01325 });
      document.getElementById('p1-zero-reference').value = '1.01325';
      document.getElementById('p1-ref-bar').value = toDispPress(5);
      _p12State.p1 = { mode:'physical', zeroRaw:620, ambientBar:1.01325, refRaw:3102, refBar:5 };
      _fluidCaptureBoot.p1 = calibrationFrameBoot;
      p12Save('p1');
    });
    await page.waitForFunction(() => document.querySelector('#p1-cal-status')?.textContent.includes('Saved'));
    assert.match(await text(page, '#cal-p1-raw'), /\d+ mV/);
    saved = await state(page);
    const savedP1 = saved.hardware.channel_registry.inputs.find(c => c.purpose === 'p1_pressure');
    assert.ok(Math.abs(savedP1.calibration_points[0].value - 1.01325) < 0.00001);
    assert.equal(savedP1.calibration_points[0].raw, 620);
    assert.equal(savedP1.calibration_points[1].value, 5);
    assert.ok(savedP1.analog_zero_mv < 500);
    results.push('all pressure calibrations offer gauge/absolute references, save the selected basis, and show ADC-pin millivolts');
    const descendingReference = await page.evaluate(() => {
      const channel = registryInputForPurpose('oil_pressure');
      const select = document.getElementById('oil-zero-reference');
      const points = channel.calibration_points;
      const previous = select.value;
      try {
        channel.calibration_points = [{raw:500,value:4},{raw:2500,value:0}];
        select.value = '1.01325';
        restorePressureReference(select.id, 'oil_pressure');
        return select.value;
      } finally {
        channel.calibration_points = points;
        select.value = previous;
      }
    });
    assert.equal(descendingReference, '0');
    results.push('descending gauge-pressure calibration restores its gauge reference');

    await page.goto(`${base}/hardware.html`);
    await page.waitForFunction(() => /Loaded|Converted/i.test(document.querySelector('#save-msg')?.textContent || ''));
    assert.deepEqual(await page.locator('main > .hw-section').evaluateAll(sections => sections.slice(-3).map(section => section.id)),
      ['hardware-buses-panel', 'hardware-profile-section', 'hardware-next-section'],
      'shared buses and board/PCB profile should be swapped while the Controllers next step stays last');
    assert.equal(await page.evaluate(() => cfg.sensors.throttle_input.rc_pwm), true);
    assert.equal(await page.evaluate(() => Number(cfg.wifi_tx_power_dbm)), 8);
    results.push('hardware page restores servo-input source from saved hardware state');
    await page.evaluate(() => addRegistryChannel('input'));
    const inputCatalog = await text(page, '#registry-add-catalog');
    for (const label of ['Pressure 1', 'Pressure 2',
      'Coolant pressure', 'Coolant temperature', 'Intake / ambient temperature',
      'Low oil pressure switch', 'Zero oil pressure switch', 'Generic PWM duty input']) {
      assert.match(inputCatalog, new RegExp(label.replace(/[()]/g, '\\$&')));
    }
    await page.evaluate(() => closeRegistryAddDialog());
    await page.evaluate(() => addRegistryChannel('output'));
    const outputCatalog = await text(page, '#registry-add-catalog');
    for (const label of ['Coolant pump', 'Air starter', 'Pilot fuel',
      'Air / fuel purge valve', 'Variable nozzle actuator']) {
      assert.match(outputCatalog, new RegExp(label.replace(/[()]/g, '\\$&')));
    }
    assert.doesNotMatch(outputCatalog, /Contactor/);
    await page.evaluate(() => closeRegistryAddDialog());
    assert.equal(await page.locator('body').textContent().then(t => /Fault demand/i.test(t)), false);
    const directHx711 = await page.evaluate(() => {
      const torque = {installed:true,id:'torque_main',name:'Torque',purpose:'torque',role:'torque',driver:1,pin:34,torque_interface:1,hx711_clk:25,hx711_scale:.01,hx711_zero:0};
      const thrust = {installed:true,id:'thrust_main',name:'Thrust',purpose:'thrust',role:'thrust',driver:1,pin:35,torque_interface:1,hx711_clk:26,hx711_scale:.02,hx711_zero:0};
      return {
        torqueHx: registryLoadCellIsHx711(torque),
        thrustHx: registryLoadCellIsHx711(thrust),
        torqueUnit: registryTorqueInterfaceEditor('input', torque, 0).includes('Nm/count'),
        thrustUnit: registryTorqueInterfaceEditor('input', thrust, 1).includes('N/count')
      };
    });
    assert.deepEqual(directHx711, {torqueHx:true, thrustHx:true, torqueUnit:true, thrustUnit:true});
    const oilSwitchSafety = await page.evaluate(() => {
      const savedSensors = structuredClone(cfg.sensors);
      const savedSafety = structuredClone(cfg.safety);
      const savedRegistry = structuredClone(cfg.channel_registry);
      cfg.sensors.oil_press.enabled = false;
      cfg.safety.low_oil = true;
      cfg.channel_registry.inputs = [{
        installed: true, id: 'low_oil_switch', name: 'Low Oil Switch',
        role: 'low_oil_switch', purpose: 'low_oil_switch',
        driver: 0, pin: 12, active_high: false, pullup: true
      }];
      updateSafetyPrerequisites(true);
      const result = {
        disabled: !safetyAvailability('low_oil').ok,
        enabled: cfg.safety.low_oil === true
      };
      cfg.sensors = savedSensors;
      cfg.safety = savedSafety;
      cfg.channel_registry = savedRegistry;
      updateSafetyPrerequisites(false);
      return result;
    });
    assert.equal(oilSwitchSafety.disabled, false);
    assert.equal(oilSwitchSafety.enabled, true);
    const precisePurposeDeps = await page.evaluate(() => {
      const savedSensors = structuredClone(cfg.sensors);
      const savedSafety = structuredClone(cfg.safety);
      const savedControllers = structuredClone(cfg.controllers);
      const savedRegistry = structuredClone(cfg.channel_registry);
      cfg.sensors.tot.enabled = false;
      cfg.sensors.tit.enabled = false;
      cfg.sensors.oil_press.enabled = false;
      cfg.safety.overtemp = true;
      cfg.controllers.oil_loop = true;
      cfg.channel_registry.inputs = [
        { installed: true, id: 'coolant_temperature', name: 'Coolant Temp', role: 'temperature', purpose: 'coolant_temp', driver: 1, pin: 15, min: 0, max: 4095 },
        { installed: true, id: 'p1_main', name: 'P1 Pressure', role: 'pressure', purpose: 'p1_pressure', driver: 1, pin: 32, min: 0, max: 4095 }
      ];
      cfg.channel_registry.outputs = [{ installed: true, id: 'oil_pump_main', name: 'Oil Pump', role: 'oil_pump', purpose: 'oil_pump', driver: 5, pin: 23, min: 0, max: 1 }];
      updateSafetyPrerequisites(true);
      updateHardwarePrerequisites(true);
      const result = {
        overtempDisabled: !safetyAvailability('overtemp').ok,
        overtempCleared: cfg.safety.overtemp === false,
        oilLoopDisabled: !controllerAvailability('oil_loop').ok,
        oilLoopCleared: cfg.controllers.oil_loop === false
      };
      cfg.sensors = savedSensors;
      cfg.safety = savedSafety;
      cfg.controllers = savedControllers;
      cfg.channel_registry = savedRegistry;
      updateSafetyPrerequisites(false);
      updateHardwarePrerequisites(false);
      return result;
    });
    assert.equal(precisePurposeDeps.overtempDisabled, true);
    assert.equal(precisePurposeDeps.overtempCleared, true);
    assert.equal(precisePurposeDeps.oilLoopDisabled, true);
    assert.equal(precisePurposeDeps.oilLoopCleared, true);
    results.push('hardware picker exposes bounded turbine I/O roles, independent HX711 torque/thrust, and switch-based oil safety');
    await page.evaluate(() => {
      cfg.sensors.p1.enabled = false;
      cfg.sensors.p1.pin = cfg.sensors.oil_press.pin;
      _releaseInactivePinConflicts();
    });
    assert.equal(await page.evaluate(() => cfg.sensors.p1.pin), -1);
    results.push('inactive hardware releases a pin when an enabled device uses it');
    const sharedSpi = await page.evaluate(() => {
      Object.values(cfg.sensors || {}).forEach(sensor => { sensor.enabled = false; });
      Object.values(cfg.actuators || {}).forEach(actuator => { actuator.enabled = false; });
      cfg.mavlink.enabled = false;
      cfg.di_channels = [];
      cfg.channel_registry.inputs.forEach(channel => { channel.installed = false; });
      cfg.channel_registry.outputs.forEach(channel => { channel.installed = false; });
      const purposes = ['tot', 'tit', 'oil_temperature'];
      const channels = purposes.map(purpose => cfg.channel_registry.inputs.find(channel =>
        registryDerivedPurpose('input', channel) === purpose));
      channels.forEach((channel, index) => Object.assign(channel, {
        installed:true, driver:1, pin:-1, temp_interface:2,
        spi_clk:18, spi_cs:[5,17,16][index], spi_miso:19, spi_mosi:-1
      }));
      return {
        allConfigured: channels.every(channel => channel && channel.spi_clk === 18 && channel.spi_miso === 19),
        busConflict: _checkGpioConflicts().some(c => [18,19].includes(c.pin))
      };
    });
    assert.deepEqual(sharedSpi, { allConfigured:true, busConflict:false });
    results.push('hardware page allows configured SPI bus sharing across temperature sensors');

    const concurrentMerge = await page.evaluate(() => {
      const hardware = mergeHardwareEdits(
        {profile_desc:'old', startup_seq:['OldStart']},
        {profile_desc:'edited', startup_seq:['OldStart']},
        {profile_desc:'newer elsewhere', startup_seq:['FreshStart']});
      const settings = mergeHardwareSettingsCleanup(
        {oil_advanced:{shutdown_on_underflow:true}, rules:[{name:'removed'},{name:'kept'}]},
        {oil_advanced:{shutdown_on_underflow:false}, rules:[{name:'kept'}]},
        {oil_advanced:{shutdown_on_underflow:true}, rules:[{name:'removed'},{name:'kept',threshold:2},{name:'new'}]});
      return {hardware, settings};
    });
    assert.equal(concurrentMerge.hardware.profile_desc, 'edited');
    assert.deepEqual(concurrentMerge.hardware.startup_seq, ['FreshStart']);
    assert.equal(concurrentMerge.settings.oil_advanced.shutdown_on_underflow, false);
    assert.deepEqual(concurrentMerge.settings.rules,
      [{name:'kept',threshold:2},{name:'new'}]);
    results.push('hardware diff preserves concurrent unrelated edits before its page-owned save');

    await page.request.patch(`${base}/api/hardware`, { data: { platform: 'esp32s3' } });
    await page.evaluate(() => { _hwDirty = false; });
    await page.reload();
    await page.waitForFunction(() => /Loaded|Converted/i.test(document.querySelector('#save-msg')?.textContent || ''));
    assert.deepEqual(await page.evaluate(() => ({
      output16: buildPinOptions(-1, 'out').includes('value="16"'),
      output22: buildPinOptions(-1, 'out').includes('value="22"'),
      adc1: buildPinOptions(-1, 'adc').includes('value="1"')
    })), { output16:true, output22:false, adc1:true });
    results.push('hardware page selects ESP32-S3 output and ADC pin choices from firmware platform');
    saved = await state(page);
    const renamedHardware = structuredClone(saved.hardware);
    renamedHardware.profile_id = 'renamed-bench-engine';
    let response = await page.request.post(`${base}/api/hardware`, { data: renamedHardware });
    assert.equal(response.ok(), true);
    saved = await state(page);
    assert.equal(saved.settings.profile_id, 'renamed-bench-engine');
    results.push('hardware engine identity save synchronizes the unified settings section');

    await scenario(page, 'minimal');
    await page.request.patch(`${base}/api/hardware`, { data: {
      controllers: { dynamic_idle: false },
      sensors: { n1_rpm: { enabled: false }, n2_rpm: { enabled: false } }
    } });
    await page.goto(`${base}/system.html`);
    await page.locator('#appearance-section > summary').click();
    await page.waitForSelector('#appearance-picker .ot-tile');
    assert.equal(await page.locator('#appearance-picker .ot-tile').count(), 6);
    assert.equal(await page.locator('#ot-dashboard-simple').isChecked(), false);
    assert.match(await text(page, '.ot-dashboard-accent-option:has(#ot-dashboard-simple)'), /Show simple, clean dashboard.*Turn this off to show accents/is);
    await page.locator('#ot-dashboard-simple').check();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-dashboard-accents') === null);
    await page.waitForFunction(async () => (await (await fetch('/__sim/state')).json()).settings.dashboard_accents === false);
    assert.equal((await state(page)).settings.dashboard_accents, false);
    assert.equal(await page.evaluate(() => _cfgDirty), false);
    assert.equal(await text(page, '#save-change-count'), 'No unsaved changes');
    assert.equal(await page.locator('#btn-save').isDisabled(), true);
    await page.locator('#appearance-picker [data-theme-key="daylight"]').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'daylight');
    await page.waitForFunction(async () => (await (await fetch('/__sim/state')).json()).settings.ui_theme === 'daylight');
    assert.equal((await state(page)).settings.ui_theme, 'daylight');
    await page.locator('#appearance-picker [data-theme-key="carbon"]').click();
    await page.goto(base);
    await page.waitForFunction(() => document.documentElement.getAttribute('data-dashboard-accents') === null);
    await page.goto(`${base}/system.html`);
    await page.locator('#appearance-section > summary').click();
    await page.locator('#ot-dashboard-simple').uncheck();
    await page.waitForFunction(() => document.documentElement.dataset.dashboardAccents === 'on');
    await page.waitForFunction(async () => (await (await fetch('/__sim/state')).json()).settings.dashboard_accents === true);
    assert.equal((await state(page)).settings.dashboard_accents, true);
    assert.equal(await page.evaluate(() => _cfgDirty), false);
    assert.match(await text(page, '#manual-update-tools'), /Web UI assets.*configuration and logs are retained/is);
    results.push('System applies and persists the simple-dashboard appearance immediately without dirtying configuration');
    await page.goto(`${base}/tools.html`);
    await page.waitForFunction(() => {
      const devButton = document.querySelector('#btn-dev-mode');
      const oilButton = document.querySelector('#btn-OIL_PRIME');
      return devButton && !devButton.disabled && oilButton && !oilButton.disabled;
    });
    assert.equal(await page.locator('#appearance-picker').count(), 0);
    assert.equal(await text(page, '#btn-dev-mode'), 'Enable Dev Mode');
    assert.equal(await page.locator('#card-TOGGLE_BENCH_MODE').isVisible(), false);
    assert.equal(await page.locator('#card-TOGGLE_SAFETY_CHECKS').isVisible(), false);
    assert.equal(await page.locator('#card-TOGGLE_DYNAMIC_IDLE').count(), 0);
    assert.equal(await page.locator('#edit-OIL_PRIME').count(), 1);
    assert.equal(await page.locator('.tool-card button[title*="bench-test timing"]').count(), 0);
    assert.match(await page.locator('#card-IDLE_TEST').getAttribute('title'), /main fuel metering at 10%/i);
    assert.match(await text(page, '#card-IDLE_TEST .tool-desc'), /Main Fuel Pump/i);
    assert.match(await text(page, '#card-IDLE_TEST .tool-value'), /10% for 3 s/);
    await page.request.post(`${base}/__sim/data`, { data: { dev_mode: true } });
    await waitShown(page, '#card-TOGGLE_BENCH_MODE', true);
    await page.locator('#btn-OIL_PRIME').click();
    await page.waitForSelector('#ot-app-dialog.show');
    assert.match(await page.locator('#ot-dialog-message').textContent(), /energize.*5 s[\s\S]*safe test state[\s\S]*moving hardware is clear/i);
    await page.locator('#ot-dialog-check').check();
    await page.locator('#ot-dialog-confirm').click();
    await page.waitForFunction(async () => {
      const current = await (await fetch('/__sim/state')).json();
      return current.commands.at(-1)?.cmd === 'OIL_PRIME';
    });
    saved = await state(page);
    assert.equal(saved.commands.at(-1).cmd, 'OIL_PRIME');
    assert.equal(await page.evaluate(() => localStorage.getItem('ot_tool_confirmations_skip_all')), '1');
    await page.locator('#card-OIL_PRIME .test-stop').click();
    await page.waitForFunction(()=>activeId===null);
    await page.reload();
    await page.locator('#btn-OIL_PRIME').click();
    await page.waitForFunction(()=>activeId==='OIL_PRIME');
    assert.equal(await page.locator('#ot-app-dialog.show').count(),0);
    await page.locator('#card-OIL_PRIME .test-stop').click();
    await page.waitForFunction(()=>activeId===null);
    results.push('Tools remembers actuator confirmation across reloads and stops timed tests');

    await page.request.patch(`${base}/api/hardware`, { data: {
      controllers: { dynamic_idle: true },
      sensors: { n1_rpm: { enabled: true }, n2_rpm: { enabled: true } }
    } });

    await page.request.patch(`${base}/api/hardware`, { data: {
      sensors: { p1: { enabled: false } },
      actuators: { bleed_valve: { enabled: false } },
      has_afterburner: true,
      ab_trigger: { source: 3, input_pin: 32, input_rc_pwm: true, input_threshold: 2500, requires_arm: true, arm_pin: 33 }
    } });
    await page.goto(`${base}/sequence.html`);
    // Inline script text contains the block labels before Hardware loads.
    // Wait for the real fitted-device state, not a string in the script.
    await page.waitForFunction(() => typeof hwCfg !== 'undefined' &&
      hwCfg.channel_registry?.outputs?.some(channel => channel.installed !== false) &&
      document.querySelector('#tab-startup .add-btn'));
    await page.evaluate(() => { window.__blockPickerSnapshot = JSON.parse(JSON.stringify(hwCfg)); });
    await page.locator('#tab-startup .add-btn', {hasText:'Add block'}).click();
    assert.equal(await page.locator('#block-picker-dlg').isVisible(), true);
    assert.ok(await page.locator('#block-picker-list .block-picker-option').count() > 3);
    const starterDefinition = await page.evaluate(() => ({
      label: BLOCKS.StarterSpin.label,
      keys: BLOCKS.StarterSpin.params.map(param => param.key)
    }));
    assert.equal(starterDefinition.label, 'Spin Up Starter');
    for (const key of ['starter_demand','ramp_pct_per_s','pulsed_assist_enabled',
      'pulsed_assist_pwm_pct','pulsed_assist_until_rpm','pulsed_assist_on_ms','pulsed_assist_off_ms'])
      assert.ok(starterDefinition.keys.includes(key));
    const starterCommandTransition = await page.evaluate(() => {
      const snapshot = JSON.parse(JSON.stringify(hwCfg));
      const starter = getEnabledActuators().find(action => action.key === 'starter' && action.mode === 'pct');
      const igniter = getEnabledActuators().find(action => action.key === 'igniter');
      if (!starter || !igniter) return {available:false};
      hwCfg.startup_seq.push('SetOutput');
      ensureActionSlots('startup');
      const index = hwCfg.startup_seq.length - 1;
      hwCfg.startup_enter_actions[index] = [{act:starter.actuator, target:starter.target, value:.25}];
      const html = buildSetOutputHtml('startup', index);
      updateSetOutput('startup', index, null, null, '1.5');
      const storedMs = hwCfg.startup_enter_actions[index][0].transition_ms;
      updateSetOutput('startup', index, null, null, '0');
      const zeroMs = hwCfg.startup_enter_actions[index][0].transition_ms;
      updateSetOutput('startup', index, igniter.target, null);
      const removedForNonStarter = !Object.prototype.hasOwnProperty.call(
        hwCfg.startup_enter_actions[index][0], 'transition_ms');
      hwCfg = snapshot;
      render('startup', lastIdleRaw);
      populateAddSelects();
      return {available:true, hasControl:html.includes('Speed change time'), storedMs, zeroMs, removedForNonStarter};
    });
    assert.deepEqual(starterCommandTransition, {
      available:true, hasControl:true, storedMs:1500, zeroMs:0, removedForNonStarter:true
    });
    assert.ok((await page.content()).includes('OTWaitForPageTelemetryIdle(2500)'));
    results.push('each proportional Set Starter command stores its own speed-change time and zero keeps instant behavior');
    const starterRampPreview = await page.evaluate(() => {
      const snapshot = JSON.parse(JSON.stringify(hwCfg));
      const tab = 'startup';
      const starter = getEnabledActuators().find(action => action.key === 'starter' && action.mode === 'pct');
      const enterKey = actionKey(tab, 'enter');
      const delayKey = delaySeqKey(tab);
      const setRamp = value => [{act:starter.actuator, target:starter.target, value, transition_ms:5000}];
      const preview = index => {
        const card = document.querySelector(`#list-startup .block-card[data-idx="${index}"]`);
        const previous = card.querySelector('[data-starter-ramp-previous]');
        const explanation = card.querySelector('[data-starter-ramp-explanation]');
        return {
          text:card.querySelector('[data-starter-ramp-preview]').textContent,
          overlap:!card.querySelector('[data-starter-ramp-warning]').hidden,
          warning:card.querySelector('[data-starter-ramp-warning]').textContent,
          previous:previous.textContent,
          previousColor:previous.style.color,
          explanation:explanation.hidden ? '' : explanation.textContent
        };
      };
      try {
        hwCfg.startup_seq = ['SetOutput', 'TimedDelay', 'SetOutput'];
        hwCfg[enterKey] = [setRamp(.5), [], setRamp(1)];
        hwCfg[actionKey(tab, 'exit')] = [];
        hwCfg[delayKey] = [0, 1000, 0];
        render(tab, lastIdleRaw);
        const first = preview(0);
        const partial = preview(2);
        const firstCard = document.querySelector('#list-startup .block-card');
        const infoPanel = firstCard.querySelector('.block-info-panel');
        const params = firstCard.querySelector('.block-params');
        const compact = !params.textContent.includes('immediate change') &&
          params.querySelectorAll('.param-grid .param-field[title]').length === 3;
        firstCard.querySelector('.bip-btn').click();
        const help = !infoPanel.hidden && infoPanel.textContent.includes('immediate change');
        firstCard.querySelector('.bip-btn').click();
        const delayField = document.querySelector('#list-startup .block-card[data-idx="1"] input[type="number"]');
        delayField.value = '5';
        delayField.dispatchEvent(new Event('input', {bubbles:true}));
        const complete = preview(2);
        hwCfg.startup_seq[1] = 'WaitForInput';
        render(tab, lastIdleRaw);
        const conditional = preview(2);
        hwCfg.startup_seq.splice(1, 1);
        hwCfg[enterKey].splice(1, 1);
        render(tab, lastIdleRaw);
        const direct = preview(1);
        hwCfg[enterKey][0][0].transition_ms = 0;
        updateSetOutput(tab, 1, null, '0');
        const falling = preview(1);
        return {first, partial, complete, conditional, direct, falling, compact, help};
      } finally {
        hwCfg = snapshot;
        render(tab, lastIdleRaw);
      }
    });
    const {first, partial, complete, conditional, direct, falling, compact, help} = starterRampPreview;
    assert.match(first.text, /Start ≈0% · Rate \+10 pp\/s/);
    assert.equal(partial.text, 'Start ≈10% · Rate +18 pp/s');
    assert.equal(partial.previous, 'Previous target 50% over 5 s · ≈4 s left');
    assert.equal(partial.previousColor, 'var(--yellow)');
    assert.match(partial.explanation, /continues from the demand the previous ramp reached/);
    assert.match(partial.warning, /≈4 s left/);
    assert.match(complete.text, /Start ≈50% · Rate \+10 pp\/s/);
    assert.equal(complete.previousColor, '');
    assert.equal(complete.explanation, '');
    assert.match(conditional.text, /Start depends on the preceding wait/);
    assert.match(direct.warning, /≈5 s left/);
    assert.match(falling.text, /Start ≈50% · Rate -10 pp\/s/);
    assert.deepEqual([first, partial, complete, conditional, direct, falling].map(result => result.overlap), [false, true, false, false, true, false]);
    assert.ok(compact && help);
    results.push('starter ramp preview updates during editing and flags only overlap on a fixed timeline');
    for (const viewport of [{width:1000,height:800}, {width:390,height:844}]) {
      await page.setViewportSize(viewport);
      assert.equal(await page.locator('#block-picker-list').evaluate(list =>
        list.scrollWidth <= list.clientWidth + 1 && Array.from(list.children).every(choice =>
          choice.scrollWidth <= choice.clientWidth + 1 && choice.clientWidth >= list.clientWidth - 10)), true);
    }
    await page.setViewportSize({width:1280,height:720});
    await page.locator('#block-picker-list .block-picker-option', {hasText:'Timed Delay'}).click();
    assert.equal(await page.evaluate(() => hwCfg.startup_seq.at(-1)), 'TimedDelay');
    assert.equal(await page.evaluate(() => typeof window.OTSaveHardwarePatch), 'function');
    await page.evaluate(() => {
      hwCfg = window.__blockPickerSnapshot;
      delete window.__blockPickerSnapshot;
      render('startup', lastIdleRaw);
      populateAddSelects();
    });
    const unifiedOutputBlock = await page.evaluate(() => {
      const snapshot = JSON.parse(JSON.stringify(hwCfg));
      hwCfg.channel_registry.outputs.push({
        id:'pilot_fuel', name:'Pilot Fuel', purpose:'pilot_fuel', role:'valve',
        driver:4, pin:18, min:0, max:1, safe_demand:0, installed:true
      });
      populateAddSelects();
      const select = document.querySelector('#add-startup-sel');
      const option = Array.from(select.options).find(row => row.value.startsWith('SetOutput::'));
      if (!option) return {available:false};
      const pilotAction = getEnabledActuators().find(action => action.target === 'pilot_fuel');
      const pilotOption = Array.from(select.options).some(row => row.value === 'SetOutput::pilot_fuel');
      select.value = option.value;
      const expectedTarget = option.value.split('::')[1];
      addBlock('startup');
      const index = hwCfg.startup_seq.length - 1;
      const action = hwCfg.startup_enter_actions[index]?.[0];
      const label = document.querySelector(`#list-startup .block-card[data-idx="${index}"] .block-name`)?.textContent || '';
      const result = {
        available:true,
        block:hwCfg.startup_seq[index],
        target:action?.target || '',
        expectedTarget,
        professionalLabel:/^Set\s+\S/.test(label),
        pilotAvailable:!!pilotAction && pilotOption
      };
      hwCfg = snapshot;
      render('startup', lastIdleRaw);
      populateAddSelects();
      return result;
    });
    assert.deepEqual(unifiedOutputBlock, {
      available:true, block:'SetOutput', target:unifiedOutputBlock.expectedTarget,
      expectedTarget:unifiedOutputBlock.expectedTarget, professionalLabel:true, pilotAvailable:true
    });
    const cooldownChoices = await page.evaluate(() => {
      const saved = {...cfg.sequence.shutdown};
      try {
        delete cfg.sequence.shutdown.cooldown_use_oil;
        cfg.sequence.shutdown.cooldown_use_starter = true;
        buildParamVals();
        const card = document.createElement('div');
        card.innerHTML = buildParamsHtml('CooldownSpin', 0, 'shutdown');
        const oil = card.querySelector('[data-pkey="cooldown_use_oil_pump"] input');
        if (!oil) return null;
        onParamChangeBool('CooldownSpin','cooldown_use_oil_pump','cooldown_use_oil',false);
        onParamChangeBool('CooldownSpin','cooldown_use_starter','cooldown_use_starter',false);
        onParamChangeBool('CooldownSpin','cooldown_use_starter','cooldown_use_starter',true);
        onParamChangeBool('CooldownSpin','cooldown_keep_oil_on_exit','cooldown_keep_oil_on_exit',true);
        return {
          oilDefaultOn:oil.checked,
          oilEditable:!oil.disabled,
          oilChoicePreserved:cfg.sequence.shutdown.cooldown_use_oil === false,
          handoffStored:cfg.sequence.shutdown.cooldown_keep_oil_on_exit === true
        };
      } finally {
        cfg.sequence.shutdown = saved;
        buildParamVals();
        render('shutdown', lastIdleRaw);
      }
    });
    assert.deepEqual(cooldownChoices,{
      oilDefaultOn:true, oilEditable:true, oilChoicePreserved:true, handoffStored:true
    });
    results.push('Cooldown defaults oil on and preserves independent pump and handoff choices');
    const finalStopChoices = await page.evaluate(() => {
      const savedSource = cfg.sequence.shutdown.final_stop_speed_source;
      try {
        cfg.sequence.shutdown.final_stop_speed_source = 0;
        buildParamVals();
        clearSequenceDirty();
        const card = document.createElement('div');
        card.innerHTML = buildParamsHtml('FinalStop', 0, 'shutdown');
        const select = card.querySelector('[data-pkey="final_stop_speed_source"] select');
        select.value = '2';
        select.dispatchEvent(new Event('change'));
        return {
          options: [...select.options].map(option => option.textContent),
          dirty: _seqDirty,
          summary: BLOCKS.FinalStop.condition(flattenHw())
        };
      } finally {
        if (savedSource === undefined) delete cfg.sequence.shutdown.final_stop_speed_source;
        else cfg.sequence.shutdown.final_stop_speed_source = savedSource;
        buildParamVals();
        clearSequenceDirty();
      }
    });
    assert.deepEqual(finalStopChoices.options, ['Core shaft (N1)', 'Power shaft (N2)', 'Both fitted shafts', 'Timer only']);
    assert.equal(finalStopChoices.dirty, true);
    assert.match(finalStopChoices.summary, /N1.*and.*N2/);
    results.push('Final Stop exposes shaft and timer choices and enables Save for a setting-only edit');
    results.push('sequence block picker adds one clicked choice directly and uses the shared save helper');
    results.push('sequence offers one editable Set Output action per fitted device and stores its exact physical target');
    const stableDeviceBinding = await page.evaluate(() => {
      const snapshot = JSON.parse(JSON.stringify(hwCfg));
      const physicalActionsHaveIds = getEnabledActuators().every(action => !!action.target);
      const fuelOpenSuggested = suggestedBlockOutputs('FuelOpen');
      const fuelOpenAll = compatibleBlockOutputs('FuelOpen');
      const fuelOpenHtml = buildDeviceTargetHtml('FuelOpen', 0, 'startup');
      const groupedOverrides = fuelOpenSuggested.length >= 1 &&
        fuelOpenAll.length > fuelOpenSuggested.length &&
        fuelOpenHtml.includes('Suggested') && fuelOpenHtml.includes('Other fitted outputs');
      const tab = 'startup';
      const sequence = hwCfg[seqKey(tab)] || [];
      const index = sequence.findIndex((name, row) => name === 'SetOutput' && sideActionMeta(setOutputAction(tab, row)));
      if (index < 0) return {physicalActionsHaveIds, exercised:false};
      const originalMeta = sideActionMeta(setOutputAction(tab, index));
      const original = hwCfg.channel_registry.outputs.find(output => output.id === originalMeta.target);
      const duplicate = JSON.parse(JSON.stringify(original));
      duplicate.id = 'smoke_exact_output';
      duplicate.name = 'Smoke exact output';
      duplicate.mirror_of = '';
      duplicate.installed = true;
      hwCfg.channel_registry.outputs.push(duplicate);
      const choices = getEnabledActuators().length;
      ensureActionSlots(tab);
      const sideKey = actionKey(tab, 'enter');
      hwCfg[sideKey][index] = [{act:originalMeta.actuator, target:original.id, value:.5}];
      updateSetOutput(tab, index, duplicate.id, null);
      const exactSideAction = hwCfg[sideKey][index][0].target === duplicate.id &&
        hwCfg[sideKey][index][0].act >= 64;
      const destination = index === 0 ? 1 : 0;
      moveBlockTo(tab, index, destination);
      const followedReorder = hwCfg[sideKey][destination]?.[0]?.target === duplicate.id;
      hwCfg.channel_registry.outputs = hwCfg.channel_registry.outputs.filter(output => output.id !== duplicate.id);
      render(tab, lastIdleRaw);
      const missingVisible = Array.from(document.querySelectorAll('#list-startup select option'))
        .some(option => option.selected && option.textContent.includes('Missing output: smoke_exact_output'));
      const saveBlocked = validateSequenceHardwareForSave().some(error => error.includes('smoke_exact_output'));
      hwCfg = snapshot;
      migrateLegacyDeviceTargets();
      render(tab, lastIdleRaw);
      return {physicalActionsHaveIds, exercised:true, choices, exactSideAction, followedReorder, missingVisible, saveBlocked, groupedOverrides};
    });
    assert.equal(stableDeviceBinding.physicalActionsHaveIds, true);
    assert.equal(stableDeviceBinding.exercised, true);
    assert.ok(stableDeviceBinding.choices >= 2);
    assert.equal(stableDeviceBinding.exactSideAction, true);
    assert.equal(stableDeviceBinding.followedReorder, true);
    assert.equal(stableDeviceBinding.missingVisible, true);
    assert.equal(stableDeviceBinding.saveBlocked, true);
    assert.equal(stableDeviceBinding.groupedOverrides, true,
      'sequence output selectors should group purpose matches before explicit alternate outputs');
    const startupCards = page.locator('#list-startup .block-card');
    assert.equal(await page.locator('#list-startup .bip-btn').count(), await startupCards.count(),
      'every sequence block should expose the same help control');
    assert.equal(await page.locator('#block-info-panel').count(), 0,
      'sequence help must not use a detached panel at the bottom of the page');
    const firstInfoButton = page.locator('#list-startup .bip-btn').first();
    if(!await firstInfoButton.isVisible())await startupCards.first().locator('.block-name').click();
    await firstInfoButton.click();
    const firstInfoPanel = page.locator('#list-startup .block-card').first().locator('.block-info-panel');
    assert.equal(await firstInfoPanel.isVisible(), true);
    assert.equal(await firstInfoButton.getAttribute('aria-expanded'), 'true');
    assert.ok((await firstInfoPanel.locator('.bip-desc').textContent()).trim().length > 10);
    await firstInfoPanel.locator('.bip-close').click();
    assert.equal(await firstInfoPanel.isVisible(), false);
    const reorderHandles = page.locator('#list-startup .drag-handle');
    assert.equal(await reorderHandles.count(), await page.locator('#list-startup .block-card').count());
    assert.match(await reorderHandles.first().getAttribute('aria-label'), /arrow keys/i);
    const initialBlockOrder = await page.locator('#list-startup .block-card').evaluateAll(cards => cards.map(card => card.dataset.block));
    const draggedHandle = page.locator(`#list-startup .block-card[data-block="${initialBlockOrder[0]}"] .drag-handle`).first();
    await draggedHandle.scrollIntoViewIfNeeded();
    const firstHandleBox = await draggedHandle.boundingBox();
    const secondCardBox = await page.locator('#list-startup .block-card').nth(1).boundingBox();
    assert.ok(firstHandleBox && secondCardBox);
    const pointerId = 7;
    await draggedHandle.dispatchEvent('pointerdown', {
      pointerId, pointerType: 'touch', button: 0,
      clientX: firstHandleBox.x + firstHandleBox.width / 2,
      clientY: firstHandleBox.y + firstHandleBox.height / 2
    });
    await draggedHandle.dispatchEvent('pointermove', {
      pointerId, pointerType: 'touch', button: 0,
      clientX: secondCardBox.x + secondCardBox.width / 2,
      clientY: secondCardBox.y + secondCardBox.height * .8
    });
    await draggedHandle.dispatchEvent('pointerup', {
      pointerId, pointerType: 'touch', button: 0,
      clientX: secondCardBox.x + secondCardBox.width / 2,
      clientY: secondCardBox.y + secondCardBox.height * .8
    });
    await page.waitForFunction(first => document.querySelectorAll('#list-startup .block-card')[1]?.dataset.block === first, initialBlockOrder[0]);
    await page.evaluate(() => moveBlockTo('startup', 1, 0));
    assert.deepEqual(await page.locator('#list-startup .block-card').evaluateAll(cards => cards.map(card => card.dataset.block)), initialBlockOrder);
    const finalStateColumns = await page.locator('#final-state-startup .fs-row').evaluateAll(rows => rows.map(row => {
      const label = row.querySelector('.fs-label').getBoundingClientRect();
      const value = row.querySelector('.fs-val').getBoundingClientRect();
      return { labelX: Math.round(label.x), valueX: Math.round(value.x), width: Math.round(row.getBoundingClientRect().width) };
    }));
    assert.equal(new Set(finalStateColumns.map(row => row.labelX)).size, 1);
    assert.equal(new Set(finalStateColumns.map(row => row.valueX)).size, 1);
    assert.equal(new Set(finalStateColumns.map(row => row.width)).size, 1);
    const delayInputs = page.locator('#list-startup .block-card[data-block="TimedDelay"] input[type="number"]');
    assert.equal(await delayInputs.count(), 3);
    assert.deepEqual(await delayInputs.evaluateAll(els => els.map(el => el.value)), ['15', '10', '5']);
    assert.deepEqual(await page.locator('#list-startup .block-card[data-block="TimedDelay"] .block-cond').allTextContents(), ['Wait 15 s', 'Wait 10 s', 'Wait 5 s']);
    await page.locator('#list-startup .block-card[data-block="TimedDelay"] .block-header').nth(2).click();
    await delayInputs.nth(2).click();
    await delayInputs.nth(2).press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await delayInputs.nth(2).type('6', {delay:20});
    assert.equal(await delayInputs.nth(2).inputValue(), '6');
    assert.equal(await page.evaluate(() => hwCfg.startup_delay_ms.filter(Boolean).at(-1)), 6000);
    assert.equal(await delayInputs.nth(2).evaluate(el => document.activeElement === el), true);
    const beforeMixedSave = await state(page);
    await page.evaluate(() => {
      cfg.sequence ??= {};
      cfg.sequence.shutdown ??= {};
      cfg.sequence.shutdown.final_stop_timeout_ms = 13000;
      onParamChangeSelect('FinalStop', 'final_stop_speed_source', 'final_stop_speed_source', '2');
    });
    let attemptedMixedSave;
    await page.route(url => url.pathname === '/api/hardware' && url.searchParams.get('source') === 'sequence', async route => {
      attemptedMixedSave = route.request().postDataJSON();
      await route.fulfill({status:400, json:{ok:false,error:'Proposed settings rejected'}});
    }, {times:1});
    await clickSaveControls(page,'#save-btn');
    await page.waitForFunction(() => document.querySelector('#save-status').textContent.includes('Proposed settings rejected'));
    assert.equal(attemptedMixedSave.startup_delay_ms.filter(Boolean).at(-1), 6000);
    assert.deepEqual(attemptedMixedSave._settings_patch, {sequence:{shutdown:{final_stop_timeout_ms:13000,final_stop_speed_source:2}}});
    const rejectedMixedSave = await state(page);
    assert.deepEqual(rejectedMixedSave.hardware, beforeMixedSave.hardware);
    assert.deepEqual(rejectedMixedSave.settings, beforeMixedSave.settings);
    assert.equal(await page.evaluate(() => _seqDirty), true);
    await clickSaveControls(page,'#save-btn');
    await page.waitForFunction(() => document.querySelector('#reboot-overlay')?.classList.contains('show'));
    const acceptedMixedSave = await state(page);
    assert.equal(acceptedMixedSave.hardware.startup_delay_ms.filter(Boolean).at(-1), 6000);
    assert.equal(acceptedMixedSave.settings.sequence.shutdown.final_stop_timeout_ms, 13000);
    assert.equal(acceptedMixedSave.settings.sequence.shutdown.final_stop_speed_source, 2);
    assert.deepEqual(acceptedMixedSave.last_config_patch, beforeMixedSave.last_config_patch);
    assert.equal(acceptedMixedSave.hardware._settings_patch, undefined);
    results.push('Sequence saves hardware and settings in one request and leaves edits available after rejection');
    assert.match(await page.locator('body').textContent(), /Igniter On/);
    assert.match(await page.locator('body').textContent(), /Fuel Pump/);
    assert.ok((await page.locator('.block-header').first().getAttribute('title')).length > 10);
    await page.locator('.seq-tab', { hasText: 'Afterburner' }).click();
    assert.match(await text(page, '#ab-lightup-criteria'), /Analog \/ RC input/);
    assert.match(await text(page, '#ab-lightup-criteria'), /Arm switch must be active/);
    assert.match(await text(page, '#ab-shutoff-criteria'), /Analog \/ RC input drops below/);
    assert.equal(await page.locator('#ab-edit-input-wrap').isVisible(), true);
    assert.equal(await page.locator('#ab-edit-input-pct').inputValue(), '61');
    await page.locator('#ab-edit-input-pct').fill('72');
    await page.locator('#ab-edit-input-pct').dispatchEvent('input');
    await page.locator('#ab-edit-min-n1').fill('50000');
    await page.locator('#ab-edit-min-n1').dispatchEvent('input');
    assert.equal(await page.evaluate(() => hwCfg.ab_trigger.input_threshold), Math.round(72 * 4095 / 100));
    assert.equal(await page.evaluate(() => cfg.afterburner.min_n1), 50000);
    results.push('sequence editor preserves exact device IDs through reorder/removal, keeps independent delays, and edits AB gates in friendly units');
    // This test intentionally leaves the AB edits unsaved; clear its synthetic
    // dirty state before moving on after separately asserting dirty navigation.
    assert.equal(await page.evaluate(() => _seqDirty), true);
    await page.evaluate(() => clearSequenceDirty('Test navigation cleanup'));
    await page.goto(`${base}/hardware.html`);
    await page.waitForFunction(() => /Loaded|Converted/i.test(document.querySelector('#save-msg')?.textContent || ''));
    assert.equal(await page.evaluate(() => cfg.ab_trigger.input_rc_pwm), true);
    results.push('hardware editor preserves dedicated AB servo-PWM command input type');
    await page.evaluate(() => {
      cfg.actuators.oil_pump.enabled = false;
      cfg.actuators.oil_pump.has_current = true;
      cfg.controllers.oil_loop = true;
      cfg.actuators.throttle.enabled = false;
      cfg.channel_registry.outputs.forEach(channel => {
        if (channel.purpose === 'oil_pump' || channel.purpose === 'main_fuel') channel.installed = false;
      });
      updateHardwarePrerequisites(true);
    });
    assert.deepEqual(await page.evaluate(() => ({
      currentDisabled: !registryHasPurpose('output', 'oil_pump'),
      oilDisabled: !controllerAvailability('oil_loop').ok,
      oilChecked: !!cfg.controllers.oil_loop,
      fuelResponseAutomatic: registryHasPurpose('output', 'main_fuel')
    })), { currentDisabled:true, oilDisabled:true, oilChecked:false, fuelResponseAutomatic:false });
    results.push('hardware editor ghosts current sensing/controllers and derives fuel protection from Main Fuel');
    await page.evaluate(() => {
      cfg.has_two_shaft = false;
      cfg.sensors.n2_rpm.enabled = true;
      cfg.channel_registry.inputs.find(channel => channel.purpose === 'n2_speed').installed = true;
      cfg.channel_registry.outputs.find(channel => channel.purpose === 'main_fuel').installed = true;
      cfg.controllers.governor = true;
      updateFeaturesUI();
      updateHardwarePrerequisites(true);
    });
    assert.equal(await page.evaluate(() => registryHasPurpose('input', 'n2_speed')), true);
    assert.equal(await page.evaluate(() => controllerAvailability('governor').ok && cfg.controllers.governor), true);
    results.push('fitted N2 and registry fuel output enable the governor without a legacy two-shaft master');
    await page.evaluate(() => { _hwDirty = false; });
    await page.goto(`${base}/controllers.html`);
    await openConfigWorkspace(page);
    assert.equal(await page.locator('#cf-ab_pcm').inputValue(), '1');
    assert.equal(await page.locator('#cf-ab_fm option[value="0"]').isDisabled(), false);
    assert.equal(await page.locator('#cf-ab_pcm option[value="2"]').isDisabled(), false);
    const hardwareBeforeAbRemoval = await (await page.request.get(`${base}/api/hardware`)).json();
    await page.request.patch(`${base}/api/hardware`, { data: {
      sensors: { tot: { enabled: false } },
      actuators: { igniter2: { enabled: false }, ab_pump: { enabled: false } },
      ab_flame: { enabled: false },
      ab_trigger: { input_pin: -1 },
      channel_registry: {
        ...hardwareBeforeAbRemoval.channel_registry,
        inputs: hardwareBeforeAbRemoval.channel_registry.inputs.map(channel =>
          ['ab_flame', 'p1_pressure'].includes(channel.purpose) ? { ...channel, installed: false } : channel),
        outputs: hardwareBeforeAbRemoval.channel_registry.outputs.map(channel =>
          ['ab_igniter', 'ab_pump'].includes(channel.purpose) || channel.id === 'bleed_valve'
            ? { ...channel, installed: false } : channel)
      }
    } });
    await page.reload();
    assert.equal(await page.locator('#cf-ab_fm').count(), 0);
    assert.equal(await page.locator('#cf-ab_pcm').count(), 0);
    assert.equal(await page.locator('#cf-ab_ui').count(), 0);
    results.push('Controllers removes afterburner-only settings when their output controller hardware is unavailable');
    await page.goto(`${base}/sequence.html`);
    await page.waitForFunction(() => typeof _seqLoading !== 'undefined' && !_seqLoading);
    assert.equal(await page.locator('.seq-tab', { hasText: 'Control Rules' }).count(), 0);
    assert.equal((await page.evaluate(() => getEnabledSensors().map(row => row.key))).includes('p1'), false);
    assert.equal((await page.evaluate(() => getEnabledActuators().map(row => row.key))).includes('bleed_valve'), false);
    await page.request.patch(`${base}/api/hardware`, { data: {
      has_afterburner: false,
      has_two_shaft: false,
      sensors: { n2_rpm: { enabled: true } },
      actuators: { ab_sol: { enabled: true }, ab_pump: { enabled: true } },
      ab_trigger: { input_pin: 32 },
      channel_registry: hardwareBeforeAbRemoval.channel_registry
    } });
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#save-status')?.textContent === 'No unsaved changes');
    const afterburnerOutputChoices = await page.evaluate(() => {
      const choices = Array.from(document.querySelectorAll('#add-afterburner-sel option'))
        .filter(option => option.value.startsWith('SetOutput::'))
        .map(option => option.value.split('::')[1]);
      const actions = getEnabledActuators();
      return {
        choices,
        pump:actions.find(action => action.key === 'ab_pump')?.target || '',
        valve:actions.find(action => action.key === 'ab_sol')?.target || ''
      };
    });
    assert.ok(afterburnerOutputChoices.choices.includes(afterburnerOutputChoices.pump));
    assert.ok(afterburnerOutputChoices.choices.includes(afterburnerOutputChoices.valve));
    assert.equal((await page.evaluate(() => getEnabledSensors().map(row => row.key))).includes('n2_rpm'), true);
    assert.equal((await page.evaluate(() => getEnabledSensors().map(row => row.key))).includes('ab_input'), true);
    assert.equal((await page.evaluate(() => getEnabledActuators().map(row => row.key))).includes('ab_sol'), true);
    results.push('sequence derives N2 and afterburner choices from fitted devices, ignoring legacy master flags');

    const automationState = await state(page);
    await page.request.patch(`${base}/api/hardware`, { data: { channel_registry: {
      ...automationState.hardware.channel_registry,
      inputs: automationState.hardware.channel_registry.inputs.map(channel => channel.id === 'torque_main'
        ? { id: 'lamp_dimmer_knob', name: 'Lamp Dimmer', purpose: 'generic', role: 'generic', driver: 1, pin: 37, min: 400, max: 3600, installed: true }
        : channel),
      outputs: automationState.hardware.channel_registry.outputs.concat([
        { id: 'pilot_fuel', name: 'Pilot Fuel', purpose: 'pilot_fuel', role: 'valve', driver: 4, pin: 18, min: 0, max: 1, installed: true },
        { id: 'warning_lamp_pwm', name: 'Warning Lamp', purpose: 'generic', role: 'generic', driver: 5, pin: 38, min: 0, max: 1, installed: true }
      ])
    } } });
    await page.goto(`${base}/controllers.html`);
    await page.waitForSelector('#controller-overview:not([style*="display:none"])');
    const igniterOwnerCard = page.locator('#controller-overview details[data-built-in="relight"]');
    await igniterOwnerCard.locator(':scope > summary').click();
    assert.equal(await page.locator('#controller-overview details[data-built-in="starter-support"]').count(), 0);
    assert.equal(await igniterOwnerCard.locator('#relight-section').count(), 1);
    assert.equal(await igniterOwnerCard.locator('#manual-relight-section').count(), 1);
    const creator = page.locator('#controller-overview .controller-create-card');
    await creator.locator(':scope > summary').click();
    await creator.locator('#new-controller-output').selectOption('warning_lamp_pwm');
    await creator.getByRole('button', {name:'Create controller', exact:true}).click();
    const simpleCard = page.locator('#controller-overview [data-controller-output="warning_lamp_pwm"]');
    if (!(await simpleCard.evaluate((el) => el.open))) {
      await simpleCard.locator(':scope > summary').click();
    }
    await simpleCard.getByLabel('Control method').selectOption('1');
    await simpleCard.getByLabel('Controlled by').selectOption('lamp_dimmer_knob');
    await page.evaluate(() => {
      const index = cfg.rules.length - 1;
      updateSimpleControl(index, 'input_min', 0.1);
      updateSimpleControl(index, 'input_max', 0.9);
      updateSimpleControl(index, 'output_min', 0.15);
      updateSimpleControl(index, 'output_max', 0.65);
      toggleSimpleControlMode(index, 1, true);
    });
    const simpleRule = await page.evaluate(() => cfg.rules.at(-1));
    response = await page.request.patch(`${base}/api/config`, {data:{rules:[simpleRule]}});
    assert.equal(response.ok(), true);
    saved = await state(page);
    assert.equal(saved.settings.rules.length, 1);
    assert.equal(saved.settings.rules[0].kind, 1);
    assert.equal(saved.settings.rules[0].mode_mask, 5);
    assert.equal(saved.settings.rules[0].input_min, 0.1);
    assert.equal(saved.settings.rules[0].input_max, 0.9);
    assert.equal(saved.settings.rules[0].output_min, 0.15);
    assert.equal(saved.settings.rules[0].output_max, 0.65);
    await simpleCard.getByRole('button', {name:'Delete controller'}).click();
    assert.equal(await page.locator('#controller-overview [data-controller-output="warning_lamp_pwm"]').count(), 0);
    assert.ok(await page.locator('#new-controller-output option[value="warning_lamp_pwm"]').count());
    assert.ok(await page.locator('#new-controller-output option[value="pilot_fuel"]').count());
    if (!(await creator.evaluate(el => el.open))) await creator.locator(':scope > summary').click();
    await creator.locator('#new-controller-output').selectOption('pilot_fuel');
    await creator.getByRole('button', {name:'Create controller', exact:true}).click();
    const pilotCard = page.locator('#controller-overview [data-controller-output="pilot_fuel"]');
    assert.equal(await pilotCard.count(), 1);
    if (!(await pilotCard.evaluate(el => el.open))) await pilotCard.locator(':scope > summary').click();
    await pilotCard.getByRole('button', {name:'Delete controller'}).click();

    if (!(await creator.evaluate(el => el.open))) await creator.locator(':scope > summary').click();
    await creator.locator('#new-controller-output').selectOption('request_shutdown');
    await creator.getByRole('button', {name:'Create controller', exact:true}).click();
    const shutdownCard = page.locator('#controller-overview [data-controller-output="request_shutdown"]');
    assert.equal(await shutdownCard.count(), 1);
    if (!(await shutdownCard.evaluate(el => el.open))) await shutdownCard.locator(':scope > summary').click();
    assert.equal(await shutdownCard.getByLabel('Control method').count(), 0,
      'Shutdown actions use their input condition directly, without a redundant control-method selector');
    await shutdownCard.getByLabel('Controlled by').selectOption('tot_main');
    await page.evaluate(() => {
      const index = cfg.rules.findIndex(rule => rule.target === 'request_shutdown');
      updateSimpleControl(index, 'threshold', 690);
      updateSimpleControl(index, 'hysteresis', 10);
      toggleSimpleControlMode(index, 2, true);
    });
    const shutdownRule = await page.evaluate(() => cfg.rules.find(rule => rule.target === 'request_shutdown'));
    assert.equal(shutdownRule.kind, 0);
    assert.equal(shutdownRule.source, 'tot_main');
    assert.equal(shutdownRule.on_value, 1);
    assert.equal(shutdownRule.off_value, 0);
    assert.equal(shutdownRule.threshold, 690);
    assert.equal(shutdownRule.hysteresis, 10);
    assert.equal(shutdownRule.mode_mask, 6);
    assert.match(await shutdownCard.textContent(), /normal shutdown sequence is requested/i);
    await shutdownCard.getByRole('button', {name:'Delete controller'}).click();
    results.push('Controllers creates physical output controllers and a threshold-only Request Normal Shutdown action');

    response = await page.request.post(`${base}/api/ecu_config`, {data:{
      settings: automationState.settings,
      hardware: automationState.hardware
    }});
    assert.equal(response.ok(), true);
    await page.evaluate(() => _clearDirty());
    await page.reload();
    await page.waitForSelector('#controller-overview details[data-built-in="fuel-support"]');
    assert.equal(await page.locator('details.system-category[open]').count(),2);
    assert.equal(await page.locator('#controller-overview details[open]:not(.system-category),#internal-variables[open]').count(),0);
    const fuelSupportCard = page.locator('#controller-overview details[data-built-in="fuel-support"]');
    await fuelSupportCard.locator(':scope > summary').click();
    assert.equal(await fuelSupportCard.locator('.controller-subcard[open]').count(), 0);
    const throttleSubcard = fuelSupportCard.locator('.controller-subcard').filter({hasText:'Throttle Response'}).first();
    const idleSubcard = fuelSupportCard.locator('[data-subcard=Idle]');
    assert.equal(await throttleSubcard.locator('#cf-th_mx').count(), 0);
    assert.equal(await idleSubcard.locator('#cf-th_mx').count(), 1);
    await throttleSubcard.locator(':scope > summary').click();
    await throttleSubcard.locator('#cf-th_ru').fill('1650');
    assert.equal(await page.locator('#btn-save').isDisabled(), false,
      'editing a field moved into an output controller card must enable Save');
    await throttleSubcard.locator(':scope > summary').click();
    await idleSubcard.locator(':scope > summary').click();
    assert.equal(await fuelSupportCard.locator('#cf-di_tr').isVisible(), true);
    assert.equal(await fuelSupportCard.locator('#cf-di_tp').isVisible(), false);
    assert.equal(await fuelSupportCard.locator('#cf-di_de').isVisible(), false);
    assert.equal(await fuelSupportCard.locator('#cf-di_dd').isVisible(), false);
    await fuelSupportCard.locator('#cf-di_src').selectOption('2');
    assert.equal(await fuelSupportCard.locator('#cf-di_tr').isVisible(), false);
    assert.equal(await fuelSupportCard.locator('#cf-di_tp').isVisible(), true);
    await fuelSupportCard.locator('#cf-di_mode').selectOption('1');
    const predictiveTuning = fuelSupportCard.locator('#cf-di_pde').locator('xpath=ancestor::details[1]');
    await predictiveTuning.locator(':scope > summary').click();
    assert.equal(await fuelSupportCard.locator('#cf-di_de').isVisible(), false);
    assert.equal(await fuelSupportCard.locator('#cf-di_pde').isVisible(), true);
    assert.equal(await fuelSupportCard.locator('#cf-di_dd').isVisible(), true);
    assert.equal(await fuelSupportCard.locator('#cf-di_dd').getAttribute('min'), '0');
    results.push('Controller subcards start collapsed and Idle keeps its enable, fuel range, and source-relevant settings together');

    await scenario(page, 'minimal');
    await page.goto(`${base}/system.html`);
    await page.waitForSelector('#system-device-setup');
    assert.equal(await page.locator('.cfg-search-wrap').isVisible(), false);
    assert.equal(await page.locator('.cfg-toolbar').isVisible(), false);
    assert.equal(await page.locator('#dev-mode-tools-link').isVisible(), false);
    const cleanSystemBar = page.locator('.save-bar');
    assert.equal(await cleanSystemBar.isVisible(), false);
    await page.evaluate(() => document.querySelector('.save-bar').classList.add('is-dirty'));
    const desktopSystemBar = await cleanSystemBar.evaluate(el => {
      const r = el.getBoundingClientRect();
      return {left:r.left, right:r.right, viewport:innerWidth, width:r.width};
    });
    assert.ok(desktopSystemBar.left >= 0 && desktopSystemBar.right <= desktopSystemBar.viewport,
      `System save bar bounds ${JSON.stringify(desktopSystemBar)}`);
    await page.evaluate(() => document.querySelector('.save-bar').classList.remove('is-dirty'));
    assert.equal(await page.locator('#system-backup-restore').count(), 1);
    assert.equal(await page.locator('#loop-diag-card').count(), 1);
    assert.equal(await page.locator('#card-factory-reset').count(), 1);
    assert.equal(await page.locator('#manual-update-tools').count(), 1);
    assert.equal(await page.locator('#system-device-setup > .system-category').count(), 3);
    assert.match(await text(page, '#card-factory-reset'), /PCB profile is preserved/);
    await page.goto(`${base}/tools.html`);
    assert.equal(await page.locator('#system-backup-restore').count(), 0);
    assert.equal(await page.locator('#loop-diag-card').count(), 0);
    assert.equal(await page.locator('#card-factory-reset').count(), 0);
    assert.equal(await page.locator('#manual-update-tools').count(), 0);
    results.push('System groups identity, runtime, updates, backup, diagnostics, and reset while Tools stays focused on commissioning');

    await page.goto(`${base}/system.html`);
    await page.waitForSelector('#system-device-setup');

    await page.locator('#system-backup-restore').evaluate(card => {
      card.open = true;
      for (let parent = card.parentElement; parent; parent = parent.parentElement) {
        if (parent.tagName === 'DETAILS') parent.open = true;
      }
    });
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#cfg-backup-btn').click();
    const backupDownload = await downloadPromise;
    const backupPath = await backupDownload.path();
    const backupFile = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
    assert.ok(backupFile.hardware && backupFile.settings && backupFile._backup_meta,
      'System download should contain a complete engine file and backup metadata');
    await page.locator('#cfg-restore-file').setInputFiles(backupPath);
    await page.locator('#ot-dialog-confirm').waitFor();
    assert.match(await text(page, '#ot-dialog-title'), /Restore complete engine file/i);
    const restorePost = page.waitForRequest(req => new URL(req.url()).pathname === '/api/ecu_config' && req.method() === 'POST');
    await page.locator('#ot-dialog-confirm').click();
    await restorePost;
    await page.waitForFunction(() => /Engine file saved/i.test(document.getElementById('cfg-backup-msg')?.textContent || ''));
    results.push('System downloads and uploads a complete engine file through its browser controls');
    const compactedOutputs = await page.evaluate(() => {
      const outputs = [
        {id:'pitch', purpose:'prop_pitch', safe_demand:0},
        {id:'starter', purpose:'starter', pwm_freq_hz:5000, pwm_res_bits:10}
      ];
      const file = {hardware:{channel_registry:{outputs}},settings:{}};
      return JSON.parse(compactEngineFileForRestore(JSON.stringify(file))).hardware.channel_registry.outputs;
    });
    assert.deepEqual(compactedOutputs,[
      {id:'pitch',purpose:'prop_pitch',safe_demand:0},
      {id:'starter',purpose:'starter',pwm_freq_hz:5000,pwm_res_bits:10}
    ]);
    results.push('engine-file restore keeps explicit prop-pitch park and PWM timing');

    const unified = await (await page.request.get(`${base}/api/ecu_config`)).json();
    unified.hardware.profile_id = 'second-bench-engine';
    unified.settings.profile_id = 'second-bench-engine';
    response = await page.request.post(`${base}/api/ecu_config`, { data: unified });
    assert.equal(response.ok(), true);
    const crossed = structuredClone(unified);
    crossed.settings.profile_id = 'wrong-engine';
    response = await page.request.post(`${base}/api/ecu_config`, { data: crossed });
    assert.equal(response.status(), 400);
    saved = await state(page);
    assert.equal(saved.hardware.profile_id, saved.settings.profile_id);
    results.push('full engine-file restore accepts matching identities and rejects crossed sections');

    // The log page now follows the site-wide unit preference; earlier steps
    // in this run left °F/PSI active, so pin to canonical units first.
    await page.evaluate(() => localStorage.setItem('ot_units', JSON.stringify({ temp: 'C', press: 'bar' })));
    await page.goto(`${base}/log.html`);
    await page.locator('.run-card .run-num').first().waitFor();
    const logText = (await page.locator('.run-card').allTextContents()).join(' ');
    assert.match(logText, /Low_Oil|LOW_OIL|Fault/);
    assert.match(logText, /Peak TIT/);
    assert.match(logText, /TIT 840/);
    assert.match(logText, /Oil 0\.55 bar/);
    // And the same summaries convert when the preference is imperial.
    await page.evaluate(() => localStorage.setItem('ot_units', JSON.stringify({ temp: 'F', press: 'psi' })));
    await page.reload();
    await page.locator('.run-card .run-num').first().waitFor();
    assert.match(await page.locator('body').textContent(), /TIT 1544/);
    results.push('event log renders firmware event keys, TIT peaks, and follows the unit preference');

    const sessionRequests = [];
    const captureSessionRequest = request => {
      const pathname = new URL(request.url()).pathname;
      if (pathname.startsWith('/api/')) sessionRequests.push(pathname);
    };
    page.on('request', captureSessionRequest);
    await page.locator('#tab-session').click();
    await page.locator('#session-save-btn:not([disabled])').waitFor();
    await page.waitForFunction(() => document.querySelector('#session-preview-msg')?.textContent.includes('rows'));
    page.off('request', captureSessionRequest);
    assert.equal(sessionRequests.filter(pathname => pathname === '/api/session/status').length, 1);
    assert.equal(sessionRequests.filter(pathname => pathname === '/api/session/list').length, 1);
    assert.equal(sessionRequests.filter(pathname => pathname === '/api/session/log').length, 1);
    assert.equal(sessionRequests.filter(pathname => pathname === '/api/hardware').length, 0, 'Compact session status supplies channel names without loading full Hardware');
    assert.equal(sessionRequests.some(pathname => ['/api/data','/api/config'].includes(pathname)), false);
    assert.equal(await page.locator('[data-bit="p1"]').count(), 1);
    assert.equal(await page.locator('[data-bit="p2"]').count(), 1);
    await page.locator('#session-log-interval').fill('750');
    await page.locator('#event-snapshot-interval').fill('12500');
    await page.locator('#session-save-btn').click();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#session-save-msg')).display !== 'none');
    saved = await state(page);
    assert.equal(saved.settings.session_log.interval_ms, 750);
    assert.equal(saved.settings.telemetry.snapshot_interval_ms, 12500);
    results.push('Log > Session Data loads compact status, list, and one shared CSV sequentially');

    const recoveredRun = await page.evaluate(() => parseRuns([
      {t:112, ev:'RUN_SUMMARY', runS:86, maxN1:67100, maxTot:676},
      {t:113, ev:'NORMAL_SHUTDOWN'}
    ])[0]);
    assert.equal(recoveredRun.outcome, 'NORMAL_SHUTDOWN');
    assert.equal(recoveredRun.tStart, 26);
    assert.equal(recoveredRun.runS, 86);
    assert.equal(recoveredRun.peakN1, 67100);
    const logSource = fs.readFileSync(path.join(__dirname, '..', 'data_src', 'log.html'), 'utf8');
    assert.match(logSource, /activeLogTab === 'session' \? loadSessionTab\(\) : loadLog\(\)/);
    results.push('completed-run summary recovers from the bounded event window even when START_ATTEMPT is older');

    await page.evaluate(() => renderSummary([], 8));
    assert.match(await page.locator('#runs-container').textContent(), /No engine runs in the currently loaded log\. 8 diagnostic events are still available under Events\./);
    await page.evaluate(() => renderSummary([], 0));
    assert.match((await page.locator('#runs-container').textContent()).trim(), /^No engine runs in the currently loaded log\..*return to STANDBY and click Refresh\.$/s);
    results.push('empty run summary distinguishes diagnostic events from engine runs');

    console.log(`UI smoke test passed (${results.length} checks):`);
    results.forEach(result => console.log(`- ${result}`));
  } finally {
    await browser.close();
  }
  process.exit(0);
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
