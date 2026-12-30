const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const browsers = require('playwright');
const browserName = process.env.OT_UI_BROWSER || 'chromium';
const port = 12400 + Math.floor(Math.random()*400);
const base = `http://127.0.0.1:${port}`;
const roots = [process.env.PROGRAMFILES,process.env['PROGRAMFILES(X86)'],process.env.LOCALAPPDATA].filter(Boolean);
const executablePath = roots.flatMap(root=>[
  path.join(root,'Google','Chrome','Application','chrome.exe'),
  path.join(root,'Microsoft','Edge','Application','msedge.exe')
]).find(file=>fs.existsSync(file));
const close = (a,b)=>assert.ok(Math.abs(a-b)<1e-8*Math.max(1,Math.abs(b)),`${a} != ${b}`);
(async()=>{
  globalThis.OT_UI_SIM_PORT=port;
  globalThis.OT_UI_PACKAGED_ASSETS=process.env.OT_UI_PACKAGED==='1';
  await import('./ui_mock_server.mjs');
  const browser=await browsers[browserName].launch({headless:true,
    ...(browserName==='chromium' && executablePath?{executablePath}:{})});
  try {
    const page=await browser.newPage();
    const errors=[],alerts=[];
    page.on('pageerror',error=>errors.push({url:page.url(),message:error.message,stack:error.stack}));
    page.on('dialog',async dialog=>{alerts.push(dialog.message());await dialog.dismiss();});
    const drainPolling = () => page.evaluate(async () => {
      if(typeof _telemetryPauseDepth !== 'undefined') _telemetryPauseDepth++;
      window.dispatchEvent(new Event('ot:navigation-prepare'));
      const idle=await Promise.all([window.OTWaitForTelemetryIdle?.(4000),window.OTWaitForPageTelemetryIdle?.(4000)]);
      if(idle.includes(false)) throw new Error('Pending telemetry before calibration navigation');
    });
    const open = async route => { await drainPolling(); await page.goto(base+route); };
    const reload = async () => { await drainPolling(); await page.reload(); };
    const state=async()=> (await page.request.get(base+'/__sim/state')).json();
    let externalAdcId;
    const forceSample=(kind,raw,healthy)=>({
      [kind+'_raw']:raw,[kind+'_healthy']:healthy,[kind]:0,
      ...(externalAdcId?{registry_inputs:[{id:externalAdcId,raw,healthy,raw_fresh:true}]}:{})
    });
    const stimulus=async(kind,raw,healthy=true)=>{
      assert.ok((await page.request.post(base+'/__sim/data',{data:forceSample(kind,raw,healthy)})).ok());
      await page.waitForFunction(({kind,raw,healthy})=>live[kind+'_raw']===raw && live[kind+'_healthy']===healthy,{kind,raw,healthy});
    };
    const setup=async(channel,kind,raw,healthy=true)=>{
      await drainPolling();
      externalAdcId=channel.driver===9?channel.id:null;
      await page.request.post(base+'/__sim/reset');
      await page.request.post(base+'/__sim/data',{data:{mode:'STANDBY'}});
      assert.ok((await page.request.patch(base+'/api/hardware',{data:{channel_registry:{inputs:[channel],outputs:[],bindings:[]}}})).ok());
      await page.request.post(base+'/__sim/data',{data:forceSample(kind,raw,healthy)});
      await open('/calibration.html');
      await page.waitForFunction(({kind,raw})=>typeof cfg!=='undefined' && calibrationConnected() && live[kind+'_raw']===raw && !!_loadCellCal[kind].mode,{kind,raw});
      await page.locator('#'+kind+'-loadcell-wizard').waitFor({state:'visible'});
    };
    const capture=async kind=>page.locator('#'+kind+'-loadcell-wizard button',{hasText:'Capture zero'}).click();
    const save=async(kind,known,unit,arm)=>{
      await page.locator('#'+kind+'-lc-known').fill(String(known));
      await page.locator('#'+kind+'-lc-unit').selectOption(unit);
      if(arm!==undefined) await page.locator('#'+kind+'-lc-arm').fill(String(arm));
      await page.locator('#'+kind+'-loadcell-wizard button',{hasText:'Capture known load'}).click();
    };
    const saved=async kind=>page.waitForFunction(kind=>document.getElementById(kind+'-lc-status').textContent.startsWith('Saved:'),kind);
    const hx={id:'torque_main',name:'Torque',purpose:'torque',role:'torque',driver:1,
      installed:true,pin:34,torque_interface:1,hx711_clk:25,hx711_zero:0,hx711_scale:1,min:0,max:4095};
    await setup(hx,'torque',10000);
    assert.match(await page.locator('#torque-loadcell-wizard').textContent(),/HX711/);
    assert.equal(await page.locator('#torque-adc-wizard').isVisible(),false);
    await capture('torque');
    await stimulus('torque',10000,false);
    await capture('torque');
    assert.match(await page.locator('#torque-lc-status').textContent(),/Capture failed/);
    assert.equal(await page.evaluate(()=>_loadCellCal.torque.zero),null);
    await page.locator('#ot-dialog-confirm').click();
    await stimulus('torque',10000);
    await capture('torque');
    await stimulus('torque',210000);
    await save('torque',5,'kg'); // arm is required; no accidental default 1 m.
    assert.equal((await state()).hardware.channel_registry.inputs[0].hx711_scale,1);
    assert.match(await page.locator('#ot-dialog-message').textContent(),/lever arm/);
    await page.locator('#ot-dialog-confirm').click();
    await stimulus('torque',10000);
    await save('torque',5,'kg',0.2);
    assert.match(await page.locator('#ot-dialog-message').textContent(),/No changed live sensor reading/);
    await page.locator('#ot-dialog-confirm').click();
    assert.equal((await state()).hardware.channel_registry.inputs[0].hx711_scale,1);
    await stimulus('torque',210000,false);
    await save('torque',5,'kg',0.2);
    assert.equal((await state()).hardware.channel_registry.inputs[0].hx711_scale,1);
    await page.locator('#ot-dialog-confirm').click();
    await stimulus('torque',210000);
    await page.evaluate(()=>OTSetup.mark('tools'));
    await save('torque',5,'kg',0.2); await saved('torque');
    const calibrationProgress=await page.evaluate(()=>OTSetup.state());
    assert.ok(calibrationProgress.calibration,'saving a hardware-only calibration records setup progress');
    assert.equal(calibrationProgress.tools,undefined,'changing calibration clears the previous tool test mark');
    let channel=(await state()).hardware.channel_registry.inputs[0];
    assert.equal(channel.hx711_zero,10000);close(channel.hx711_scale,5*9.80665*0.2/200000);
    assert.equal(channel.loadcell_n_per_count,undefined);
    const toolMarkAfterNoOp=await page.evaluate(async () => {
      OTSetup.mark('tools');
      await patchHardware({}, () => {});
      return OTSetup.state().tools;
    });
    assert.ok(toolMarkAfterNoOp,'saving an unchanged calibration preserves the last tool test mark');
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    const screenshotSuffix = browserName==='chromium' ? '' : '-'+browserName;
    await page.screenshot({path:`artifacts/force-calibration-hx-mobile${screenshotSuffix}.png`,fullPage:true});
    await page.locator('#torque-loadcell-wizard').screenshot({path:`artifacts/force-calibration-hx-wizard-mobile${screenshotSuffix}.png`});
    await reload();
    await page.waitForFunction(()=>cfg?.hardware?.channel_registry?.inputs[0]?.hx711_zero===10000);
    assert.equal(await page.evaluate(()=>_loadCellCal.torque.zero),null);
    const thrustHx={...hx,id:'thrust_main',name:'Thrust',purpose:'thrust',role:'thrust'};
    await setup(thrustHx,'thrust',60000);
    assert.match(await page.locator('#thrust-loadcell-wizard').textContent(),/HX711/);
    assert.equal(await page.locator('#thrust-lc-arm').count(),0);
    await capture('thrust');await stimulus('thrust',260000);
    await save('thrust',200,'N');await saved('thrust');
    channel=(await state()).hardware.channel_registry.inputs[0];
    assert.equal(channel.hx711_zero,60000);close(channel.hx711_scale,.001);
    assert.match(await page.locator('#thrust-lc-status').textContent(),/N\/count/);
    for(const force of [0,50,100,200,300])close((60000+force*1000-channel.hx711_zero)*channel.hx711_scale,force);
    const analog={id:'thrust_main',name:'Thrust',purpose:'thrust',role:'thrust',driver:1,
      installed:true,pin:35,min:0,max:4095,analog_zero_mv:0,analog_mv_per_unit:10};
    await setup(analog,'thrust',500,false); // Raw capture can repair incorrect existing scaling.
    assert.match(await page.locator('#thrust-loadcell-wizard').textContent(),/Analog/);
    await capture('thrust'); await stimulus('thrust',1500,false);
    await save('thrust',10,'N'); await saved('thrust');
    channel=(await state()).hardware.channel_registry.inputs[0];
    assert.deepEqual(channel.calibration_points,[{raw:0,value:-5},{raw:4095,value:35.95}]);
    // The stored full-ADC line handles loads above the known calibration point.
    const evaluate=raw=>channel.calibration_points[0].value+raw/4095*(channel.calibration_points[1].value-channel.calibration_points[0].value);
    close(evaluate(500),0);close(evaluate(1500),10);close(evaluate(2500),20);
    await reload();
    await page.waitForFunction(()=>cfg?.hardware?.channel_registry?.inputs[0]?.calibration_points?.length===2);
    assert.equal(await page.evaluate(()=>_loadCellCal.thrust.zero),null);
    const tla={...analog,driver:9,pin:-1,i2c_address:16,device_channel:2,i2c_reference_mv:5000};
    await setup(tla,'thrust',3000,false);
    await capture('thrust');
    assert.match(await page.locator('#thrust-lc-status').textContent(),/3663 mV/);
    await stimulus('thrust',2000,false);
    await save('thrust',2,'kg');await saved('thrust');
    channel=(await state()).hardware.channel_registry.inputs[0];
    close(channel.calibration_points[0].value,3*2*9.80665);
    close(channel.calibration_points[1].value,(4095-3000)*(-2*9.80665/1000));
    assert.equal(channel.i2c_reference_mv,5000);
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    const nau={id:'thrust_main',name:'Thrust',purpose:'thrust',role:'thrust',driver:10,
      installed:true,pin:-1,i2c_address:42,device_channel:0,loadcell_zero:0,loadcell_n_per_count:1};
    await setup(nau,'thrust',1000);await capture('thrust');await stimulus('thrust',500);
    await save('thrust',1,'lbf');await saved('thrust');
    channel=(await state()).hardware.channel_registry.inputs[0];
    assert.equal(channel.loadcell_zero,1000);close(channel.loadcell_n_per_count,-4.4482216153/500);
    assert.equal(channel.calibration_points,undefined);
    for (const sensor of [analog,tla,nau,thrustHx]) {
      const curve = sensor===analog || sensor===tla;
      const sign = sensor===tla || sensor===nau ? -1 : 1;
      const sample=i=>2000+sign*300*i;
      await setup(sensor,'thrust',sample(0));
      await capture('thrust');
      for(let i=1;i<=4;i++) {
        await stimulus('thrust',sample(i));
        await page.fill('#thrust-lc-known',String(i*10));
        await page.getByText('Add intermediate load',{exact:true}).click();
        assert.equal(await page.evaluate(()=>_loadCellCal.thrust.points.length),i);
      }
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await stimulus('thrust',sample(3));
      await save('thrust',55,'N');
      await page.locator('#ot-dialog-confirm').click();
      assert.equal(await page.evaluate(()=>_loadCellCal.thrust.points.length),4);
      await stimulus('thrust',sample(5));
      await save('thrust',55,'N');await saved('thrust');
      await reload();
      await page.waitForFunction(()=>typeof cfg!=='undefined' && calibrationConnected() && !!_loadCellCal.thrust.mode);
      const c=await page.evaluate(()=>cfg.hardware.channel_registry.inputs[0]);
      if(curve) assert.deepEqual(c.calibration_points,[0,10,20,30,40,55].map((value,i)=>({raw:sample(i),value})).sort((a,b)=>a.raw-b.raw));
      else close(sensor===nau?c.loadcell_n_per_count:c.hx711_scale,sign*575/(55*300));
    }
    // Match the reported zero/200 N procedure with a signed, nonzero tare.
    // Verify the persisted line at intermediate loads and after reloading,
    // rather than checking only the reference point that defines its scale.
    for(const polarity of [-1,1]) {
      const zero=-polarity*65537;
      await setup(nau,'thrust',zero);await capture('thrust');
      await stimulus('thrust',zero+polarity*2000000);
      await save('thrust',200,'N');await saved('thrust');
      await reload();
      await page.waitForFunction(zero=>cfg?.hardware?.channel_registry?.inputs[0]?.loadcell_zero===zero,zero);
      channel=await page.evaluate(()=>cfg.hardware.channel_registry.inputs[0]);
      assert.equal(channel.loadcell_zero,zero);
      for(const force of [0,0.0255,0.0256,1,25,50,100,150,200,250,300,0,-1]) {
        const raw=zero+polarity*Math.round(force*10000);
        close((raw-channel.loadcell_zero)*channel.loadcell_n_per_count,force);
      }
      assert.equal(await page.evaluate(()=>_loadCellCal.thrust.zero),null);
    }
    // Other TLA2528 voltage-based calibration controls must use its 5 V reference.
    const adc=(id,purpose,role,device_channel)=>({id,purpose,role,name:id,driver:9,installed:true,
      pin:-1,i2c_address:16,device_channel,i2c_reference_mv:5000,min:0,max:4095});
    const channels=[adc('tla_gate','sequence_gate','digital_switch',0),
      adc('tla_flame','flame','flame',1),adc('tla_p1','p1_pressure','pressure',2),
      adc('tla_battery','battery_voltage','voltage',3),{...adc('tla_torque','torque','torque',4),
        calibration_points:[{raw:819,value:0},{raw:3686,value:95}]},
      adc('tla_oil','oil_pressure','pressure',5)];
    await page.request.post(base+'/__sim/reset');
    await page.request.post(base+'/__sim/data',{data:{mode:'STANDBY'}});
    await page.request.patch(base+'/api/hardware',{data:{channel_registry:{inputs:channels,outputs:[],bindings:[]}}});
    await page.request.post(base+'/__sim/data',{data:{batt_voltage_raw:2048,batt_voltage_healthy:true,torque_raw:819,torque_healthy:true,
      registry_inputs:[{id:'tla_battery',raw:2048,raw_fresh:true},{id:'tla_torque',raw:819,raw_fresh:true}]}});
    await open('/calibration.html');
    await page.waitForFunction(()=>cfg?.hardware?.channel_registry?.inputs[0]?.id==='tla_gate' && calibrationConnected() && live.batt_voltage_raw===2048);
    await page.locator('#calibration-jump-wrap button').click();
    const gate=page.locator('[data-channel-id="tla_gate"]');
    assert.equal(await gate.locator('[data-adc-threshold]').getAttribute('max'),'5000');
    await gate.locator('[data-adc-threshold]').fill('4000');
    await gate.locator('[data-adc-hysteresis]').fill('100');
    await gate.locator('button',{hasText:/^Save$/}).click();
    await page.waitForFunction(()=>document.querySelector('[data-channel-id="tla_gate"] [data-adc-status]').textContent==='Saved.');
    channel=(await state()).hardware.channel_registry.inputs.find(c=>c.id==='tla_gate');
    assert.equal(channel.digital_threshold_raw,3276);assert.equal(channel.digital_hysteresis_raw,82);
    assert.equal(await page.locator('#flame-thr-direct').getAttribute('max'),'5000');
    await page.locator('#flame-thr-direct').fill('2000');await page.locator('#flame-hyst-direct').fill('100');
    await page.locator('[onclick="saveFlameThresholdDirect()"]').click();
    await page.waitForFunction(()=>document.getElementById('flame-status').textContent.startsWith('Main flame threshold set'));
    channel=(await state()).hardware.channel_registry.inputs.find(c=>c.id==='tla_flame');
    assert.equal(channel.digital_threshold_raw,1638);assert.equal(channel.digital_hysteresis_raw,82);
    await page.locator('#p1-mode-factory').click();
    assert.equal(await page.locator('#p1-v-max').getAttribute('max'),'5');
    await page.locator('#p1-v-zero').fill('0.5');await page.locator('#p1-v-max').fill('4.5');
    await page.locator('#p1-v-valmax').fill('10');
    await page.locator('[onclick="p12Save(\'p1\')"]').click();
    await page.waitForFunction(()=>document.getElementById('p1-cal-status').textContent.startsWith('✓ Saved:'));
    channel=(await state()).hardware.channel_registry.inputs.find(c=>c.id==='tla_p1');
    assert.deepEqual(channel.calibration_points,[{raw:410,value:0},{raw:3686,value:10}]);
    close(channel.analog_mv_per_unit,400);
    await page.locator('#reboot-overlay.show').waitFor({state:'visible'});
    await page.locator('#reboot-overlay.show').waitFor({state:'hidden'});
    await page.waitForFunction(()=>liveAdcRaw('batt_voltage_raw')===2048);
    await page.locator('#calibration-jump-wrap button').click();
    await page.locator('#bv-known-v').fill('10');
    await page.locator('[onclick="captureBattVolt()"]').click();
    await page.locator('#btn-bv-save').waitFor();
    await page.waitForFunction(()=>!document.getElementById('btn-bv-save').disabled);
    await page.locator('#bv-known-v').fill('12.076');
    assert.equal(await page.locator('#btn-bv-save').isDisabled(),true);
    assert.match(await page.locator('#bv-status').textContent(),/Capture again/);
    await page.locator('#calibration-jump-wrap button').click();
    await page.locator('#bv-known-v').fill('10');
    assert.equal(await page.locator('#btn-bv-save').isDisabled(),true);
    await page.locator('#btn-bv-capture').click();
    await page.waitForFunction(()=>!!_bvCapture);
    const capturedBoot=await page.evaluate(()=>_bvCapture.boot);
    assert.ok(Number.isInteger(capturedBoot));
    const previousBattery=(await state()).hardware.channel_registry.inputs.find(c=>c.id==='tla_battery').analog_divider;
    await page.request.post(base+'/__sim/data',{data:{boot_count:capturedBoot+1}});
    await page.waitForFunction(boot=>calibrationFrameBoot===boot,capturedBoot+1);
    await page.locator('#btn-bv-save').click();
    assert.match(await page.locator('#bv-status').textContent(),/restarted.*Capture/);
    assert.equal((await state()).hardware.channel_registry.inputs.find(c=>c.id==='tla_battery').analog_divider,previousBattery);
    await page.request.post(base+'/__sim/data',{data:{boot_count:capturedBoot}});
    await page.waitForFunction(boot=>calibrationFrameBoot===boot,capturedBoot);
    await page.locator('#bv-known-v').fill('');
    await page.locator('[onclick="captureBattVolt()"]').click();
    assert.equal(await page.locator('#btn-bv-save').isDisabled(),true);
    await page.locator('#ot-dialog-confirm').click();
    await page.locator('#calibration-jump-wrap button').click();
    await page.locator('#bv-known-v').fill('10');
    await page.locator('[onclick="captureBattVolt()"]').click();
    const batteryPatch=page.waitForRequest(request=>request.method()==='PATCH' &&
      new URL(request.url()).pathname==='/api/hardware' &&
      request.postDataJSON()?.channel_registry_calibration?.id==='tla_battery');
    await page.locator('#btn-bv-save').click();
    assert.equal(new URL((await batteryPatch).url()).searchParams.get('boot_count'),String(capturedBoot));
    await page.waitForFunction(()=>cfg.hardware.channel_registry.inputs.find(c=>c.id==='tla_battery').analog_divider===4);
    channel=(await state()).hardware.channel_registry.inputs.find(c=>c.id==='tla_battery');assert.equal(channel.analog_divider,4);
    const pcbBatteryCapture = await page.evaluate(async () => {
      const previousProfile = cfg.hardware._pcb_profile;
      const previousRead = readCalibrationSnapshot;
      cfg.hardware._pcb_profile = {fixed_functions:{supply_voltage:{available:true}}};
      document.getElementById('bv-known-v').value = '12.1';
      try {
        const ecu = requireCalibrationEcu();
        const frame = {boot_count:7,batt_voltage_raw:350,batt_healthy:true};
        readCalibrationSnapshot = async () => ({ecu,frame});
        await captureBattVolt();
        const missing = {disabled:document.getElementById('btn-bv-save').disabled,
          status:document.getElementById('bv-status').textContent};
        frame.batt_voltage_adc_mv = 310;
        await captureBattVolt();
        return {missing, capture:_bvCapture};
      } finally {
        cfg.hardware._pcb_profile = previousProfile;
        readCalibrationSnapshot = previousRead;
        _bvCapture = null;
        document.getElementById('btn-bv-save').disabled = true;
      }
    });
    assert.equal(pcbBatteryCapture.missing.disabled,true);
    assert.match(pcbBatteryCapture.missing.status,/No calibrated ADC reading/);
    assert.deepEqual(pcbBatteryCapture.capture,{divider:39.03,boot:7,known:12.1,millivolts:310});
    await page.waitForFunction(()=>liveAdcRaw('torque_raw')===819);
    await page.locator('[onclick="captureTorqueZero()"]').click();await page.locator('#torque-fullscale').fill('100');
    await page.locator('#torque-fullscale-v').fill('4.5');
    await page.locator('#btn-torque-save').click();
    await page.getByText('Replace the saved sensor curve with this linear calibration?').waitFor();
    await page.locator('#ot-dialog-cancel').click();
    assert.equal((await state()).hardware.channel_registry.inputs.find(c=>c.id==='tla_torque').calibration_points.length,2);
    await page.locator('#btn-torque-save').click();
    await page.locator('#ot-dialog-confirm').click();
    await page.waitForFunction(()=>document.getElementById('torque-status').textContent.startsWith('Saved: scale='));
    channel=(await state()).hardware.channel_registry.inputs.find(c=>c.id==='tla_torque');
    close(channel.analog_zero_mv,1000);close(channel.analog_mv_per_unit,35);
    assert.deepEqual(channel.calibration_points,[]);
    const setTorqueSample=async (raw,raw_fresh,boot)=>{
      await page.request.post(base+'/__sim/data',{data:{...(boot ? {boot_count:boot}:{}),
        registry_inputs:[{id:'tla_torque',raw,raw_fresh}]}});
      await page.waitForFunction(({raw,raw_fresh,boot})=>(!boot || calibrationFrameBoot===boot) &&
        live.registry_inputs?.some(s=>s.id==='tla_torque'&&s.raw===raw&&s.raw_fresh===raw_fresh),{raw,raw_fresh,boot});
    };
    await setTorqueSample(1638,true);
    await page.locator('[onclick="captureTorqueZero()"]').click();
    await setTorqueSample(1638,true,5);
    await page.locator('#btn-torque-save').click();
    assert.match(await page.locator('#ot-dialog-message').textContent(),/restarted/i);
    await page.locator('#ot-dialog-confirm').click();
    await setTorqueSample(1638,true);
    await page.locator('[onclick="captureTorqueZero()"]').click();
    await setTorqueSample(1638,false);
    await page.locator('[onclick="captureTorqueZero()"]').click();
    await page.locator('#ot-dialog-confirm').click();
    await page.locator('#torque-fullscale').fill('200');
    await page.locator('#btn-torque-save').click();
    await page.waitForFunction(()=>document.getElementById('torque-status').textContent.startsWith('Saved: scale=57.14'));
    channel=(await state()).hardware.channel_registry.inputs.find(c=>c.id==='tla_torque');
    close(channel.analog_zero_mv,1000);close(channel.analog_mv_per_unit,17.5);
    const oilSlope=await page.evaluate(()=>{
      oilPts=[{raw:819,b:0}];document.getElementById('oil-mv-bar').value='500';oilUseDatasheet();return oilFit.c;
    });
    close(oilSlope,5000/4095/500);
    assert.equal(await page.evaluate(()=>adcMv(4095,{driver:1,i2c_reference_mv:5000})),3300);
    const flowVisibility=await page.evaluate(()=>{
      const hw={channel_registry:{inputs:[{id:'flow_tla',purpose:'fuel_flow',driver:9,
        installed:true,i2c_address:16,device_channel:6}]}};
      const original=cfg.hardware; cfg.hardware=hw;
      const fallback=fuelFlowAnalogFromTelemetryOrHardware({has_fuel_flow:true});
      cfg.hardware=original;
      return {analog:hwFuelFlowAnalog(hw),fallback,
        pulse:hwFuelFlowAnalog({channel_registry:{inputs:[{id:'flow_pulse',purpose:'fuel_flow',driver:2,pin:34}]}})};
    });
    assert.deepEqual(flowVisibility,{analog:true,fallback:true,pulse:false});
    await open('/hardware.html');
    await page.waitForFunction(()=>cfg?.channel_registry?.inputs?.some(c=>c.id==='tla_oil'));
    const offset=page.locator('input[oninput*="\'input\',5,\'analog_zero_mv\'"]');
    assert.equal(await offset.getAttribute('max'),'5000');
    await offset.evaluate(el=>{el.value='4000';el.dispatchEvent(new Event('input',{bubbles:true}));});
    assert.equal(await page.evaluate(()=>cfg.channel_registry.inputs[5].analog_zero_mv),4000);
    await offset.evaluate(el=>{el.value='5501';el.dispatchEvent(new Event('input',{bubbles:true}));});
    assert.equal(await page.evaluate(()=>cfg.channel_registry.inputs[5].analog_zero_mv),5000);
    const nativeOffset=await page.evaluate(()=>{
      const c=cfg.channel_registry.inputs[5];c.driver=1;c.pin=34;
      updateRegistryChannel('input',5,'analog_zero_mv',4000);return c.analog_zero_mv;
    });
    assert.equal(nativeOffset,3300);
    await page.evaluate(()=>clearDirty());
    const additionalTorque = {...hx,id:'aux_torque',name:'Auxiliary torque',purpose:'general_torque'};
    const additionalThrust = {...nau,id:'aux_thrust',name:'Auxiliary thrust',purpose:'general_thrust'};
    await page.request.post(base+'/__sim/reset');
    await page.request.post(base+'/__sim/data',{data:{mode:'STANDBY'}});
    await page.request.patch(base+'/api/hardware',{data:{
      channel_registry:{inputs:[additionalTorque,additionalThrust],outputs:[],bindings:[]}
    }});
    const bridgeSample=async(boot,torque,thrust)=>{
      await page.request.post(base+'/__sim/data',{data:{boot_count:boot,registry_inputs:[
        {id:additionalTorque.id,raw:torque,healthy:true},
        {id:additionalThrust.id,raw:thrust,healthy:true}
      ]}});
    };
    await bridgeSample(4,-30000,70000);
    await open('/calibration.html#bridge-cal-aux_torque');
    await page.waitForFunction(()=>hasFreshCalibrationTelemetry() && live.registry_inputs?.some(row=>row.id==='aux_torque'));
    const torqueBridge = page.locator('#bridge-cal-aux_torque');
    const thrustBridge = page.locator('#bridge-cal-aux_thrust');
    assert.equal(await torqueBridge.getByRole('spinbutton',{name:'Lever arm (m)'}).count(),1);
    assert.equal(await thrustBridge.getByRole('spinbutton',{name:'Lever arm (m)'}).count(),0);
    await capture('bridge-0');
    await thrustBridge.locator('.sensor-name').click();
    await capture('bridge-1');
    await bridgeSample(5,-80000,60000);
    await page.waitForFunction(()=>calibrationFrameBoot===5 && loadCellRaw('bridge-0')===-80000);
    await save('bridge-0',50,'N',.25);
    assert.match(await page.locator('#ot-dialog-message').textContent(),/restarted/i);
    await page.locator('#ot-dialog-confirm').click();
    assert.equal((await state()).hardware.channel_registry.inputs[0].hx711_zero,0);
    await bridgeSample(5,-30000,70000);
    await page.waitForFunction(()=>loadCellRaw('bridge-0')===-30000 && loadCellRaw('bridge-1')===70000);
    await capture('bridge-0');
    await capture('bridge-1');
    await bridgeSample(5,-80000,60000);
    await page.waitForFunction(()=>loadCellRaw('bridge-0')===-80000 && loadCellRaw('bridge-1')===60000);
    await save('bridge-0',50,'N',.25);
    await saved('bridge-0');
    assert.equal((await state()).hardware.channel_registry.inputs[1].loadcell_zero,0);
    await save('bridge-1',100,'N');
    await saved('bridge-1');
    const [savedTorque,savedThrust]=(await state()).hardware.channel_registry.inputs;
    assert.equal(savedTorque.hx711_zero,-30000);close(savedTorque.hx711_scale,-.00025);
    assert.equal(savedThrust.loadcell_zero,70000);close(savedThrust.loadcell_n_per_count,-.01);
    await reload();
    await page.waitForFunction(()=>_loadCellCal['bridge-0']?.zero==null && _loadCellCal['bridge-1']?.mode==='nau');
    assert.ok(await torqueBridge.isVisible() && await thrustBridge.isVisible());
    assert.deepEqual(errors,[]);
    console.log('Named HX711 and NAU7802 save independently, reject old tares, and restore their values after reload. Analog torque uses measured span and confirms curve replacement.');
    console.log('Force calibration UI passed: actual wizard clicks and persisted/reloaded HX711 coefficients, required lever arm, invalid/unhealthy HX input rejection, native/TLA thrust curves, rising/falling polarity, above-reference loads, mobile layout, NAU regression, TLA 5 V thresholds/pressure/battery/torque/oil calibration, fuel-flow visibility and Hardware offset editing.');
  } finally {await browser.close();}
  process.exit(0);
})().catch(error=>{console.error(error.stack||error);process.exit(1);});
