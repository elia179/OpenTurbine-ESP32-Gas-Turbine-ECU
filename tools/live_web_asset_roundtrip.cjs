// Bench-only browser check of the complete twelve-file web asset upload.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {disconnectDuringBody} = require('./interrupt_upload_helper.cjs');
const path = require('node:path');
const {chromium, request} = require('playwright');
const {joinFixtureWifi} = require('./fixture_wifi_helper.cjs');

if (!process.argv.includes('--allow-write')) throw new Error('Requires --allow-write on an idle bench ECU');
const base = process.argv.find(arg => /^http/.test(arg)) || 'http://192.168.4.1';
const wifiProfile = process.env.OT_WIFI_PROFILE || 'OpenTurbine';
const root = path.resolve(__dirname, '..');
const names = ['calibration.html.gz','controllers.html.gz','hardware.html.gz','index.html.gz',
  'log.html.gz','sequence.html.gz','app.js.gz','style.css.gz','system.html.gz',
  'theme.js.gz','ui_dialog.js.gz','tools.html.gz'];
const assetDir = process.env.OT_WEB_ASSET_DIR || path.join(root, 'data');
const files = names.map(name => path.join(assetDir, name));
const interruptChunk = process.argv.includes('--interrupt-chunk');
const expectEcuGuard = process.argv.includes('--expect-ecu-guard');

async function snapshot() {
  const api = await request.newContext({baseURL:base, extraHTTPHeaders:{Connection:'close'}});
  try {
    const infoResponse = await api.get('/api/device_info', {timeout:30000});
    const cfgResponse = await api.get('/api/ecu_config', {timeout:30000});
    const liveResponse = await api.get('/api/data', {timeout:30000});
    assert.ok(infoResponse.ok() && cfgResponse.ok() && liveResponse.ok());
    return {ecu:infoResponse.headers()['x-openturbine-ecu'], info:await infoResponse.json(), cfg:await cfgResponse.json(), live:await liveResponse.json()};
  } finally {await api.dispose();}
}

