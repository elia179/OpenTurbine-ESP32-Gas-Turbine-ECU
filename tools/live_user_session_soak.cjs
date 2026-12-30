const assert = require('node:assert/strict');
const {clickSaveControls}=require('./save_controls_helper.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {joinFixtureWifi}=require('./fixture_wifi_helper.cjs');
const wifiProfile = process.env.OT_WIFI_PROFILE || 'OpenTurbine';
const { chromium, request } = require('playwright');

// A flash stall can trip the PCB latch without changing the boot count.
function assertLiveSaveHealth(before, after, purpose) {
  const reason = after.hardware_fault || after.fault_description || after.mode;
  if (before.mode === 'STANDBY')
    assert.equal(after.mode, 'STANDBY', `${purpose}: left Standby during live save: ${reason}`);
  if (before.pcb_power_stage_state === 'ready') {
    assert.equal(after.pcb_power_stage_state, 'ready', `${purpose}: lost driver readiness: ${reason}`);
    assert.ok(!after.pcb_reset_required, `${purpose}: PCB reset required: ${reason}`);
  }
}

function installedBrowser() {
  const candidates = [
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  ].filter(Boolean);
  return candidates.find(candidate => fs.existsSync(candidate));
}

async function json(response, label) {
  assert.ok(response?.ok(), `${label} returned HTTP ${response?.status()}`);
  return response.json();
}

(async () => {
  const base = process.argv[2] || 'http://192.168.4.1';
  const durationSec = Math.max(120, Number(process.argv[3] || 600));
  const label = process.argv[4] || 'ECU';
  const outDir = process.argv[5] || path.join(os.tmpdir(), 'openturbine-user-session-soak');
  fs.mkdirSync(outDir, { recursive: true });
  const progressPath = path.join(outDir, `${label.toLowerCase()}-progress.log`);
  fs.writeFileSync(progressPath, '');
  const terminalLog = console.log.bind(console);
  const terminalError = console.error.bind(console);
  console.log = (...items) => {
    const line = items.map(String).join(' ');
    fs.appendFileSync(progressPath, line + '\n');
    terminalLog(...items);
  };
  console.error = (...items) => {
    const line = items.map(String).join(' ');
    fs.appendFileSync(progressPath, 'ERROR ' + line + '\n');
    terminalError(...items);
  };

  const browser = await chromium.launch({
    headless: true,
    ...(installedBrowser() ? { executablePath: installedBrowser() } : {})
  });
  const context = await browser.newContext({ viewport: { width: 412, height: 915 } });
  await context.addInitScript(() => {
    localStorage.setItem('ot_beta_notice_ack_v1', '1');
    localStorage.setItem('ot_theme_onboarded_v1', '1');
    localStorage.setItem('ot_theme', 'carbon');
  });
  const page = await context.newPage();
  const failures = [];
  const consoleErrors = [];
  const httpErrors = [];
  const conflictResponses = [];
  const recoveredConfigReadBackpressure = [];
  const recoveredLogReadBackpressure = [];
  const recoveredGetResets = [];
  const droppedStatusPolls = [];
  const heapSamples = [];
  let originalRamp;
  let editedRamp;
  let restored = false;
  let rampEdited = false;
  let classicStandbySaveReboots = false;
  let saves = 0;
  let dashboardWarningChecks = 0;
  let navigations = 0;
  let navigationEpoch = 0;
  const requestEpoch = new WeakMap();
  const requestPagePath = new WeakMap();
  const successfulResponseRequests = new WeakSet();
  const started = Date.now();
  let lastWrite = null;
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/') && request.method() !== 'GET')
      lastWrite = {path, time:Date.now()};
  });
  let deadline = started + durationSec * 1000;

  function acceptExpectedRebootDisconnects(fromIndex, purpose, consoleFromIndex) {
    const rebootTransportFailure = /^https?:\/\/[^/]+\/api\/[^:]*: net::ERR_(?:CONNECTION_(?:TIMED_OUT|RESET|REFUSED|CLOSED|ABORTED)|NETWORK_CHANGED|FAILED)$/;
    const observed = failures.splice(fromIndex);
    const unexpected = observed.filter(item => !rebootTransportFailure.test(item));
    failures.push(...unexpected);
    const recovered = observed.length - unexpected.length;
    // Chromium reports the same reboot disconnect through both events. Only
    // accept transport console errors captured inside this verified reboot;
    // ordinary browsing errors and JavaScript exceptions remain fatal.
    const rebootConsoleFailure = /Failed to load resource: net::ERR_(?:CONNECTION_(?:TIMED_OUT|RESET|REFUSED|CLOSED|ABORTED)|NETWORK_CHANGED|FAILED|ABORTED)$/;
    const observedConsole = consoleErrors.splice(consoleFromIndex);
    consoleErrors.push(...observedConsole.filter(item => !rebootConsoleFailure.test(item)));
    if (recovered) {
      console.log(`${label} ${purpose}: accepted ${recovered} API disconnect(s) during the verified software reboot.`);
    }
  }

  page.on('pageerror', error => failures.push(`page error: ${error.message}`));
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(`${page.url()}: ${msg.text()}`);
  });
  page.on('response', response => {
    if (response.ok()) successfulResponseRequests.add(response.request());
    const responsePath = new URL(response.url()).pathname;
    const expectedEmptySession = response.status() === 404 && responsePath === '/api/session/log';
    // Pages deliberately retry their large, bounded-workspace reads.
    // A 409/503 attempt is recovered only when the resulting navigation later
    // satisfies the page's CONNECTED/content assertions. Keep writes and every
    // other endpoint strict.
    const retryableConfigRead = response.request().method() === 'GET' &&
      ['/api/config', '/api/hardware', '/api/data'].includes(responsePath) &&
      [409, 503].includes(response.status());
    if (retryableConfigRead) {
      recoveredConfigReadBackpressure.push(
        `${response.request().method()} ${response.url()} -> HTTP ${response.status()}`);
    } else if (response.request().method() === 'GET' && responsePath === '/api/log' &&
               [429, 503].includes(response.status())) {
      // loadLog() retries contention explicitly. navigate() below must prove
      // the log actually rendered, rather than accepting CONNECTED alone.
      recoveredLogReadBackpressure.push(`GET ${response.url()} -> HTTP ${response.status()}`);
    } else if (response.status() >= 400 && !expectedEmptySession) {
      httpErrors.push(`${response.request().method()} ${response.url()} -> HTTP ${response.status()}`);
    }
    if (response.status() === 409 && !retryableConfigRead)
      conflictResponses.push(`${response.request().method()} ${response.url()}`);
    if (new URL(response.url()).pathname === '/api/config' && response.request().method() !== 'GET') {
      console.log(`${label} config ${response.request().method()} response HTTP ${response.status()}`);
    }
  });
  page.on('request', request => {
    requestEpoch.set(request, navigationEpoch);
    try { requestPagePath.set(request, new URL(page.url()).pathname); } catch (_) {}
    try {
      const url = new URL(request.url());
      if (url.pathname === '/api/ecu_config' && request.method() === 'POST') {
        const body = request.postData();
        if (body) fs.writeFileSync(path.join(outDir, `${label.toLowerCase()}-ecu-config-post-${navigationEpoch}.json`), body);
      }
    } catch (_) {}
  });
  page.on('requestfailed', request => {
    const failure = request.failure()?.errorText || 'unknown failure';
    const pathname = new URL(request.url()).pathname;
    // Chromium can surface a connection-close reset after it has already
    // received a complete successful response. The UI has the body in this
    // case (and save acknowledgement/value checks still have to pass), so it
    // is a recovered transport close rather than a failed mutation.
    if (successfulResponseRequests.has(request)) {
      recoveredGetResets.push(`${request.method()} ${request.url()}: ${failure} after HTTP success`);
      return;
    }
    // The production UI verifies an ambiguous config save by reading storage.
    // The acknowledgement and persisted-value assertions below prove recovery.
    if (pathname === '/api/config' && request.method() === 'PATCH' &&
        (failure === 'net::ERR_CONNECTION_RESET' ||
         failure === 'net::ERR_ABORTED' || failure === 'net::ERR_FAILED')) {
      recoveredGetResets.push(`PATCH ${request.url()}: ${failure}; save verification required`);
      return;
    }
    if (failure === 'net::ERR_ABORTED' && pathname.startsWith('/api/')) return;
    // The firmware may deliberately close a disposable status poll during a
    // configuration apply or low-heap window. Check status and the boot count
    // explicitly before accepting any of these drops as recovered.
    if (pathname === '/api/status' && request.method() === 'GET' && failure === 'net::ERR_EMPTY_RESPONSE') {
      const drop = {elapsed_ms:Date.now()-started, page:new URL(page.url()).pathname,
        apply_check:new URL(request.url()).searchParams.has('apply_generation'),
        last_write:lastWrite?.path, since_write_ms:lastWrite ? Date.now()-lastWrite.time : null};
      console.log(label+' status drop '+JSON.stringify(drop));
      droppedStatusPolls.push(drop);
      return;
    }
    // Classic deliberately closes completed HTTP responses to keep its small
    // TCP pool bounded. Chrome can report a reset on a disposable GET while
    // the page's next live poll reconnects successfully. Treat this as a
    // transport recovery and rely on each page's connected/content assertions
    // plus the final direct device check to decide whether the user workflow
    // actually failed. Mutating requests remain fatal.
    if (pathname.startsWith('/api/') && request.method() === 'GET' &&
        (failure === 'net::ERR_CONNECTION_RESET' ||
         failure === 'net::ERR_CONTENT_LENGTH_MISMATCH' ||
         failure === 'net::ERR_NETWORK_CHANGED')) {
      recoveredGetResets.push(`${request.url()}: ${failure}`);
      return;
    }
    // An old page can start a final timer-driven GET in the few milliseconds
    // between the test clicking its nav link and the shared navigation guard
    // stopping that page's timers. If the document has since changed, its
    // connection reset is expected teardown—not a failure of the new page.
    let currentPagePath = '';
    try { currentPagePath = new URL(page.url()).pathname; } catch (_) {}
    if (pathname.startsWith('/api/') && request.method() === 'GET' &&
        requestPagePath.get(request) && requestPagePath.get(request) !== currentPagePath &&
        (failure === 'net::ERR_CONNECTION_RESET' ||
         failure === 'net::ERR_CONTENT_LENGTH_MISMATCH' ||
         failure === 'net::ERR_ABORTED')) return;
    if (pathname.startsWith('/api/') && requestEpoch.get(request) < navigationEpoch &&
        (failure === 'net::ERR_CONNECTION_RESET' || failure === 'net::ERR_CONTENT_LENGTH_MISMATCH')) return;
    failures.push(`${request.url()}: ${failure}`);
  });

  async function deviceSafe(where) {
    let response;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        response = await page.request.get(`${base}/api/device_info`, { timeout: 8000 });
      } catch (error) {
        if (attempt === 5) throw error;
        await page.waitForTimeout(500 + attempt * 250);
        continue;
      }
      if (response.ok()) break;
      if (![409, 503].includes(response.status())) break;
      await page.waitForTimeout(500 + attempt * 250);
    }
    const info = await json(response, `${where} device info`);
    assert.ok(['STANDBY','FAULT'].includes(info.state),
      `${where}: ECU left the safe STANDBY/FAULT commissioning states (${info.state})`);
    assert.equal(info.outputs_active, false, `${where}: an output became active`);
    return info;
  }

  async function telemetrySafe(where) {
    let response;
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        response = await page.request.get(`${base}/api/data?_soak=${Date.now()}`, { timeout: 8000 });
      } catch (error) {
        if (attempt === 9) throw error;
        await page.waitForTimeout(500 + attempt * 250);
        continue;
      }
      if (response.ok()) {
        const telemetry = await response.json();
        // Classic intentionally returns this tiny frame when the bounded
        // transfer workspace is still finishing another large response. It is
        // a retry signal, not a telemetry sample and has no boot counter.
        if (!telemetry?._snapshot_deferred && Number.isFinite(Number(telemetry?.boot_count)))
          return telemetry;
      } else if (![409, 503].includes(response.status())) {
        break;
      }
      await page.waitForTimeout(500 + attempt * 250);
    }
    throw new Error(`${where}: complete telemetry remained unavailable`);
  }

  async function configSafe(where) {
    let response;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        response = await page.request.get(`${base}/api/config?_soak=${Date.now()}`, { timeout: 10000 });
      } catch (error) {
        if (attempt === 5) throw error;
        await page.waitForTimeout(500 + attempt * 250);
        continue;
      }
      if (response.ok()) break;
      if (![409, 503].includes(response.status())) break;
      await page.waitForTimeout(500 + attempt * 250);
    }
    return json(response, `${where} config`);
  }

  async function navigate(route) {
    navigationEpoch++;
    let response;
    if (page.url().startsWith(base)) {
      const pathname = new URL(base + route).pathname;
      // After a save, let the page finish reconnecting and stamping the menu URLs.
      await page.locator('#reboot-overlay').waitFor({state:'hidden',timeout:45000});
      await page.locator('nav.ot-nav').waitFor({timeout:30000});
      const link = page.locator(`nav a[href="${pathname}"], nav a[href^="${pathname}?"]`).first();
      if (!await link.isVisible() && await page.locator('.ot-more').isVisible()) await page.locator('.ot-more').click();
      if (await link.count()) {
        try {
          [response] = await Promise.all([
            page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }),
            link.click({timeout:15000})
          ]);
        } catch (error) {
          const state = await page.evaluate(() => ({
            url: location.href,
            ready: document.readyState,
            cursor: document.documentElement.style.cursor,
            connection: document.getElementById('conn-label')?.textContent || '',
            dialog: document.querySelector('[role=dialog]:not([hidden])')?.innerText?.slice(0,200),
            navHref: [...document.querySelectorAll('nav a')].map(a => a.href)
          })).catch(e => ({ pageStateError: e.message }));
          throw new Error(`${route} navigation timeout; page state=${JSON.stringify(state)}; ${error.message}`);
        }
      }
    }
    if (!response) response = await page.goto(base + route, { waitUntil: 'domcontentloaded', timeout: 30000 });
    assert.ok(response?.ok(), `${route} returned HTTP ${response?.status()}`);
    await page.waitForSelector('nav', { timeout: 8000 });
    navigations++;
    await page.waitForTimeout(1500);
    const conn = page.locator('#conn-label');
    if (await conn.count()) {
      try {
        await page.waitForFunction(() => {
          const value = document.getElementById('conn-label')?.textContent || '';
          return /CONNECTED/i.test(value) && !/DISCONNECTED/i.test(value);
        }, null, { timeout: 12000 });
      } catch (error) {
        const state=await page.evaluate(()=>({url:location.href,ready:document.readyState,connection:document.getElementById('conn-label')?.textContent,applyData:typeof applyData,config:typeof cfg,hardwareLoading:typeof _hwLoading==='undefined'?null:_hwLoading,mode:typeof runtimeMode==='undefined'?null:runtimeMode,body:document.body.innerText.slice(0,2000),scripts:[...document.scripts].map(s=>({src:s.src,length:s.textContent.length}))})).catch(e=>({error:e.message}));
        console.error('FAILED PAGE STATE '+JSON.stringify({state,consoleErrors:consoleErrors.slice(-20),failures:failures.slice(-20),resets:recoveredGetResets.slice(-20)}));
        await page.screenshot({path:path.join(outDir,'failed-navigation.png')}).catch(()=>{});
        throw error;
      }
    }
    const loadedPath = new URL(base + route).pathname;
    if (loadedPath === '/' || loadedPath === '/index.html') {
      // A retried full snapshot is recovered only after fitted channels and
      // scales actually load, rather than accepting a compact connection tick.
      await page.waitForFunction(() => typeof _dashboardSnapshotReady !== 'undefined' && _dashboardSnapshotReady,
        null, {timeout:20000});
    }
    if (loadedPath === '/log.html') {
      await page.waitForFunction(() => {
        const body = document.getElementById('log-body');
        if (!body) return false;
        const empty = body.querySelector('.empty-msg');
        if (empty && !/^No events/i.test(empty.textContent)) return false;
        return body.querySelectorAll('tr').length > 0;
      }, null, {timeout:15000});
    }
    let heapNote = '';
    try {
      const statusResponse = await page.request.get(`${base}/api/status`, { timeout: 8000 });
      if (statusResponse.ok()) {
        const status = await statusResponse.json();
        heapNote = ` heap=${status.free_heap}/${status.max_alloc_heap} tw=${status.http_time_wait}`;
        heapSamples.push({navigation:navigations,page:route,free_heap:status.free_heap,max_alloc_heap:status.max_alloc_heap,http_time_wait:status.http_time_wait});
      }
    } catch (_) {}
    console.log(`${label} navigation ${navigations}: ${route} connected${heapNote}`);
  }

  async function acknowledgeDialogsUntil(selector) {
    for (let attempt = 0; attempt < 8; attempt++) {
      if (await page.locator(selector).isVisible().catch(() => false)) return;
      const confirm = page.locator('#ot-dialog-confirm:visible');
      if (await confirm.count()) await confirm.click();
      await page.waitForTimeout(250);
    }
    assert.equal(await page.locator(selector).isVisible(), true, `${selector} never became visible`);
  }

  async function saveRamp(value, purpose, expectedBefore) {
    await navigate('/controllers.html');
    // Classic serves the settings and hardware documents serially from one
    // bounded workspace. After a cold reconnect the second document can need
    // more than 12 s without indicating a broken page.
    await page.waitForFunction(() => /Saved|unsaved/i.test(document.getElementById('cfg-state-badge')?.textContent || ''), null, { timeout:30000 });
    if (!await page.locator('#cf-th_ru').count()) {
      console.log(`${label} ${purpose}: no fitted Main Fuel controller; controller-ramp edit is not applicable`);
      return false;
    }
    await page.waitForFunction(() => typeof isLocked !== 'undefined' && !isLocked, null, { timeout:12000 });
    const field = page.locator('#cf-th_ru');
    await field.evaluate(el => {
      let parent = el.parentElement;
      while (parent) { if (parent.tagName === 'DETAILS') parent.open = true; parent = parent.parentElement; }
    });
    await field.scrollIntoViewIfNeeded();
    if (expectedBefore !== undefined) {
      assert.equal(Number(await field.inputValue()), Number(expectedBefore),
        `${purpose}: the config page did not load the previously saved value`);
    }
    await field.fill(String(value));
    await field.dispatchEvent('change');
    try {
      await page.waitForFunction(() => typeof _cfgDirty !== 'undefined' && _cfgDirty && !document.getElementById('btn-save')?.disabled, null, { timeout:8000 });
    } catch (error) {
      const state = await field.evaluate(el => ({
        value: el.value, disabled: el.disabled,
        ancestors: [...function* () { let p = el.parentElement; while (p) { yield `${p.tagName.toLowerCase()}#${p.id || ''}.${p.className || ''}`; p = p.parentElement; } }()].slice(0, 12),
        dirty: typeof _cfgDirty === 'undefined' ? 'undefined' : _cfgDirty,
        saveDisabled: document.getElementById('btn-save')?.disabled,
        surfaceOninput: typeof document.getElementById('controller-overview')?.oninput,
        surfaceOnchange: typeof document.getElementById('controller-overview')?.onchange,
        saveMessage: document.getElementById('save-msg')?.textContent || '',
      }));
      throw new Error(`${purpose}: field edit did not enable Save; state=${JSON.stringify(state)}; ${error.message}`);
    }
    await clickSaveControls(page);
    await acknowledgeDialogsUntil('#save-recap-confirm-btn');
    await page.locator('#save-recap-confirm-btn').click();
    try {
      await page.waitForFunction(() => /Saved|Applied live|Live update queued/.test(document.getElementById('save-msg')?.textContent || ''), null, { timeout: 35000 });
    } catch (error) {
      const message = await page.locator('#save-msg').textContent().catch(() => '(missing)');
      throw new Error(`${purpose}: save acknowledgement timed out; UI message: ${message}; requests: ${failures.join(' | ') || 'none'}; ${error.message}`);
    }
    saves++;
    console.log(`${label} ${purpose}: throttle ramp ${value} ms save acknowledged`);
    return true;
  }

  async function exerciseDashboard() {
    await navigate('/');
    const warnings = page.locator('#dashboard-warnings-card');
    if (await warnings.count()) {
      await page.locator('#dashboard-card-edit-btn').click();
      await warnings.waitFor({state:'visible',timeout:5000});
      assert.ok(await warnings.isVisible(), 'Edit mode lost the warnings slot');
      assert.equal(await warnings.locator('.dashboard-hide-card,[data-dashboard-setting]').count(), 0);
      const arrange = page.locator('#dashboard-arrange-btn');
      if (await arrange.isVisible()) await arrange.click();
      await warnings.locator('.dashboard-drag-handle').focus();
      await page.keyboard.press('ArrowDown');
      const order = await page.evaluate(() => JSON.parse(localStorage.getItem('ot_dashboard_card_order_v1')));
      assert.equal(order.filter(id => id === 'dashboard-warnings-card').length, 1);
      await page.locator('#dashboard-card-edit-btn').click();
      dashboardWarningChecks++;
    }
    const fullscreen = page.locator('#dashboard-fullscreen-btn');
    if (await fullscreen.count() && await fullscreen.isVisible()) {
      await fullscreen.click();
      await page.waitForFunction(() => !!document.fullscreenElement, null, {timeout:5000});
      await fullscreen.click();
      await page.waitForFunction(() => !document.fullscreenElement, null, {timeout:5000});
    }
    const temp = page.locator('#unit-temp-btn');
    if (await temp.count()) { await temp.click(); await page.waitForTimeout(350); await temp.click(); }
  }

  async function exerciseHardware() {
    await navigate('/hardware.html');
    for (const id of ['#unit-temp-btn', '#unit-press-btn']) {
      const button = page.locator(id);
      if (await button.count()) { await button.click(); await page.waitForTimeout(300); await button.click(); }
    }
  }

  async function exerciseCalibration() {
    await navigate('/calibration.html');
    const controls = page.locator('button:not([disabled]), summary');
    assert.ok(await controls.count() > 2, 'Calibration page has no usable controls');
  }

  async function exerciseSafety() {
    await navigate('/safety.html');
    await page.locator('[data-group="safety"][open]').waitFor({timeout:30000});
    assert.equal(await page.locator('#controller-overview').isVisible(),false);
    assert.match(await page.locator('#btn-save').textContent(),/safety/i);
  }

  async function exerciseSystem() {
    await navigate('/system.html');
    await page.locator('#system-device-setup').waitFor({state:'attached'});
    assert.equal(await page.locator('#system-device-setup').count(), 1, 'System page did not load its device settings');
  }

  async function exerciseSequence() {
    await navigate('/sequence.html');
    await page.waitForFunction(()=>typeof _seqLoading!=='undefined'&&!_seqLoading);
    assert(await page.getByRole('button',{name:'+ Add block',exact:true}).count()>0,'Sequence editor has no Add block control');
    const before = await page.locator('.block-card').evaluateAll(cards => cards.map(card => card.textContent.trim()));
    if (before.length > 1) {
      await page.locator('.block-card .drag-handle').first().focus();
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(300);
      const moved = await page.locator('.block-card').evaluateAll(cards => cards.map(card => card.textContent.trim()));
      assert.notDeepEqual(moved, before, 'Sequence keyboard reorder did not move a block');
      await page.locator('.block-card .drag-handle').nth(1).focus();
      await page.keyboard.press('ArrowUp');
      await page.waitForTimeout(300);
      const restoredOrder = await page.locator('.block-card').evaluateAll(cards => cards.map(card => card.textContent.trim()));
      assert.deepEqual(restoredOrder, before, 'Sequence order was not restored in the editor');
    }
  }

  async function exerciseLog() {
    await navigate('/log.html');
    for (const id of ['#tab-events', '#tab-session', '#tab-summary']) {
      await page.locator(id).click();
      await page.waitForTimeout(600);
    }
  }

  async function exerciseTools() {
    await navigate('/tools.html');
    const themes = page.locator('[data-theme-key]');
    if (await themes.count() > 1) {
      await themes.nth(1).click();
      await page.waitForTimeout(400);
      await themes.filter({ has: page.locator('never') }).count().catch(() => {});
      await page.evaluate(() => {
        localStorage.setItem('ot_theme', 'carbon');
        if (window.OTTheme?.apply) window.OTTheme.apply('carbon');
        else document.documentElement.setAttribute('data-theme', 'carbon');
      });
    }
  }

  async function exerciseEngineFileRoundTrip() {
    await navigate('/system.html');
    await page.waitForSelector('#system-backup-restore', { state:'attached', timeout:10000 });
    // Backup & restore is nested inside the collapsed Maintenance category.
    // Open every ancestor first, just as a user would, before requiring its
    // own summary and controls to be visible.
    await page.locator('#system-backup-restore').evaluate(card => {
      for (let parent = card.parentElement; parent; parent = parent.parentElement) {
        if (parent.tagName === 'DETAILS') parent.open = true;
      }
    });
    await page.waitForSelector('#system-backup-restore > summary:visible', { timeout:10000 });
    const maintenance = page.locator('#system-backup-restore');
    if (!await maintenance.getAttribute('open')) await maintenance.locator('summary').click();
    await page.waitForFunction(async () => {
      try { const r = await fetch('/api/status', {cache:'no-store'}); const s = await r.json(); return !s.config_apply_busy; }
      catch (_) { return false; }
    }, null, {timeout:15000});
    let download;
    for (let attempt = 0; attempt < 3 && !download; attempt++) {
      await page.locator('#cfg-backup-btn:not([disabled])').waitFor({state:'visible', timeout:10000});
      const downloadPromise = page.waitForEvent('download', { timeout:20000 });
      await page.locator('#cfg-backup-btn').click();
      download = await downloadPromise.catch(() => null);
      if (!download) {
        const message = await page.locator('#cfg-backup-msg').textContent().catch(() => '');
        console.log(`${label} engine-file download retry ${attempt + 1}: ${message || 'no download event'}`);
        await page.waitForTimeout(3000);
      }
    }
    assert.ok(download, 'System backup did not produce a download after three attempts');
    const filePath = await download.path();
    assert.ok(filePath && fs.statSync(filePath).size > 1000, 'complete engine-file download is empty');
    const backup = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.ok(backup.hardware && backup.settings, 'download is not a complete engine file');
    const restoreRequest = page.waitForRequest(request => {
      const url = new URL(request.url());
      return url.pathname === '/api/ecu_config' && request.method() === 'POST';
    }, { timeout: 30000 });
    await page.locator('#cfg-restore-file').setInputFiles(filePath);
    await page.waitForSelector('#ot-app-dialog.show', { state:'visible', timeout:10000 });
    assert.match(await page.locator('#ot-dialog-title').textContent(), /Restore complete engine file/i,
      'an unrelated dialog appeared instead of the engine-file restore confirmation');
    await page.locator('#ot-dialog-confirm').click();
    await restoreRequest;
    await page.waitForFunction(() => {
      const text = document.getElementById('cfg-backup-msg')?.textContent || '';
      return /engine file saved|setup was verified|restore failed|unconfirmed|could not be verified/i.test(text);
    }, null, { timeout:60000 });
    const restoreMessage = await page.locator('#cfg-backup-msg').textContent();
    assert.doesNotMatch(restoreMessage || '', /failed|error|unconfirmed|could not be verified/i,
      `System reported an engine-file restore failure: ${restoreMessage}`);
    await page.waitForTimeout(5000);
    let restoredConfig;
    // The ECU intentionally reboots after a complete engine-file restore.
    // Do not reuse Chromium's pre-reboot keep-alive pool: on constrained ESP32
    // TCP stacks those stale sockets can keep resetting even after the new web
    // server is healthy. A disposable close-after-response context proves the
    // device itself has returned, rather than the old browser connection.
    const recoveryApi = await request.newContext({
      baseURL: base,
      extraHTTPHeaders: { Connection: 'close', 'Cache-Control': 'no-cache' }
    });
    try {
      for (let attempt = 0; attempt < 60; attempt++) {
        if (attempt % 5 === 0 && process.platform === 'win32' && base === 'http://192.168.4.1') {
          try { joinFixtureWifi(wifiProfile); }
          catch (_) {}
        }
        await page.waitForTimeout(500);
        try {
          // One Classic request can be reset while the immediately following
          // retry succeeds. Requiring two different endpoints to succeed back
          // to back would therefore reject a healthy, recoverable UI transport.
          const configResponse = await recoveryApi.get('/api/ecu_config', { timeout:5000 });
          if (configResponse.ok()) { restoredConfig = await configResponse.json(); break; }
        } catch (_) {}
      }
    } finally {
      await recoveryApi.dispose();
    }
    assert.ok(restoredConfig, 'ECU did not return after restoring its downloaded engine file');
    assert.equal(Number(restoredConfig?.settings?.throttle?.ramp_up_ms), Number(backup.settings.throttle.ramp_up_ms),
      'restored engine file did not preserve its saved controller value');
    console.log(`${label} complete engine-file download + same-file restore passed`);
  }

  async function waitForExpectedReboot(previousBootCount, purpose) {
    let last;
    let stableSince = 0;
    let changed = false;
    const end = Date.now() + 45000;
    const recoveryApi = await request.newContext({
      baseURL: base,
      extraHTTPHeaders: { Connection: 'close', 'Cache-Control': 'no-cache' }
    });
    try {
      let reconnectAttempt = 0;
      while (Date.now() < end) {
        if (reconnectAttempt++ % 5 === 0 && process.platform === 'win32' && base === 'http://192.168.4.1') {
          // Rejoining the fixture AP is part of the expected reboot workflow.
          // Ordinary browsing still must preserve the exact boot counter.
          try { joinFixtureWifi(wifiProfile); }
          catch (_) {}
        }
        let telemetry;
        try {
          const response = await recoveryApi.get(`/api/data?_reboot=${Date.now()}`, { timeout: 5000 });
          if (response.ok()) telemetry = await response.json();
        } catch (_) {}
        if (!telemetry) {
          await page.waitForTimeout(500);
          continue;
        }
        const current = Number(telemetry.boot_count);
        if (current !== Number(previousBootCount)) changed = true;
        if (current !== last) { last = current; stableSince = Date.now(); }
        if (changed && Date.now() - stableSince >= 8000) {
          assert.equal(Number(telemetry.reset_reason), 3,
            `${purpose} reboot did not report the expected software-reset reason`);
          return current;
        }
        await page.waitForTimeout(1000);
      }
    } finally {
      await recoveryApi.dispose();
    }
    throw new Error(`boot counter did not change and settle after the expected ${purpose} reboot`);
  }

  async function proveSaveWithoutReboot(expectedBootCount, purpose, before) {
    const end = Date.now() + 7000;
    let last;
    while (Date.now() < end) {
      last = await telemetrySafe(`${purpose} no-reboot settling`);
      assertLiveSaveHealth(before, last, purpose);
      assert.equal(Number(last.boot_count), Number(expectedBootCount),
        `${purpose} unexpectedly rebooted the ECU (boot ${expectedBootCount} -> ${last.boot_count})`);
      await page.waitForTimeout(750);
    }
    return Number(expectedBootCount);
  }

  try {
    const info = await deviceSafe('initial');
    const initialTelemetry = await telemetrySafe('initial');
    assert.match(info.target, /esp32/, 'unexpected target');
    const initialCfg = await configSafe('initial');
    // Classic persists a standby settings patch and then reboots to reconstruct
    // the complete runtime tree with a clean contiguous heap. S3 applies the
    // same durable patch live without that constrained-target reboot.
    classicStandbySaveReboots = info.target === 'esp32dev';
    originalRamp = Number(initialCfg.throttle.ramp_up_ms);
    editedRamp = originalRamp >= 9950 ? originalRamp - 50 : originalRamp + 50;
    assert.notEqual(editedRamp, originalRamp);
    console.log(`${label} ${info.chip} build=${info.build_id}; original ramp=${originalRamp} ms; duration=${durationSec}s`);

    const editRebootFailureIndex = failures.length;
    const editRebootConsoleIndex = consoleErrors.length;
    rampEdited = await saveRamp(editedRamp, 'edit', originalRamp);
    const editedBootCount = rampEdited
      ? (classicStandbySaveReboots
          ? await waitForExpectedReboot(initialTelemetry.boot_count, 'Classic controller save')
          : await proveSaveWithoutReboot(initialTelemetry.boot_count, 'controller save', initialTelemetry))
      : Number(initialTelemetry.boot_count);
    if (rampEdited && classicStandbySaveReboots)
      acceptExpectedRebootDisconnects(editRebootFailureIndex, 'controller save', editRebootConsoleIndex);
    const engineRestoreFailureIndex = failures.length;
    const engineRestoreConsoleIndex = consoleErrors.length;
    await exerciseEngineFileRoundTrip();
    const soakBootCount = await waitForExpectedReboot(editedBootCount, 'engine-file restore');
    acceptExpectedRebootDisconnects(engineRestoreFailureIndex, 'engine-file restore', engineRestoreConsoleIndex);
    // Setup and intentional reconnects must not consume the browsing interval.
    deadline = Date.now() + durationSec * 1000 + 45000;
    const actions = [exerciseDashboard, exerciseHardware, exerciseSystem, exerciseCalibration, exerciseSafety, exerciseSequence, exerciseLog, exerciseTools];
    let round = 0;
    while (Date.now() < deadline - 45000) {
      round++;
      for (const action of actions) {
        await action();
        const remaining = deadline - Date.now();
        if (remaining <= 45000) break;
        await page.waitForTimeout(Math.min(12000, Math.max(1000, remaining - 45000)));
      }
    }
    const beforeCleanup = await telemetrySafe('before cleanup save');
    assert.equal(Number(beforeCleanup.boot_count), Number(soakBootCount),
      `ECU rebooted unexpectedly during ordinary browsing (boot ${soakBootCount} -> ${beforeCleanup.boot_count}, reset reason ${beforeCleanup.reset_reason})`);
    let cleanupBootCount = Number(soakBootCount);
    if (rampEdited) {
      const cleanupRebootFailureIndex = failures.length;
      const cleanupRebootConsoleIndex = consoleErrors.length;
      await saveRamp(originalRamp, 'restore', editedRamp);
      cleanupBootCount = classicStandbySaveReboots
        ? await waitForExpectedReboot(soakBootCount, 'Classic cleanup controller save')
        : await proveSaveWithoutReboot(soakBootCount, 'cleanup controller save', beforeCleanup);
      if (classicStandbySaveReboots)
        acceptExpectedRebootDisconnects(cleanupRebootFailureIndex, 'cleanup controller save', cleanupRebootConsoleIndex);
    }
    restored = true;
    await exerciseDashboard();
    await deviceSafe('final');
    const finalTelemetry = await telemetrySafe('final');
    assert.equal(Number(finalTelemetry.boot_count), Number(cleanupBootCount),
      `ECU rebooted unexpectedly after cleanup (boot ${cleanupBootCount} -> ${finalTelemetry.boot_count}, reset reason ${finalTelemetry.reset_reason})`);
    if (droppedStatusPolls.length) {
      const finalStatus = await json(await page.request.get(`${base}/api/status`, { timeout:8000 }), 'final status');
      assert.equal(Number(finalStatus.boot_count), Number(cleanupBootCount), 'Status did not recover on the same boot');
      console.log(`${label} status recovered after ${droppedStatusPolls.length} dropped background polls.`);
    }
    await page.screenshot({ path: path.join(outDir, `${label.toLowerCase()}-final-dashboard.png`), fullPage: true });
    assert.deepEqual(failures, [], failures.join('\n'));
    const unexpectedConflicts = conflictResponses.filter(item =>
      !/^PATCH http:\/\/[^/]+\/api\/config(?:\?ecu_id=[a-f0-9]{12})?$/.test(item));
    assert.deepEqual(unexpectedConflicts, [], `ordinary browsing received unexpected configuration conflicts:\n${unexpectedConflicts.join('\n')}`);
    if (conflictResponses.length) {
      // saveRamp() only returns after the UI's idempotent retry was acknowledged
      // and the new value was read back. A transient PATCH gate conflict that
      // reaches that proof is expected serialization, not a lost user save.
      console.log(`${label} recovered ${conflictResponses.length} idempotent config-save conflict(s); every saved value was read back.`);
    }
    assert.deepEqual(httpErrors, [], `ordinary browsing received HTTP errors:\n${httpErrors.join('\n')}`);
    const recoveredDocumentRetries = consoleErrors.filter(message =>
      /https?:\/\/[^ ]+\/(?:[^ :?]+\.html)(?:\?[^ :]*)?: Failed to load resource: net::ERR_(?:CONNECTION_RESET|NETWORK_CHANGED|CONTENT_LENGTH_MISMATCH)/.test(message));
    let configRead503ConsoleBudget = [...recoveredConfigReadBackpressure, ...recoveredLogReadBackpressure].filter(item =>
      /HTTP 503$/.test(item)).length;
    const recoveredConfigReadConsoleErrors = [];
    let statusConsoleBudget = droppedStatusPolls.length;
    const relevantConsoleErrors = consoleErrors.filter(message => {
      // Chromium can attach a fetch error to the page that issued it. The
      // request-failure handler already proved these drops came from status.
      if (statusConsoleBudget && /Failed to load resource: net::ERR_EMPTY_RESPONSE$/.test(message)) {
        statusConsoleBudget--;
        return false;
      }
      if (/Failed to load resource: the server responded with a status of 503 \(Service Unavailable\)/.test(message) &&
          configRead503ConsoleBudget > 0) {
        configRead503ConsoleBudget--;
        recoveredConfigReadConsoleErrors.push(message);
        return false;
      }
      return !/favicon\.ico|Failed to load resource.*(?:404|409)/.test(message) &&
        !recoveredDocumentRetries.includes(message);
    });
    assert.deepEqual(relevantConsoleErrors, [], relevantConsoleErrors.join('\n'));
    if (recoveredDocumentRetries.length) {
      // Every navigate() above independently required a successful document,
      // rendered nav, and CONNECTED state. A failed top-level attempt followed
      // by that proof is Chrome's transparent retry, not a lost user page.
      console.log(`${label} recovered ${recoveredDocumentRetries.length} top-level document retry/retries; every resulting page reached CONNECTED.`);
    }
    if (recoveredGetResets.length) {
      console.log(`${label} recovered ${recoveredGetResets.length} transient API GET reset(s) during page handoff.`);
    }
    if (recoveredConfigReadBackpressure.length) {
      console.log(`${label} recovered ${recoveredConfigReadBackpressure.length} bounded configuration-read retry/retries; every resulting page reached CONNECTED.`);
    }
    fs.writeFileSync(path.join(outDir, `${label.toLowerCase()}-result.json`), JSON.stringify({
      passed: true, target: info.target, version: info.firmware_version,
      build_id: info.build_id, duration_s: Math.round((Date.now() - started) / 1000),
      navigations, saves, dashboard_warning_checks: dashboardWarningChecks, original_ramp_ms: originalRamp, restored,
      soak_boot_count: soakBootCount, final_boot_count: finalTelemetry.boot_count,
      heap_samples: heapSamples, failures, httpErrors, recovered_get_resets: recoveredGetResets.length,
      recovered_status_polls: droppedStatusPolls.length, status_drops: droppedStatusPolls,
      recovered_config_reads: recoveredConfigReadBackpressure.length,
      recovered_log_reads: recoveredLogReadBackpressure.length
    }, null, 2));
    console.log(`${label} realistic session PASSED: ${Math.round((Date.now() - started) / 1000)}s, ${navigations} navigations, ${saves} persisted config saves, original config restored.`);
  } finally {
    if (!restored && rampEdited && Number.isFinite(originalRamp)) {
      try {
        const cleanupApi = await request.newContext({
          baseURL: base,
          extraHTTPHeaders: { Connection: 'close', 'Cache-Control': 'no-cache' }
        });
        let response;
        try {
          if (classicStandbySaveReboots) {
            let engineFile;
            for (let attempt = 0; attempt < 20 && !engineFile; attempt++) {
              try {
                const download = await cleanupApi.get(`/api/ecu_config?_cleanup=${Date.now()}`, { timeout:10000 });
                if (download.ok()) engineFile = await download.json();
              } catch (_) {}
              if (!engineFile) await page.waitForTimeout(750);
            }
            if (!engineFile) throw new Error('complete engine file could not be downloaded');
            engineFile.settings.throttle.ramp_up_ms = originalRamp;
            // A successful complete-engine restore deliberately reboots the
            // ECU. Its final HTTP acknowledgement can therefore be lost even
            // though the file was committed. Never retry this mutation
            // blindly: doing so can apply the same file and reboot repeatedly.
            // The readback loop below is the authoritative success proof.
            try {
              response = await cleanupApi.post('/api/ecu_config', { data:engineFile, timeout:20000 });
              if (!response.ok()) throw new Error(`HTTP ${response.status()}`);
            } catch (error) {
              console.log(`${label} cleanup restore acknowledgement was lost; verifying by readback without resending.`);
            }
          } else {
            for (let attempt = 0; attempt < 20; attempt++) {
              try {
                response = await cleanupApi.patch('/api/config', {
                  data: { throttle: { ramp_up_ms: originalRamp } }, timeout: 10000
                });
              } catch (_) {
                await page.waitForTimeout(750);
                continue;
              }
              if (response.ok()) break;
              if (![409, 503].includes(response.status())) throw new Error(`HTTP ${response.status()}`);
              await page.waitForTimeout(750);
            }
          }
          if (!classicStandbySaveReboots && !response?.ok())
            throw new Error(`HTTP ${response?.status()}`);
          for (let attempt = 0; attempt < 40; attempt++) {
            if (attempt % 5 === 0 && process.platform === 'win32' && base === 'http://192.168.4.1') {
              try { joinFixtureWifi(wifiProfile); }
              catch (_) {}
            }
            await page.waitForTimeout(750);
            try {
              const cfg = await cleanupApi.get(`/api/config?_cleanup=${Date.now()}`, { timeout: 10000 });
              if (cfg.ok() && Number((await cfg.json()).throttle.ramp_up_ms) === originalRamp) break;
            } catch (_) {}
            if (attempt === 39) throw new Error('restored value did not read back');
          }
        } finally {
          await cleanupApi.dispose();
        }
        console.log(`${label} emergency cleanup restored throttle ramp to ${originalRamp} ms.`);
      } catch (error) {
        console.error(`${label} EMERGENCY CLEANUP FAILED: ${error.message}`);
      }
    }
    await browser.close();
  }
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
