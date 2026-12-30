const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const port = 12200 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
function installedBrowser() {
  const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
  return roots.flatMap(root => [
    path.join(root,'Google','Chrome','Application','chrome.exe'),
    path.join(root,'Microsoft','Edge','Application','msedge.exe')
  ]).find(candidate => fs.existsSync(candidate));
}

(async () => {
  globalThis.OT_UI_SIM_PORT = port;
  globalThis.OT_UI_PACKAGED_ASSETS = process.env.OT_UI_PACKAGED === '1';
  await import('./ui_mock_server.mjs');
  const executablePath = installedBrowser();
  const browser = await chromium.launch({headless:true,...(executablePath ? {executablePath} : {})});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.request.post(`${base}/__sim/data`, {data:{mode:'STANDBY',config_locked:false}});
    await page.goto(`${base}/hardware.html`);
    await page.waitForFunction(() => typeof updateRegistryChannel === 'function' && !_hwLoading && !!cfg);
    const result = await page.evaluate(() => {
      const r = registryRoot();
      r.inputs = [{id:'torque_main',name:'Torque',purpose:'torque',role:'torque',driver:1,
        installed:true,pin:34,min:0,max:4095,analog_mv_per_unit:10}];
      r.bindings = [];
      cfg.sensors ||= {};
      cfg.sensors.n1_rpm = {enabled:false,pin:-1};
      cfg.sensors.n2_rpm = {enabled:false,pin:-1};
      updateRegistryChannel('input',0,'torque_interface',2);
      const torque = r.inputs[0];
      const defaultSource = torque.phase_speed_source;
      updateRegistryChannel('input',0,'phase_pin',35);
      const subcards = registryPhaseTorqueSubcards('input',torque,0);
      const torqueStatus = registryStatus(torque);
      const pickupCountDefault = torque.phase_pulses_per_unit;
      updateRegistryChannel('input',0,'phase_pulses_per_unit',2);
      const mismatch = registryStatus(torque);
      updateRegistryChannel('input',0,'pulses_per_unit',2);
      const matched = registryStatus(torque);
      updateRegistryChannel('input',0,'phase_pulses_per_unit',1);
      updateRegistryChannel('input',0,'pulses_per_unit',1);
      updateRegistryChannel('input',0,'phase_speed_source',1);
      const n1Options = document.createElement('select');
      n1Options.innerHTML = registryPurposeOptions('input','generic',null);
      const n1Blocked = n1Options.querySelector('option[value="n1_speed"]')?.disabled;
      const n2Available = !n1Options.querySelector('option[value="n2_speed"]')?.disabled;
      const n1Mirror = {...cfg.sensors.n1_rpm};
      r.inputs.push({id:'n1_main',name:'N1',purpose:'n1_speed',role:'speed',driver:2,
        installed:true,pin:32,min:0,max:100000,pulses_per_unit:1});
      const conflict = registryStatus(torque);
      r.inputs.pop();
      updateRegistryChannel('input',0,'phase_speed_source',2);
      const n1Cleared = cfg.sensors.n1_rpm.enabled === false;
      const n2Mirror = {...cfg.sensors.n2_rpm};
      updateRegistryChannel('input',0,'phase_speed_source',0);
      const torqueOnly = torque.phase_speed_source === 0 && cfg.sensors.n2_rpm.enabled === false;
      updateRegistryChannel('input',0,'phase_speed_source',3);
      const torqueSpeed = r.inputs.find(row => row.mirror_of === torque.id);
      const torqueSpeedValid = torque.phase_speed_source === 3 && torqueSpeed?.id === 'torque_shaft_speed' &&
        torqueSpeed?.purpose === 'shaft_speed' && torqueSpeed?.role === 'speed' &&
        torqueSpeed?.pin === torque.pin && torqueSpeed?.pulses_per_unit === torque.pulses_per_unit;
      cfg.i2c = {enabled:false};
      cfg._i2c_discovery = {devices:[]};
      const torqueDriverOptions = registryDriverOptions('input', torque.driver, 'torque', 'torque');
      const savedInputs = r.inputs;
      const torquePresets = REGISTRY_INPUT_PRESETS.filter(p => p.purpose === 'torque');
      const torqueIndex = REGISTRY_INPUT_PRESETS.findIndex(p => p.purpose === 'torque');
      const generalIndex = REGISTRY_INPUT_PRESETS.findIndex(p => p.purpose === 'general_torque');
      r.inputs = [];
      cfg.i2c = {enabled:true};
      cfg._i2c_discovery = {devices:[{type:'NAU7802',address:42,present:true},{type:'TLA2528',address:72,present:true}]};
      _registryAddDirection = 'input';
      createRegistryChannelFromPreset(torqueIndex, null);
      const primaryOptions = registryTorqueInterfaceEditor('input',r.inputs[0],0);
      updateRegistryTorqueSensorType(0,'phase');
      updateRegistryChannel('input',0,'phase_speed_source',3);
      updateRegistryTorqueSensorType(0,'nau7802');
      const createdNauTorque = {...r.inputs[0]};
      const staleCompanion = r.inputs.some(row => row.mirror_of === createdNauTorque.id);
      createRegistryChannelFromPreset(generalIndex, null);
      createRegistryChannelFromPreset(generalIndex, null);
      const generalNames = r.inputs.filter(row => row.purpose === 'general_torque').map(row => row.name);
      updateRegistryTorqueSensorType(1,'tla2528');
      const generalTla = {...r.inputs[1]};
      r.inputs = savedInputs;
      cfg.i2c = {enabled:false};
      cfg._i2c_discovery = {devices:[]};
      return {defaultSource,subcards,torqueStatus,pickupCountDefault,mismatch,matched,n1Blocked,n2Available,n1Mirror,
        conflict,n1Cleared,n2Mirror,torqueOnly,torqueSpeedValid,torqueDriverOptions,createdNauTorque,
        torquePresets,primaryOptions,staleCompanion,generalNames,generalTla,
        chip:registryPurposeDefinition('input','chip_detector'),
        pressure:registryPurposeDefinition('input','diff_press_switch'),
        namedPresets:REGISTRY_INPUT_PRESETS.filter(p =>
          ['chip_detector','diff_press_switch'].includes(p.purpose)),
        generalPurpose:registryPurposeDefinition('input','general_torque')};
    });
    assert.equal(result.defaultSource,0,'phase torque must default to torque-only');
    assert.equal(result.torqueStatus.kind,'ok');
    assert.equal(result.pickupCountDefault,1);
    assert.equal(result.mismatch.kind,'error');
    assert.match(result.mismatch.text,/tooth counts differ/i);
    assert.equal(result.matched.kind,'ok');
    assert.match(result.subcards,/Torque pickup pulses per shaft revolution/);
    assert.match(result.subcards,/Reference shaft pickup/);
    assert.match(result.subcards,/Torque phase pickup/);
    assert.match(result.subcards,/N1 speed/);
    assert.match(result.subcards,/N2 speed/);
    assert.match(result.subcards,/Torque shaft speed/);
    assert.equal(result.n1Blocked,true);
    assert.equal(result.n2Available,true);
    assert.deepEqual(result.n1Mirror,{enabled:true,pin:34,ppr:1});
    assert.equal(result.conflict.kind,'error');
    assert.match(result.conflict.text,/already has a speed sensor/);
    assert.equal(result.n1Cleared,true);
    assert.deepEqual(result.n2Mirror,{enabled:true,pin:34,ppr:1});
    assert.equal(result.torqueOnly,true);
    assert.equal(result.torqueSpeedValid,true);
    assert.match(result.torqueDriverOptions,/NAU7802 load cell — enable I2C bus/);
    assert.match(result.torqueDriverOptions,/value="10" disabled/);
    assert.equal(result.torquePresets.length,1,'one primary Torque add card');
    assert.match(result.primaryOptions,/NAU7802 I2C load cell/);
    assert.match(result.primaryOptions,/TLA2528 analog input/);
    assert.match(result.primaryOptions,/Shaft torsion by phase difference/);
    assert.equal(result.staleCompanion,false,'switching away from phase must remove its virtual speed');
    assert.deepEqual({driver:result.createdNauTorque.driver,address:result.createdNauTorque.i2c_address,
      channel:result.createdNauTorque.device_channel,gain:result.createdNauTorque.loadcell_gain,
      rate:result.createdNauTorque.loadcell_rate_sps,lever:result.createdNauTorque.lever_arm_m},
      {driver:10,address:42,channel:0,gain:128,rate:80,lever:1});
    assert.deepEqual(result.generalNames,['Torque Sensor','Torque Sensor 2']);
    assert.equal(result.generalTla.driver,9);
    assert.equal(result.generalPurpose?.role,'torque');
    for (const named of [result.chip,result.pressure]) {
      assert.equal(named.role,'digital_switch');
      assert.deepEqual(named.drivers,[0,1,8,9]);
    }
    assert.equal(result.namedPresets.length,2);
    assert.ok(result.namedPresets.every(p => p.role === 'digital_switch' &&
      !p.force_safe_on_fault && !p.min_run_demand));
    await page.evaluate(() => {
      _registryEditOpen.add(registryEditKey('input',0));
      renderRegistryInventory();
    });
    for (const width of [390,1366]) {
      await page.setViewportSize({width,height:844});
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 24,`phase torque editor overflows ${width}px viewport by ${overflow}px`);
      await page.locator('#registry-inputs').screenshot({
        path:path.join(__dirname,'..','artifacts',`phase_torque_${width}.png`)
      });
    }
    const n1Toggle = page.locator('label.hw-toggle:has-text("N1 speed") input').first();
    const n2Toggle = page.locator('label.hw-toggle:has-text("N2 speed") input').first();
    const torqueShaftToggle = page.locator('label.hw-toggle:has-text("Torque shaft speed") input').first();
    await n1Toggle.click();
    assert.equal(await n1Toggle.isChecked(),true);
    await n2Toggle.click();
    assert.equal(await n1Toggle.isChecked(),false,'N1 must visibly clear when N2 is selected');
    assert.equal(await n2Toggle.isChecked(),true);
    await n2Toggle.click();
    assert.equal(await n1Toggle.isChecked(),false);
    assert.equal(await n2Toggle.isChecked(),false);
    await torqueShaftToggle.click();
    assert.equal(await torqueShaftToggle.isChecked(),true);
    assert.equal(await n1Toggle.isChecked(),false);
    assert.equal(await n2Toggle.isChecked(),false);
    const selectable = {id:'torque_shaft_speed',name:'Torque Shaft Speed',purpose:'shaft_speed',
      role:'speed',driver:2,installed:true,pin:34,pulses_per_unit:1,mirror_of:'torque_main'};
    await page.goto(`${base}/controllers.html`);
    await page.waitForFunction(() => typeof simpleControlInputs === 'function' && !!hwCfg?.channel_registry);
    const controllerInputs = await page.evaluate(input => {
      hwCfg.channel_registry = {inputs:[input],outputs:[]};
      return simpleControlInputs().map(row => row.id);
    }, selectable);
    assert.ok(controllerInputs.includes('torque_shaft_speed'));
    const controllerPhaseInputs = await page.evaluate(() => [0,1,2,3].map(route => {
      hwCfg.channel_registry.inputs = [{id:'torque_main',purpose:'torque',driver:2,torque_interface:2,
        phase_speed_source:route, pin:32, phase_pin:33}];
      const purpose = route === 1 ? 'n1_speed' : 'n2_speed';
      return {custom:simpleControlInputs().map(row => row.id), named:controllerInputs(purpose).map(row => row.id)};
    }));
    assert.deepEqual(controllerPhaseInputs,[
      {custom:['torque_main'],named:[]},
      {custom:['torque_main','n1_rpm'],named:['n1_rpm']},
      {custom:['torque_main','n2_rpm'],named:['n2_rpm']},
      {custom:['torque_main'],named:[]}
    ]);
    await page.goto(`${base}/sequence.html`);
    await page.waitForFunction(() => typeof getEnabledSensors === 'function' && !_seqLoading);
    const sequenceInputs = await page.evaluate(input => {
      hwCfg.channel_registry = {inputs:[input],outputs:[]};
      return getEnabledSensors().map(row => row.source || row.key);
    }, selectable);
    assert.ok(sequenceInputs.includes('torque_shaft_speed'));
    const sequencePhaseInputs = await page.evaluate(() => [0,1,2,3].map(route => {
      hwCfg.channel_registry.inputs = [{id:'torque_main',purpose:'torque',driver:2,torque_interface:2,
        phase_speed_source:route, pin:32, phase_pin:33}];
      return {
        fitted:['n1_rpm','n2_rpm'].filter(sensorEnabled),
        choices:getEnabledSensors().filter(row => row.unit === 'rpm').map(row => row.source)
      };
    }));
    assert.deepEqual(sequencePhaseInputs,[
      {fitted:[],choices:[]},
      {fitted:['n1_rpm'],choices:['n1_rpm']},
      {fitted:['n2_rpm'],choices:['n2_rpm']},
      {fitted:[],choices:[]}
    ]);
    await page.goto(`${base}/`);
    await page.waitForFunction(() => typeof applyData === 'function' && _dashboardSnapshotReady);
    const dashboard = await page.evaluate(() => {
      applyData({has_torque:true,torque:42.5,torque_healthy:true,turbo_power_w:13352,
        registry_inputs:[
          {id:'torque_main',name:'Torque',purpose:'torque',role:'torque',healthy:true,value:42.5,phase_speed_source:3},
          {id:'torque_shaft_speed',name:'Torque Shaft Speed',purpose:'shaft_speed',role:'speed',healthy:true,value:3000,mirror_of:'torque_main'}
        ]});
      return {
        speed:document.getElementById('torque-speed')?.textContent,
        speedVisible:document.getElementById('torque-speed-row')?.style.display !== 'none',
        power:document.getElementById('turbo-power')?.textContent,
        powerVisible:document.getElementById('torque-power-row')?.style.display !== 'none',
        duplicate:!!document.querySelector('[data-registry-input-id="torque_shaft_speed"]')
      };
    });
    assert.deepEqual(dashboard,{speed:'3,000',speedVisible:true,power:'13.35',powerVisible:true,duplicate:false});
    const unavailable = await page.evaluate(() => {
      applyData({has_torque:true,torque:42.5,torque_healthy:true,turbo_power_w:0,
        has_governor:true,n2:12000,n2_healthy:false,
        registry_inputs:[
          {id:'torque_main',purpose:'torque',healthy:true,value:42.5,phase_speed_source:3},
          {id:'torque_shaft_speed',purpose:'shaft_speed',healthy:false,value:3000,mirror_of:'torque_main'}
        ]});
      return ['torque-speed','turbo-power','gov-n2-actual'].map(id=>document.getElementById(id).textContent);
    });
    assert.deepEqual(unavailable,['N/A','N/A','N/A']);
    const unavailableForce = await page.evaluate(() => {
      applyData({has_torque:true,torque:0,torque_healthy:false,has_thrust:true,thrust:0,thrust_healthy:false});
      return ['torque','thrust'].map(id=>document.getElementById(id).textContent);
    });
    assert.deepEqual(unavailableForce,['N/A','N/A']);
    const torqueOnlyDashboard = await page.evaluate(() => {
      applyData({has_torque:true,torque:12,torque_healthy:true,turbo_power_w:0,
        registry_inputs:[
          {id:'torque_main',name:'Torque',purpose:'torque',role:'torque',healthy:true,value:12,phase_speed_source:0}
        ]});
      return {
        speedVisible:document.getElementById('torque-speed-row')?.style.display !== 'none',
        powerVisible:document.getElementById('torque-power-row')?.style.display !== 'none'
      };
    });
    assert.deepEqual(torqueOnlyDashboard,{speedVisible:false,powerVisible:false},
      'compact numeric zero must not expose speed/power for a torque-only phase sensor');
    await page.goto(`${base}/calibration.html`);
    await page.waitForFunction(() => typeof capturePhaseTorqueZero === 'function' && !!cfg && calibrationConnected());
    const readings = await page.evaluate(() => {
      cfg.hardware ||= {};
      cfg.hardware.channel_registry = {inputs:[{id:'torque_main',purpose:'torque',driver:2,pin:34,phase_pin:35,torque_interface:2}]};
      const frame = {has_torque:true,has_thrust:true,torque_raw:3000000,torque_phase_rpm:0};
      const labels = () => ['cal-torque','cal-torque-raw','cal-thrust'].map(id=>document.getElementById(id).textContent);
      window.applyData({...frame,torque:0,torque_healthy:false,thrust:0,thrust_healthy:false});
      const unavailable = labels();
      window.applyData({...frame,torque:0,torque_healthy:true,torque_phase_rpm:500,thrust:0,thrust_healthy:true});
      return {unavailable,zero:labels()};
    });
    assert.deepEqual(readings.unavailable,['N/A','N/A','N/A']);
    assert.deepEqual(readings.zero,['0.0 Nm','3.0000°','0.0 N']);
    const calibration = await page.evaluate(() => {
      const channel = {id:'torque_main',purpose:'torque',torque_interface:2,
        pulses_per_unit:2,phase_zero_deg:0,phase_deg_per_nm:1};
      cfg.hardware ||= {};
      cfg.hardware.channel_registry = {inputs:[channel]};
      const patches = [];
      patchHardware = (patch,onOk) => { patches.push(patch); onOk(); };
      live = {torque_healthy:true,torque_phase_rpm:0,torque_raw:3000000};
      capturePhaseTorqueZero();
      const stoppedPatches = patches.length;
      live.torque_phase_rpm = 600;
      calibrationFrameAt = -Infinity;
      capturePhaseTorqueZero();
      const stalePatches = patches.length;
      calibrationFrameAt = performance.now();
      capturePhaseTorqueZero();
      live.torque_raw = 5000000;
      document.getElementById('torque-phase-known').value = '50';
      savePhaseTorqueKnown();
      return {patches,stoppedPatches,stalePatches,zero:channel.phase_zero_deg,sensitivity:channel.phase_deg_per_nm};
    });
    assert.equal(calibration.zero,3);
    assert.equal(calibration.stoppedPatches,0);
    assert.equal(calibration.stalePatches,0);
    assert.equal(calibration.sensitivity,0.04);
    assert.deepEqual(calibration.patches.map(p => p.channel_registry_calibration),[
      {id:'torque_main',phase_zero_deg:3},
      {id:'torque_main',phase_deg_per_nm:0.04}
    ]);
    const runningCalibration = await page.evaluate(() => {
      const channel = cfg.hardware.channel_registry.inputs[0];
      channel.phase_zero_deg = 0; channel.phase_deg_per_nm = 1;
      const patches = [];
      patchHardware = (patch,onOk) => { patches.push(patch); onOk(); };
      live = {mode:'RUNNING',torque_healthy:true,torque_phase_rpm:600,torque_raw:3000000};
      calibrationFrameAt = performance.now();
      capturePhaseTorqueZero();
      live.torque_raw = 5000000;
      document.getElementById('torque-phase-known').value = '50';
      savePhaseTorqueKnown();
      const duringRun = patches.length;
      const pending = pendingPhaseTorqueCalibration();
      savePendingPhaseTorqueCalibration();
      const stillRunning = patches.length;
      live.mode = 'STANDBY';
      savePendingPhaseTorqueCalibration();
      return {duringRun,stillRunning,pending,patches,zero:channel.phase_zero_deg,
        sensitivity:channel.phase_deg_per_nm,cleared:!pendingPhaseTorqueCalibration()};
    });
    assert.equal(runningCalibration.duringRun,0);
    assert.equal(runningCalibration.stillRunning,0);
    assert.equal(runningCalibration.pending.zero_deg,3);
    assert.equal(runningCalibration.pending.deg_per_nm,0.04);
    assert.deepEqual(runningCalibration.patches.map(p => p.channel_registry_calibration),[
      {id:'torque_main',phase_zero_deg:3,phase_deg_per_nm:0.04}
    ]);
    assert.equal(runningCalibration.zero,3);
    assert.equal(runningCalibration.sensitivity,0.04);
    assert.equal(runningCalibration.cleared,true);
    const mixedStateCalibration = await page.evaluate(() => {
      const channel = cfg.hardware.channel_registry.inputs[0];
      channel.phase_zero_deg = 0;
      const patches = [];
      patchHardware = (patch,onOk) => { patches.push(patch.channel_registry_calibration); onOk(); };
      live = {mode:'RUNNING',torque_healthy:true,torque_phase_rpm:600,torque_raw:3000000};
      calibrationFrameAt = performance.now();
      capturePhaseTorqueZero();
      channel.phase_speed_source = 1;
      const afterSourceChange = pendingPhaseTorqueCalibration();
      channel.phase_speed_source = 0;
      live.mode = 'STANDBY';
      live.torque_raw = 5000000;
      document.getElementById('torque-phase-known').value = '50';
      savePhaseTorqueKnown();
      return {patches,afterSourceChange,pending:pendingPhaseTorqueCalibration()};
    });
    assert.deepEqual(mixedStateCalibration,{
      patches:[{id:'torque_main',phase_zero_deg:3,phase_deg_per_nm:0.04}],
      afterSourceChange:null,pending:null
    });
    const loadCell = await page.evaluate(async () => {
      const patches = [];
      patchHardware = (patch,onOk) => { patches.push(patch); onOk(); };
      document.getElementById('conn').className = 'conn-dot connected';
      calibrationFrameAt = performance.now();
      calibrationFrameBoot = 4;
      const channel = {id:'torque_bridge',driver:10,lever_arm_m:1};
      renderLoadCellWizard('torque',channel);
      live = {torque_healthy:false,torque_raw:100};
      captureLoadCellZero('torque');
      const faultZero = _loadCellCal.torque.zero;
      live = {torque_healthy:true,torque_raw:null};
      captureLoadCellZero('torque');
      const nullZero = _loadCellCal.torque.zero;
      live.torque_raw = 100;
      document.getElementById('conn').className = 'conn-dot disconnected';
      captureLoadCellZero('torque');
      const disconnectedZero = _loadCellCal.torque.zero;
      document.getElementById('conn').className = 'conn-dot connected';
      captureLoadCellZero('torque');
      document.getElementById('torque-lc-known').value = '20';
      live.torque_raw = 200; live.torque_healthy = false;
      await saveLoadCellKnown('torque');
      const faultSaves = patches.length;
      live.torque_healthy = true;
      await saveLoadCellKnown('torque');
      live.torque_raw = -100;
      captureLoadCellZero('torque');
      renderLoadCellWizard('torque',{...channel,id:'replacement'});
      const replacementZero = _loadCellCal.torque.zero;
      captureLoadCellZero('torque');
      renderLoadCellWizard('torque',null);
      return {faultZero,nullZero,disconnectedZero,faultSaves,patches,replacementZero,
        removedZero:_loadCellCal.torque.zero};
    });
    assert.deepEqual(loadCell,{faultZero:null,nullZero:null,disconnectedZero:null,faultSaves:0,
      patches:[{channel_registry_calibration:{id:'torque_bridge',loadcell_zero:100,
        loadcell_n_per_count:0.2,lever_arm_m:1,
        _capture:{ecu_id:'0123456789ab',boot_count:4}}}],replacementZero:null,removedZero:null});
    const adcCapture = await page.evaluate(async () => {
      cfg.hardware.channel_registry.inputs = [
        {id:'switch_live',driver:1,role:'digital_switch',installed:true},
        {id:'switch_absent',driver:1,role:'digital_switch',installed:false}
      ];
      renderAdcSwitchCalibration();
      const cards = adcSwitchCards().map(c => c.id);
      const box = document.querySelector('[data-channel-id="switch_live"]');
      const button = box.querySelector('button');
      const frames = [null, {healthy:true,raw:null}, {raw:0},
        {healthy:false,raw:1000}, {healthy:true,raw:4096}, {healthy:true,raw:-1},
        {healthy:true,raw:1.5}, {healthy:true,raw:1200}];
      let index = 0;
      nextCalibrationFrame = async () => {
        await new Promise(resolve => setTimeout(resolve,40));
        // These injected frames model a connected stream; background page
        // heartbeat timing must not disconnect the controlled fixture.
        document.getElementById('conn').className = 'conn-dot connected';
        // Exercise every invalid frame, then keep healthy samples flowing.
        // Cycling seven invalid frames for each valid one made the four-sample
        // assertion depend on near-perfect 40 ms scheduling on the host.
        const sample = frames[Math.min(index++, frames.length - 1)];
        return {registry_inputs:sample ? [{id:'switch_live',...sample}] : []};
      };
      const samples = await sampleAdcSwitchRaw('switch_live');
      updateAdcSwitchLive({registry_inputs:[{id:'switch_live',healthy:true,raw:null}]});
      const missing = box.querySelector('[data-adc-live]').textContent;
      nextCalibrationFrame = async () => { throw new Error('test connection loss'); };
      await captureAdcSwitchState('switch_live',false,button);
      return {cards,samples,missing,disabled:button.disabled,
        status:box.querySelector('[data-adc-status]').textContent};
    });
    assert.deepEqual(adcCapture.cards,['switch_live']);
    assert.ok(adcCapture.samples.length >= 4);
    assert.ok(adcCapture.samples.every(raw => raw === 1200));
    assert.equal(adcCapture.missing,'unavailable');
    assert.equal(adcCapture.disabled,false);
    assert.equal(adcCapture.status,'Capture failed: test connection loss');
    const rawGuards = await page.evaluate(() => {
      document.getElementById('conn').className = 'conn-dot connected';
      live = {p1_raw:100,torque_healthy:true,torque_phase_rpm:600,torque_raw:null};
      const valid = liveAdcRaw('p1_raw');
      const missingText = adcMvText(null);
      const missingPhase = livePhaseTorqueDegrees();
      live.p1_raw = null; const missing = Number.isNaN(liveAdcRaw('p1_raw'));
      live.p1_raw = 4096; const outside = Number.isNaN(liveAdcRaw('p1_raw'));
      live.p1_raw = 100;
      document.getElementById('conn').className = 'conn-dot disconnected';
      return {valid,missingText,missingPhase,missing,outside,
        disconnected:Number.isNaN(liveAdcRaw('p1_raw'))};
    });
    assert.deepEqual(rawGuards,{valid:100,missingText:'—',missingPhase:null,
      missing:true,outside:true,disconnected:true});
    const calibrationHealth = await page.evaluate(() => {
      applyData({mode:'STANDBY',has_torque:true,torque:12,torque_raw:null,torque_healthy:false,
        has_thrust:true,thrust:10,thrust_raw:500,thrust_healthy:false});
      const fault = document.getElementById('bar-torque').classList.contains('fault');
      const torqueFault = document.getElementById('torque-h-cal').className;
      const thrustFault = document.getElementById('thrust-h-cal').className;
      applyData({has_torque:true,torque:12,torque_raw:500,torque_healthy:true,
        has_thrust:true,thrust:10,thrust_raw:500,thrust_healthy:true});
      return {fault,torqueFault,thrustFault,
        recovered:!document.getElementById('bar-torque').classList.contains('fault'),
        torqueHealthy:document.getElementById('torque-h-cal').className,
        thrustHealthy:document.getElementById('thrust-h-cal').className};
    });
    assert.equal(calibrationHealth.fault,true);
    assert.equal(calibrationHealth.recovered,true);
    assert.notEqual(calibrationHealth.torqueFault,calibrationHealth.torqueHealthy);
    assert.notEqual(calibrationHealth.thrustFault,calibrationHealth.thrustHealthy);
    const receiverCapture = await page.evaluate(async () => {
      document.getElementById('conn').className = 'conn-dot connected';
      const pulseWidths = [null,0,499,2501,1000,1500];
      let index = 0;
      nextCalibrationFrame = async () => {
        await new Promise(resolve => setTimeout(resolve,20));
        document.getElementById('conn').className = 'conn-dot connected';
        const raw = pulseWidths[Math.min(index++, pulseWidths.length - 1)];
        return {throttle_input_us:raw,rc_throttle_valid:raw !== 1000};
      };
      const pulse = await _captureInputAverage('throttle_input_us');
      nextCalibrationFrame = async () => {
        await new Promise(resolve => setTimeout(resolve,20));
        document.getElementById('conn').className = 'conn-dot connected';
        return {throttle_input_us:1000,rc_throttle_valid:false,throttle_input_raw:0};
      };
      let missing = '';
      try { await _captureInputAverage('throttle_input_us'); } catch (error) { missing = error.message; }
      let idleMissing = '';
      nextCalibrationFrame = async () => {
        await new Promise(resolve => setTimeout(resolve,20));
        document.getElementById('conn').className = 'conn-dot connected';
        return {idle_input_us:1200,rc_idle_valid:false,throttle_input_raw:0};
      };
      try { await _captureInputAverage('idle_input_us'); } catch (error) { idleMissing = error.message; }
      const adcZero = await _captureInputAverage('throttle_input_raw');
      return {pulse,missing,idleMissing,adcZero};
    });
    assert.equal(receiverCapture.pulse,1500);
    assert.equal(receiverCapture.adcZero,0);
    assert.match(receiverCapture.missing,/Too few valid input samples/);
    assert.match(receiverCapture.idleMissing,/Too few valid input samples/);
    assert.deepEqual(errors,[]);
    console.log('Phase torque UI audit passed: subcards, explicit speed toggles, one-source conflicts, calibration, ordinary named switches and narrow/desktop layout.');
  } finally {
    await browser.close();
  }
  process.exit(0);
})().catch(error => { console.error(error.stack || error); process.exit(1); });