(async () => {
  const before = await snapshot();
  let layoutState, cardOrder;
  const readOrder = page => page.evaluate(() => Array.from(
    document.querySelector('#dashboard-custom-cards').children, card => card.id
  ).filter(id => !id.startsWith('registry-')));
  assert.ok(['STANDBY','FAULT'].includes(before.info.state), 'ECU must be stopped');
  assert.equal(before.info.outputs_active, false);
  const candidates = [
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  ].filter(Boolean);
  const executablePath = candidates.find(candidate => fs.existsSync(candidate));
  const browser = await chromium.launch({headless:true, ...(executablePath ? {executablePath} : {})});
  let chunks = 0;
  const acknowledgedOffsets = new Set();
  const unexpectedIdentity = [];
  let disconnected = false;
  let restartRequests = 0;
  const interruptions = [];
  try {
    const page = await browser.newPage();
    if (process.argv.includes('--check-layout')) {
      await page.addInitScript(() => {
        for (const key of ['ot_beta_notice_ack_v1','ot_theme_onboarded_v1','ot_gs_dismissed'])
          localStorage.setItem(key,'1');
      });
      await page.goto(base+'/index.html');
      await page.waitForFunction(()=>_dashboardSnapshotReady);
      await page.locator('#dashboard-card-edit-btn').click();
      await page.locator('#dashboard-controls-card [data-dashboard-setting=size]').selectOption('wide');
      await page.locator('#dashboard-controls-card .dashboard-drag-handle').focus();
      await page.keyboard.press('ArrowDown');
      cardOrder = await readOrder(page);
      assert(cardOrder.length > 5);
      layoutState = await page.context().storageState();
    }
    page.on('response', response => {
      const url = new URL(response.url());
      if (url.pathname !== '/api/web_asset_chunk') return;
      if (response.ok()) {
        if (expectEcuGuard && (url.searchParams.get('ecu_id') !== before.ecu ||
            response.headers()['x-openturbine-ecu'] !== before.ecu)) unexpectedIdentity.push(url.search);
        chunks++;
        const name = url.searchParams.get('name');
        const offset = url.searchParams.get('offset');
        if (name === names[0] && offset === '0') acknowledgedOffsets.clear();
        acknowledgedOffsets.add(name + ':' + offset);
      }
      else {
        interruptions.push(`${url.search} HTTP ${response.status()}`);
        if (response.status() === 409) restartRequests++;
      }
    });
    page.on('requestfailed', request => {
      const url = new URL(request.url());
      if (url.pathname === '/api/web_asset_chunk')
        interruptions.push(`${url.search} ${request.failure()?.errorText}`);
    });
    await page.goto(`${base}/system.html`, {waitUntil:'domcontentloaded', timeout:30000});
    await page.locator('#assets-files').waitFor({state:'attached'});
    await page.waitForFunction(() => typeof window.startSystemWebAssetsUpdate === 'function');
    await page.waitForFunction(() => {
      try { return Boolean(window.OTConfigEditor.requireEcu()); } catch (_) { return false; }
    });
    await page.waitForFunction(() => ['STANDBY','FAULT'].includes(runtimeMode), null, {timeout:30000});
    if (interruptChunk) {
      await page.route(url => url.pathname === '/api/web_asset_chunk', async route => {
        const url = new URL(route.request().url());
        if (disconnected || url.searchParams.get('offset') !== '8192') return route.continue();
        disconnected = true;
        await disconnectDuringBody(url, route.request().postDataBuffer());
        await route.abort('connectionclosed');
      });
    }
    await page.locator('#assets-files').setInputFiles(files);
    await page.waitForFunction(() => /Done.*rebooting|Error|Unconfirmed/i.test(document.getElementById('assets-state')?.textContent || ''),
      null, {timeout:180000});
    const uploadState = await page.locator('#assets-state').textContent();
    const uploadMessage = await page.locator('#assets-msg').textContent();
    if (!/Done.*rebooting/i.test(uploadState)) {
      const recovery = await snapshot().then(({live}) =>
        `Boot count ${before.live.boot_count} → ${live.boot_count}, reset reason ${live.reset_reason}`,
        () => 'ECU status unavailable after upload failure');
      throw new Error(`Web asset upload stopped after ${chunks} chunks: ${uploadMessage}\n${interruptions.join('\n')}\n${recovery}`);
    }
  } finally {await browser.close();}
  if (expectEcuGuard) {
    assert.match(before.ecu || '', /^[0-9a-f]{12}$/);
    assert.deepEqual(unexpectedIdentity, [], 'each successful chunk must be scoped to the bench ECU');
  }
  const expectedChunks = files.reduce((sum, file) => sum + Math.ceil(fs.statSync(file).size / 8192), 0);
  assert.equal(acknowledgedOffsets.size, expectedChunks,
    'every distinct asset chunk must be acknowledged even when the browser restarts the transfer');
  if (interruptChunk) {
    assert.equal(disconnected, true, 'the forced interruption must run');
    assert.equal(restartRequests, 1, 'the ECU must ask for a fresh upload after the interrupted body');
  }
  let after;
  for (let attempt=0; attempt<40; attempt++) {
    if (attempt % 5 === 0 && process.platform === 'win32' && base === 'http://192.168.4.1') {
      try {joinFixtureWifi(wifiProfile);} catch (_) {}
    }
    try {
      after = await snapshot();
      if (after.live.boot_count > before.live.boot_count &&
          after.info.state === before.info.state && after.info.outputs_active === false) break;
    } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  assert.ok(after);
  assert.equal(after.live.boot_count, before.live.boot_count + 1,
    'web asset upload should reboot exactly once, after commit');
  assert.equal(after.live.reset_reason, 3, 'the final reboot should be the scheduled software restart');
  assert.equal(after.info.build_id, before.info.build_id);
  assert.equal(after.info.state, before.info.state);
  assert.equal(after.info.outputs_active, false);
  assert.equal(after.cfg.hardware.actuators.status_led.enabled, before.cfg.hardware.actuators.status_led.enabled);
  assert.deepEqual(after.cfg.hardware.channel_registry, before.cfg.hardware.channel_registry);
  assert.deepEqual(after.cfg, before.cfg, 'web asset update must preserve the complete engine file');
  const html = await (await fetch(`${base}/hardware.html`)).text();
  assert.match(html, /Electrical output endpoints/);
  if (layoutState) {
    const client = await chromium.launch({headless:true, ...(executablePath ? {executablePath} : {})});
    try {
      const dashboard = await client.newPage({storageState:layoutState});
      await dashboard.goto(base+'/index.html');
      await dashboard.waitForSelector('#dashboard-custom-cards #dashboard-controls-card[data-dashboard-size=wide]');
      await dashboard.waitForFunction(()=>_dashboardSnapshotReady);
      assert.deepEqual(await readOrder(dashboard),cardOrder);
      console.log('Updated dashboard loaded the previous card size and placement.');
    } finally { await client.close(); }
  }
  const recovery = interruptChunk ? ', resumed after a mid-chunk disconnect' : '';
  console.log(`Browser web asset update passed: 12 files, ${chunks} acknowledged chunks${recovery}, complete engine file retained exactly, ${after.info.state}, outputs inactive.`);
})().catch(error => {console.error(error.stack || error); process.exit(1);});
