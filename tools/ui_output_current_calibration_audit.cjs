const assert = require('node:assert/strict');
const fs = require('node:fs');
const {gunzipSync} = require('node:zlib');
const {chromium} = require('playwright');

(async () => {
  globalThis.OT_UI_SIM_PORT = 17180;
  await import('./ui_mock_server.mjs');
  const base = 'http://127.0.0.1:17180';
  const browser = await chromium.launch();
  try {
    for (const packed of [false, true]) {
      const page = await browser.newPage();
      await page.addInitScript(() => {
        localStorage.setItem('ot_beta_notice_ack_v1','1');
        localStorage.setItem('ot_theme_onboarded_v1','1');
      });
      if (packed) await page.route(/\/(calibration\.html|sequence\.html|controllers\.html|app\.js|ui_dialog\.js)(?:\?.*)?$/, route => {
        const name = new URL(route.request().url()).pathname.slice(1);
        return route.fulfill({contentType:name.endsWith('.html') ? 'text/html' : 'application/javascript',
          body:gunzipSync(fs.readFileSync(`data/${name}.gz`))});
      });
      await page.request.post(base+'/__sim/reset');
      const hardware = await (await page.request.get(base+'/api/hardware')).json();
      const output = {id:'bench_coolant_relay', name:'Bench relay', purpose:'generic', role:'relay', driver:4,
        installed:true, pin:25, has_current:true, current_pin:34, current_zero_v:1.65,
        current_mv_a:100, current_max_a:30, current_trip_delay_ms:500};
      hardware.channel_registry.outputs.push(output);
      hardware.channel_registry.outputs.push({...output,id:'test_unassigned',current_pin:-1});
      await page.request.patch(base+'/api/hardware',{data:{channel_registry:hardware.channel_registry}});
      const sample = (raw, boot = 4) => page.request.post(base+'/__sim/data',{data:{mode:'STANDBY',boot_count:boot,
        registry_outputs:[{id:output.id,current_raw:raw,current_amps:2.5,current_healthy:true}]}});
      await sample(1900);
      const commands = [];
      page.on('request',request => {
        if (new URL(request.url()).pathname === '/api/command') commands.push(request.postData());
      });
      await page.goto(base+'/calibration.html#output-current-cal-'+output.id);
      const card = page.locator('#output-current-cal-'+output.id);
      await card.waitFor();
      await card.locator('[data-output-current]').filter({hasText:'2.5 A'}).waitFor();
      assert.equal(await page.locator('#output-current-cal-test_unassigned').count(),0);
      await page.waitForFunction(()=>calibrationConnected() && live.mode==='STANDBY');
      await card.getByRole('button',{name:'Capture zero current'}).click();
      await card.locator('output').first().filter({hasText:'1531 mV'}).waitFor();
      await card.getByRole('spinbutton').fill('5');
      await sample(2400,5);
      await card.getByRole('button',{name:'Capture reference'}).click();
      await card.getByRole('status').filter({hasText:'restarted'}).waitFor();
      assert.ok(await card.getByRole('button',{name:'Save calibration'}).isDisabled());
      await sample(1900,5);
      await card.getByRole('button',{name:'Capture zero current'}).click();
      await card.locator('output').first().filter({hasText:'1531 mV'}).waitFor();
      await sample(2400,5);
      await card.getByRole('button',{name:'Capture reference'}).click();
      await card.locator('output').last().filter({hasText:'at 5 A'}).waitFor();
      await card.getByRole('spinbutton').fill('6');
      assert.ok(await card.getByRole('button',{name:'Save calibration'}).isDisabled());
      await card.getByRole('spinbutton').fill('5');
      await card.getByRole('button',{name:'Capture reference'}).click();
      await card.locator('output').last().filter({hasText:'at 5 A'}).waitFor();
      const save = page.waitForRequest(request => request.method()==='PATCH' && new URL(request.url()).pathname==='/api/hardware');
      await card.getByRole('button',{name:'Save calibration'}).click();
      const request = await save;
      assert.equal(new URL(request.url()).searchParams.get('boot_count'),'5');
      const changes = {current_zero_v:1.5311,current_mv_a:80.5861};
      assert.deepEqual(request.postDataJSON(),{channel_registry_calibration:{id:output.id,direction:'output',...changes}});
      await card.getByRole('status').filter({hasText:'Saved'}).waitFor();
      const loaded = await (await page.request.get(base+'/api/hardware')).json();
      assert.deepEqual(loaded.channel_registry.outputs.find(channel=>channel.id===output.id),{...output,...changes});
      const currentSource = '@'+output.id;
      await page.goto(base+'/sequence.html');
      await page.waitForFunction(id => !document.querySelector('main').inert &&
        hwCfg?.channel_registry?.outputs?.some(row => row.id === id),output.id);
      await page.evaluate(id => _buildCondSensorSelect(id),currentSource);
      const sensor = page.locator('#cblk-cond-sensor');
      assert.equal(await sensor.inputValue(),currentSource,'a saved current condition resolves the exact output ID');
      assert.equal(await sensor.locator('option:checked').textContent(),'Bench relay current');
      assert.equal(await sensor.locator('option[value="@test_unassigned"]').count(),0);
      assert.equal(await page.locator('#cblk-cond-unit').textContent(),'(A)');
      await page.evaluate(() => openCustomBlockDialog('startup'));
      await page.locator('#cblk-label').fill('Wait for bench current');
      await page.locator('#cblk-type').selectOption('while');
      await sensor.selectOption(currentSource);
      await page.locator('#cblk-cond-op').selectOption('>');
      await page.locator('#cblk-cond-val').fill('2.5');
      await page.locator('#cblk-confirm-btn').click();
      const condition = await page.evaluate(() =>
        Object.values(hwCfg.custom_blocks).find(block => block.label === 'Wait for bench current').condition);
      assert.equal(condition.source,currentSource);
      assert.equal(condition.value,2.5);
      assert.deepEqual(await page.evaluate(() => validateCustomBlockLimits()),[]);
      const unavailable = await page.evaluate(id => {
        const channel = hwCfg.channel_registry.outputs.find(row => '@'+row.id===id);
        channel.has_current=false;
        try {
          _buildCondSensorSelect(id);
          const field=document.getElementById('cblk-cond-sensor');
          return {id:field.value, text:field.selectedOptions[0].textContent};
        } finally { channel.has_current=true; }
      },currentSource);
      assert.deepEqual(unavailable,{id:currentSource,text:'Missing input: '+currentSource});
      await page.goto(base+'/controllers.html');
      await page.waitForFunction(id => typeof hwCfg !== 'undefined' && hwCfg?.channel_registry && simpleControlInputs().some(row => row.id === id),currentSource);
      assert.deepEqual(await page.evaluate(id=>controllerInputDisplay(id),currentSource),{scale:1,unit:'A'});
      assert.equal(await page.evaluate(()=>simpleControlInputs().some(row=>row.id==='@test_unassigned')),false);
      assert.equal(await page.evaluate(()=>_resolveControllerChannelId('@missing',simpleControlInputs(),'input',80)),'@missing');
      assert.deepEqual(commands,[]);
      await page.close();
    }
    console.log('Generic output current calibration saves without commanding the output, and its stable amp reading is selectable in Sequence and Controllers.');
  } finally {
    await browser.close();
  }
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
