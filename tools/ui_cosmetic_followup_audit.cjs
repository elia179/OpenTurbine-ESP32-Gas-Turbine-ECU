const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const port = 11800 + Math.floor(Math.random() * 300);
const base = `http://127.0.0.1:${port}`;

function installedBrowser() {
  const candidates = [
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe')
  ].filter(Boolean);
  return candidates.find(candidate => fs.existsSync(candidate));
}

async function text(page, selector) {
  return (await page.locator(selector).textContent()).trim();
}

(async () => {
  globalThis.OT_UI_SIM_PORT = port;
  await import('./ui_mock_server.mjs');
  const executablePath = installedBrowser();
  const browser = await chromium.launch({headless:true, ...(executablePath ? {executablePath} : {})});
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('dialog', dialog => dialog.dismiss());
  try {
    await page.request.post(`${base}/__sim/reset`);
    await page.request.post(`${base}/__sim/scenario/minimal`);
    await page.request.patch(`${base}/api/hardware`, {data:{mavlink:{enabled:false,tx_pin:-1,rx_pin:-1}}});
    await page.goto(`${base}/hardware.html`);
    await page.waitForSelector('#hardware-comms-summary');
    await page.waitForFunction(() => typeof window.OTShowRebootOverlay === 'function');
    assert.doesNotMatch(await text(page, '#hardware-comms-summary'), /OT Cluster serial/i);
    await page.locator('#btn-edit-comms').click();
    assert.match(await text(page, '#hardware-comms-summary'), /MAVLink connection.*MAVLink TX GPIO/is);
    await page.evaluate(() => showRebootOverlay());
    assert.match(await text(page, '#reboot-overlay'), /ECU restarting.*Checking connection in \d+s/is);
    assert.match(await page.locator('#reboot-overlay').getAttribute('class'), /rebooting-overlay.*show/);

    await page.goto(`${base}/system.html`);
    await page.waitForSelector('#system-device-setup');
    assert.equal(await page.locator('#system-device-setup > .system-category').count(), 3);
    assert.equal(await page.locator('#system-identity-access .system-subcard-grid').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 1);
    await page.locator('#system-wifi-access > summary').click();
    assert.match(await text(page, '#system-wifi-access-state'), /Open network.*Add Wi-Fi password/is);
    assert.equal(await page.locator('#system-wifi-open-action').count(), 0);
    assert.equal(await page.locator('#system-wifi-password-editor').isVisible(), false);
    await page.locator('#system-wifi-password-action').click();
    assert.equal(await page.locator('#system-wifi-password-editor').isVisible(), true);
    await page.locator('#system-wifi-password').fill('sanity-password');
    await page.locator('#system-wifi-password').dispatchEvent('change');
    assert.match(await text(page, '#system-wifi-access-state'), /Password protected.*new password ready to save/is);
    assert.equal(await page.locator('#system-wifi-open-action').count(), 1);
    await page.locator('#system-wifi-open-action').click();
    assert.match(await text(page, '#system-wifi-access-state'), /Open network.*Add Wi-Fi password/is);
    assert.match(await text(page, '#system-device-setup'), /Identity and access.*Connections and runtime.*Maintenance/is);
    assert.equal(await page.locator('#manual-update-tools #ota-file').count(), 1);
    assert.equal(await page.locator('#manual-update-tools #assets-files').count(), 1);

    await page.evaluate(() => { _clearDirty(); renderSystemSetup(); });
    const identity = page.locator('details#system-engine-identity');
    if (!await identity.evaluate(element => element.open)) await identity.locator('summary').click();
    await page.locator('#system-engine-name').fill('sanity-renamed-engine');
    await page.locator('#system-engine-name').dispatchEvent('change');
    const dirty = await page.evaluate(() => ({
      pageDirty:_cfgDirty,
      hardwareDirty:_systemHardwareDirty,
      paths:[..._systemHardwareChangedPaths],
      changes:_buildChanges(),
      saveDisabled:document.querySelector('#btn-save').disabled
    }));
    assert.equal(dirty.pageDirty, true);
    assert.equal(dirty.hardwareDirty, true);
    assert.deepEqual(dirty.paths, ['profile_id']);
    assert.equal(dirty.saveDisabled, false);
    assert.match(JSON.stringify(dirty.changes), /Engine \/ Wi-Fi name.*sanity-renamed-engine/);
    await page.evaluate(() => saveConfig());
    await page.waitForSelector('#save-recap-modal', {state:'visible'});
    assert.match(await text(page, '#save-recap-subtitle'), /restart as Wi-Fi network “sanity-renamed-engine”.*Connect/i);
    await page.locator('#save-recap-confirm-btn').click();
    await page.waitForSelector('#reboot-overlay.rebooting-overlay.show');
    assert.match(await text(page, '#reboot-overlay'), /ECU restarting.*sanity-renamed-engine.*Checking connection in \d+s/is);
    let state = await (await page.request.get(`${base}/__sim/state`)).json();
    assert.equal(state.hardware.profile_id, 'sanity-renamed-engine');
    assert.equal(state.settings.profile_id, 'sanity-renamed-engine');

    const crossed = await (await page.request.get(`${base}/api/ecu_config`)).json();
    crossed.settings.profile_id = 'different-engine-file';
    let response = await page.request.post(`${base}/api/ecu_config`, {data:crossed});
    assert.equal(response.status(), 400);

    await page.goto(`${base}/sequence.html`);
    // The save bar appears only once there is something to save.
    await page.waitForSelector('#sequence-save-bar', {state:'attached'});
    await page.waitForFunction(() => typeof window.OTShowRebootOverlay === 'function');
    await page.evaluate(() => startRebootCountdown());
    assert.match(await page.locator('#reboot-overlay').getAttribute('class'), /rebooting-overlay.*show/);
    assert.match(await text(page, '#reboot-overlay'), /ECU restarting.*Checking connection in \d+s/is);

    await page.goto(`${base}/tools.html`);
    await page.waitForSelector('#tool-area');
    assert.equal(await page.locator('#manual-update-tools').count(), 0);
    assert.doesNotMatch(await text(page, 'body'), /normal proven feedback/);
    await page.goto(`${base}/calibration.html`);
    await page.locator('#calibration-jump-wrap button').click();
    await page.waitForSelector('#cal-idle-thr');
    assert.match(await text(page, 'body'), /Mapped fuel demand \(%\)/);
    await page.goto(`${base}/sequence.html`);
    await page.waitForFunction(() => typeof BLOCKS !== 'undefined');
    assert.match(await page.evaluate(() => BLOCKS.FuelPumpIdle.desc), /Idle determines the Running fuel floor/);
    await page.goto(`${base}/hardware.html`);
    await page.waitForSelector('#registry-inputs .registry-card');
    const usage = await page.evaluate(() => {
      const input = registryRoot().inputs[0];
      settingsCfg.rules = [{name:'Bench Fan', source:input.id}];
      return registryReferenceSummary('input', input.id);
    });
    assert.match(usage, /Controller: Bench Fan/);
    assert.doesNotMatch(usage, /Core firmware|custom controller reference|Simple control: input or output/);
    await page.goto(`${base}/log.html`);
    await page.waitForFunction(() => typeof evBadge === 'function' && typeof escapeHtmlText === 'function');
    assert.equal(await page.locator('details').filter({hasText:'About event and session logs'}).evaluate(el => el.open), false);
    const logLabels = await page.evaluate(() => ({
      badge:evBadge('BLOCK_ENTER'),
      details:formatDetails({t:1,ev:'BLOCK_ENTER',block:'FuelPumpIdle',res:'ok',n1Rpm:5806}),
      escaped:formatDetails({block:'<img src=x onerror=alert(1)>',field:'"unsafe"'})
    }));
    assert.match(logLabels.badge, /title="BLOCK_ENTER">Step started/);
    assert.match(logLabels.details, /Set Main Fuel for Idle/);
    assert.match(logLabels.details, /N1 \(RPM\)/);
    assert.doesNotMatch(logLabels.escaped, /<img/);
    assert.match(logLabels.escaped, /&lt;img/);
    const review = await page.evaluate(() => {
      const step = {block:'custom_1797162484115',label:'Fuel <A> & "P2"'};
      const events = [
        {ev:'START_ATTEMPT',t:100},
        {...step,ev:'BLOCK_ENTER',t:101},
        {...step,ev:'BLOCK_EXIT',t:103,res:'ok'},
        {...step,ev:'BLOCK_ENTER',t:104},
        {...step,ev:'BLOCK_EXIT',t:114,res:'wait_abort',detail:'P2 0.1 bar | Target >= 0.2 bar'},
        {...step,ev:'ABORT',t:114,reason:'startup_abort'}
      ];
      const root = document.createElement('div');
      root.innerHTML = runTimeline(parseRuns(events)[0]);
      const interrupted = parseRuns([events[0],{ev:'BOOT',t:0},{ev:'NORMAL_SHUTDOWN',t:2}]);
      return {
        rows:Array.from(root.children,row=>row.textContent),
        incomplete:interrupted[0].tEnd,
        continued:stepResult({res:'timeout_continue'}),
        old:logBlockName(step.block)
      };
    });
    assert.equal(review.rows.length,4);
    assert.match(review.rows[1],/Fuel <A> & "P2".*Completed.*2s/);
    assert.match(review.rows[2],/0:04.*Target >= 0.2 bar.*Timed out.*10s/);
    assert.equal(review.incomplete,null);
    assert.match(review.continued,/continued/);
    assert.equal(review.old,'Custom step');
    await page.goto(`${base}/system.html`);
    await page.waitForSelector('#cfg-backup-btn', {state:'attached'});
    await page.locator('#system-backup-restore').evaluate(el => {
      el.open = true;
      for (let parent = el.parentElement; parent; parent = parent.parentElement)
        if (parent.tagName === 'DETAILS') parent.open = true;
    });
    for (const theme of ['carbon','ember','slate','midnight','contrast','daylight']) {
      await page.evaluate(theme => window.OTTheme.apply(theme), theme);
      for (const width of [320,390,768,1200]) {
        await page.setViewportSize({width,height:900});
        const borders = await page.locator('#system-backup-restore').evaluate(el => ({
          header:getComputedStyle(el.querySelector('summary')).borderTopWidth,
          section:getComputedStyle(el.querySelector('.cfg-section')).borderBottomWidth,
          overflow:document.documentElement.scrollWidth > window.innerWidth
        }));
        assert.equal(borders.header, '0px', `${theme}/${width}: duplicate accent strip`);
        assert.equal(borders.section, '0px', `${theme}/${width}: duplicate bottom border`);
        assert.equal(borders.overflow, false, `${theme}/${width}: horizontal overflow`);
      }
    }
    await page.setViewportSize({width:1200,height:900});
    const pendingBackup = page.waitForEvent('download');
    await page.locator('#cfg-backup-btn').click();
    const backup = await pendingBackup;
    await page.route(/\/api\/ecu_config(?:\?|$)/, route => route.request().method() === 'POST'
      ? route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'hardware section rejected',detail:'profile_desc'})})
      : route.continue());
    await page.locator('#cfg-restore-file').setInputFiles(await backup.path());
    await page.locator('#ot-dialog-confirm').click();
    await page.waitForFunction(() => document.querySelector('#cfg-backup-state')?.textContent === 'Error');
    await page.waitForTimeout(3500);
    assert.equal(await text(page, '#cfg-backup-state'), 'Error', 'backup timer erased restore failure');
    assert.match(await text(page, '#cfg-backup-msg'), /63 UTF-8 bytes/);
    assert.equal(await page.locator('#cfg-backup-msg').isVisible(), true);
    assert.deepEqual(pageErrors, []);
    console.log('Cosmetic follow-up audit passed: cluster visibility, System grouping/update placement, rename warning, atomic identity sync, and full-file mismatch guard.');
  } finally {
    await browser.close();
  }
  process.exit(0);
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
