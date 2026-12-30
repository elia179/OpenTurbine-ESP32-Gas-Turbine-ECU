const webRevision = require('./web_revision.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
  // An optional live ECU URL exercises the delivered pages without saving
  // anything: validation cases below only change browser-local editor state.
  const liveBase = process.argv.find(arg => /^https?:/.test(arg));
  if (!liveBase) {
    globalThis.OT_UI_SIM_PORT = 8779;
    await import('./ui_mock_server.mjs');
  }
  const candidates = [
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe'),
    process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft/Edge/Application/msedge.exe')
  ].filter(Boolean);
  const browser = await chromium.launch({headless:true, executablePath:process.argv.includes('--bundled-browser')
    ? undefined : candidates.find(p => fs.existsSync(p))});
  const page = await browser.newPage();
  await page.addInitScript(() => {
    document.addEventListener('ot:config-loaded', () => { window.__warningAuditConfigReady = true; });
  });
  const base = liveBase || 'http://127.0.0.1:8779';
  try {
    if (!liveBase) {
      await page.request.post(base + '/__sim/scenario/full');
      await page.request.post(base + '/__sim/data', {data:{mode:'STANDBY',config_locked:false,dev_mode:false}});
    }
    if (process.argv.includes('--packaged')) await page.route(/\/(?:sequence\.html|app\.js|ui_dialog\.js)(?:\?.*)?$/, route => {
      const file = new URL(route.request().url()).pathname.slice(1);
      return route.fulfill({contentType:file.endsWith('html')?'text/html':'application/javascript',
        body:require('node:zlib').gunzipSync(fs.readFileSync(path.join(__dirname,'../data',file+'.gz')))});
    });
    await page.goto(base + `/sequence.html?v=${webRevision}`);
    await page.waitForFunction(() => typeof loadedCfg !== 'undefined' && Object.keys(loadedCfg).length > 0 && document.body.textContent.includes('No unsaved changes'));
    if (!liveBase) {
      await page.evaluate(async () => {
        stopSequenceTelemetry();
        if (!await window.OTWaitForPageTelemetryIdle(10000)) throw new Error('Sequence telemetry did not become idle');
        const key = 'custom_1797162387081';
        const definition = {
          label:'Wait for fuel pressure', type:'while', timeout_ms:10000, steps:[],
          condition:{sensor:'fuel_press',source:'old_fuel_pressure',exact_input:true,op:'>=',value:0.2}
        };
        hwCfg.custom_blocks ??= {};
        loadedHwCfg.custom_blocks ??= {};
        hwCfg.custom_blocks[key] = loadedHwCfg.custom_blocks[key] = definition;
        customBlocks[key] = buildRuntimeBlockDef(key, definition);
        hwCfg.startup_seq.unshift(key);
        renderFast('startup');
        _applySeqValidation({seq_has_errors:true,seq_issues:[
          {block:key,msg:'Custom while-block sensor is not configured',error:true}
        ]});
      });
      const customWarning = page.locator('#seq-validation-banner > .seq-val-error');
      assert.match(await customWarning.textContent(), /Wait for fuel pressure.*old_fuel_pressure/);
      assert.match(await customWarning.getAttribute('href'), /#step-startup-custom_1797162387081$/);
      await customWarning.click();
      await page.locator('#list-startup [data-block="custom_1797162387081"].deep-link-target').waitFor();
      await page.evaluate(() => {
        const key = 'custom_1797162387081';
        hwCfg.startup_seq.shift();
        delete hwCfg.custom_blocks[key];
        delete loadedHwCfg.custom_blocks[key];
        delete customBlocks[key];
        history.replaceState(null, '', location.pathname + location.search);
        renderFast('startup');
      });
      const cards = await page.evaluate(() => ['ABFlameConfirm','ABStabilize'].map(name => {
        const params = document.createElement('div');
        params.innerHTML = buildParamsHtml(name,0,'ab');
        return {
          editableFields: params.querySelectorAll('.param-input').length,
          summary: BLOCKS[name].condition(),
          links: [...params.querySelectorAll('a.bip-link')].map(link=>link.getAttribute('href')),
        };
      }));
      assert.equal(cards[0].editableFields,0);
      assert.equal(cards[1].editableFields,0);
      assert.equal(cards[0].summary,'Until lit, within 4 s');
      assert.match(cards[1].summary,/^Hold [\d.]+ s/);
      assert.deepEqual(cards[0].links,['/controllers.html#ab-flame-section']);
      assert.deepEqual(cards[1].links,['/controllers.html#cf-ab_sms','/safety.html#cf-ab_smt']);
    }
    const firmware = fs.readFileSync(path.join(__dirname, '../src/main.cpp'), 'utf8');
    const blocks = [...new Set([...firmware.matchAll(/addIssue\("([^"]+)"/g)].map(match => match[1]))];
    const sequenceRoutes = await page.evaluate(blocks => blocks.map(block => ({block, url:sequenceIssueDestination({block,msg:''})})), blocks);
    await page.evaluate(async () => {
      stopSequenceTelemetry();
      // A poll already in flight can otherwise erase the injected warnings.
      const assertTelemetryIdle = await window.OTWaitForPageTelemetryIdle(10000);
      if (!assertTelemetryIdle) throw new Error('Sequence telemetry did not become idle');
      const card=document.querySelector('.block-card');
      const issue={block:card.dataset.block,msg:'Review input',error:true};
      _applySeqValidation({seq_issues:[issue]});
      if(card.dataset.issue!=='error')throw Error('Missing local error');
      _applySeqValidation({seq_issues:[{...issue,error:false}]});
      if(card.dataset.issue!=='warn')throw Error('Missing local warning');
      _applySeqValidation({seq_issues:[]});
      if(document.querySelector('.block-card[data-issue]'))throw Error('Stale warning');
      window.warningFixture = {seq_has_errors:true, seq_issues:[
        {block:'P2 Hard Trip', msg:'P2 hard trip is configured without a P2 sensor', error:true},
        {block:'Oil Safety', msg:'No oil pressure sensor is configured', error:true},
        {block:'StarterSpin', msg:'Review starter configuration', error:false},
        {block:'<img src=x onerror=alert(1)>', msg:'<script>alert(1)</script>', error:true},
        {block:'StarterSpin', msg:'Review starter configuration', error:false},
        {block:'TimedDelay', msg:'Timed light-up does not verify combustion.', error:false}
      ]};
      _applySeqValidation(warningFixture);
    });
    const warnings = page.locator('#seq-validation-banner > .seq-val-error, #seq-validation-banner > .seq-val-warn');
    assert.equal(await warnings.count(),4);
    const notes = page.locator('#seq-validation-banner details');
    const timed = notes.getByRole('link');
    assert.equal(await notes.evaluate(el=>el.open),false);
    if (!liveBase) assert.match(await notes.locator('summary').innerText(),/1 new/);
    await notes.locator('summary').click();
    await page.waitForFunction(()=>document.querySelector('#seq-validation-banner summary')?.textContent==='Setup notes');
    assert.match(await timed.getAttribute('href'),/#step-startup-TimedDelay$/);
    await timed.focus();
    await page.evaluate(()=>_applySeqValidation(structuredClone(warningFixture)));
    assert.ok(await timed.evaluate(el=>document.activeElement===el));
    if (!liveBase) {
      await page.evaluate(() => {
        hwCfg.startup_seq.unshift('TimedDelay','IgniterOn','TimedDelay');
        renderFast('startup');
      });
      await timed.click();
      await page.locator('#list-startup [data-idx="2"].deep-link-target').waitFor();
      await page.evaluate(() => { hwCfg.startup_seq.splice(0,3); renderFast('startup'); });
    }
    await notes.locator('summary').click();
    const trip = warnings.first();
    assert.match(await trip.getAttribute('href'), /^\/safety\.html(?:\?v=\w+)?#cf-sf_p2t$/);
    assert.match(await trip.textContent(), /switch off Fault shutdown/);
    assert.doesNotMatch(await trip.textContent(), /limit to 0/);
    assert.equal(await page.locator('#seq-validation-banner img, #seq-validation-banner script').count(), 0);
    assert.match(await warnings.nth(1).getAttribute('href'), /^\/hardware\.html(?:\?v=\w+)?#hardware-inputs-panel$/);
    assert.match(await page.locator('.seq-val-start-blocked').getAttribute('href'), /#cf-sf_p2t$/);
    await page.evaluate(() => { history.replaceState(null, '', '/sequence.html'); hwCfg.startup_delay_ms=[...(hwCfg.startup_delay_ms||[]),151]; markSequenceDirty(); });
    await warnings.nth(2).click();
    await page.waitForFunction(() => location.hash === '#step-startup-StarterSpin');
    assert.equal(await page.evaluate(() => _seqDirty), true);
    assert.equal(await page.locator('#ot-dialog-cancel').isVisible(), false);
    await page.evaluate(() => markSequenceDirty());
    await trip.click();
    await page.locator('#ot-dialog-cancel').click();
    assert.match(page.url(), /sequence.html/);
    assert.equal(await page.evaluate(() => _seqDirty), true);
    await page.evaluate(() => clearSequenceDirty());
    await trip.focus();
    await page.keyboard.press('Enter');
    await page.waitForURL('**/safety.html*#cf-sf_p2t');
    await page.waitForFunction(() => document.querySelector('#cf-sf_p2t')?.closest('.cfg-field')?.classList.contains('deep-link-target'));
    assert.equal(await page.locator('#cf-sf_p2t').isVisible(), true);
    assert.equal(await page.locator('[data-protection="p2"]').getAttribute('open'), '');
    const inlineRoutes = await page.evaluate(() => Object.entries(INLINE_WARNING_DESTINATIONS).map(([block,url]) => ({block,url})));
    for (const route of [...sequenceRoutes, ...inlineRoutes]) {
      const url = new URL(route.url, route.url.startsWith('#') && route.block.startsWith('warn-') ? base + '/controllers.html' : base + '/sequence.html');
      route.page = url.pathname;
      route.id = url.hash.slice(1);
    }
    const destinations = [...sequenceRoutes, ...inlineRoutes];
    for (const pathname of [...new Set(destinations.map(route => route.page))]) {
      await page.goto(base + pathname + `?v=${webRevision}`);
      const targets = destinations.filter(route => route.page === pathname && route.id);
      for (const target of targets) {
        if (liveBase && target.id === 'cf-ab_mo' &&
            !await page.locator('#cf-ab_mo').count()) {
          console.log('Live profile has no afterburner field; its destination is covered by the full-profile mock audit.');
          continue;
        }
        if (pathname === '/safety.html' && target.id==='oil-pressure-protection') {
          await page.evaluate(hash=>{location.hash=hash;},target.id);
          await page.waitForFunction(()=>document.querySelector('.deep-link-target'));
          continue;
        }
        if (pathname === '/sequence.html' && target.id.startsWith('step-')) {
          await page.evaluate(hash=>{location.hash=hash;},target.id);
          const tab = target.id.startsWith('step-ab-shut-') ? 'afterburner' : target.id.split('-')[1];
          await page.locator('#tab-'+tab).waitFor({state:'visible'});
          continue;
        }
        if (pathname === '/sequence.html' && ['starter-target','starter-assist','oil-arm-min'].includes(target.id)) {
          await page.evaluate(hash => { location.hash = hash; }, target.id);
          await page.locator('#tab-startup').waitFor({state:'visible'});
          continue;
        }
        await page.waitForFunction(id => !!document.getElementById(id), target.id, {timeout:8000})
          .catch(() => { throw new Error(`Missing destination ${target.page}#${target.id} for ${target.block}`); });
      }
    }
    await page.goto(base + `/system.html?v=${webRevision}#system-backup-restore`);
    await page.locator('#cfg-backup-btn').waitFor({state:'visible'});
    await page.goto(base + `/safety.html?v=${webRevision}`);
    // Controls can exist before the asynchronous config/hardware load finishes.
    // Wait for its completion event so loading cannot overwrite this fixture.
    await page.waitForFunction(() => window.__warningAuditConfigReady === true);
    await page.evaluate(() => {
      if (!hasRegistryInput('n1_speed')) throw new Error('N1 warning fixture requires a fitted N1 source');
      openProtection('n1');
    });
    // Use real input events so the draft is page-owned before the first
    // telemetry lock refresh. Bare DOM assignments can be legitimately reset.
    await page.locator('#cf-pb_n1e_on').check();
    await page.locator('#cf-pb_n1e').selectOption('1');
    const pullbackLimit = String(Number(await page.locator('#cf-rpm_limit').inputValue()) + 1000);
    await page.locator('#cf-pb_n1h').fill(pullbackLimit);
    await page.locator('#cf-pb_n1h').press('Tab');
    if (!liveBase) {
      const retained = await page.evaluate(() => {
        isLocked = true;
        applyData({..._lastData, mode:'STANDBY', config_locked:false});
        return {dirty:_cfgDirty, value:document.getElementById('cf-pb_n1h').value};
      });
      assert.equal(retained.dirty, true);
      assert.equal(retained.value, pullbackLimit);
    }
    // The other gradual fuel reductions must also act before their shutdown.
    const late = await page.evaluate(() => {
      const before = {hw:hwCfg, cfg};
      const throttle = {pullback_egt:true, pullback_egt_soft_c:700, pullback_egt_hard_c:750,
        pullback_p1:true, pullback_p1_soft_bar:4, pullback_p1_hard_bar:6, pullback_torque:true, pullback_torque_soft_nm:30, pullback_torque_hard_nm:50};
      const safety = {egt_source:1, p1_trip_enabled:true, p1_trip_bar:5, torque_trip_enabled:false, torque_trip_nm:20};
      hwCfg = {...hwCfg, safety:{...hwCfg.safety, overtemp:true}, channel_registry:{outputs:[], inputs:['tot','p1_pressure','torque']
        .map((purpose, i) => ({id:purpose, name:purpose, purpose, role:purpose, driver:1, pin:32 + i, installed:true}))}};
      const keys = tot_limit => lateFuelReductionWarnings({engine:{tot_limit}, throttle, safety}).map(w => w.key);
      const result = {equal:keys(750), late:keys(740), links:OTValidationLinks(lateFuelReductionWarnings({engine:{tot_limit:740}, throttle, safety}).map(w => w.msg)).map(l => l.target)};
      hwCfg = before.hw;
      return result;
    });
    assert.deepEqual(late, {equal:['warn-p1-pullback-trip'], late:['warn-egt-pullback-trip','warn-p1-pullback-trip'], links:['#cf-pb_egte','#cf-pb_p1e']});
    await page.locator('[data-protection="n1"]').evaluate(card => { card.open = false; });
    const inline = page.locator('[data-warnkey="warn-n1-pullback-trip"]');
    await inline.click();
    await page.locator('#cf-pb_n1e').waitFor({state:'visible'});
    assert.equal(await page.locator('[data-protection="n1"]').getAttribute('open'), '');
    await page.goto(base + `/hardware.html?v=${webRevision}`);
    await page.waitForFunction(() => typeof cfg !== 'undefined' && !!cfg.controls &&
      /Loaded.*no unsaved changes/.test(document.querySelector('#save-msg')?.textContent || ''));
    for (const [purpose,field,label] of [['p1_pressure','p1_trip_bar','P1 pressure'],['p2_pressure','p2_trip_bar','P2 pressure'],['torque','torque_trip_nm','Torque']]) {
      await page.evaluate(({purpose,field}) => {
        settingsCfg.safety ||= {}; settingsCfg.safety[field] = 3;
        const rows = registryRoot().inputs;
        let index = rows.findIndex(row => registryDerivedPurpose('input',row) === purpose);
        if (index < 0) { index = rows.length; rows.push({id:'audit_'+purpose,purpose,role:purpose==='torque'?'torque':'pressure',driver:1,pin:-1}); }
        removeRegistryChannel('input',index);
      }, {purpose,field});
      assert.match(await page.locator('#registry-remove-body').textContent(), new RegExp(label + ' hard trip.*disabled after saving'));
      await page.evaluate(() => closeRegistryRemoveDialog());
    }
    await page.evaluate(() => {
      if (!(Number(cfg.controls.stop_pin) >= 0)) cfg.controls.stop_pin = 14;
      cfg.controls.start_pin = cfg.controls.stop_pin; checkPinConflicts();
    });
    const conflict = page.locator('#pin-conflict-banner a[data-ot-warning-link]').first();
    if (!await conflict.isVisible()) await page.locator('#pin-conflict-banner summary').click();
    await conflict.click();
    await page.waitForFunction(() => location.hash === '#hardware-inputs-panel');
    await page.goto(base + `/index.html?v=${webRevision}`);
    for (const id of ['config-storage-banner','limited-run-banner','surge-warn-banner']) {
      await page.waitForFunction(id => !!document.querySelector(`#${id} a[data-ot-warning-link]`), id);
    }
    console.log(`Warning navigation passed: ${blocks.length} firmware issue labels, ${inlineRoutes.length} inline warning destinations, P2 hidden-field reveal, escaping, keyboard activation, unsaved-change cancellation, GPIO conflicts, nested System restore and Dashboard diagnostics.`);
  } finally { await browser.close(); }
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
