const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
  globalThis.OT_UI_SIM_PORT = 16760 + Math.floor(Math.random() * 20);
  globalThis.OT_UI_PACKAGED_ASSETS = process.env.OT_UI_PACKAGED === '1';
  await import('./ui_mock_server.mjs');
  const base = 'http://127.0.0.1:' + globalThis.OT_UI_SIM_PORT;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const inputId = 'aux_flow_test';
    const hardware = await page.request.get(base + '/api/hardware').then(response => response.json());
    hardware.channel_registry.inputs.push({
      id:inputId, name:'Auxiliary flow', purpose:'general_flow', role:'flow', driver:2, pin:32, pulses_per_unit:50
    }, {
      id:'bus_current', name:'Bus current', purpose:'general_current', role:'current', driver:1, pin:34
    }, {
      id:'coolant_sender', name:'Coolant sender', purpose:'coolant_temp', role:'temperature', driver:9,
      i2c_address:16, device_channel:2
    }, {
      id:'inlet_sensor',name:'Inlet sensor',purpose:'general_temperature',role:'temperature',driver:1,pin:35
    }, {
      id:'general_temperature',name:'Gearbox thermistor',purpose:'general_temperature',role:'temperature',
      driver:1,pin:36,temp_interface:4,ntc_use_point_table:false
    }, {
      id:'shaft_speed_analog',name:'Auxiliary shaft',purpose:'shaft_speed',role:'speed',driver:1,pin:33
    }, {
      id:'shaft_speed_i2c',name:'Remote shaft',purpose:'shaft_speed',role:'speed',driver:9,i2c_address:16,device_channel:3
    }, {
      id:'shaft_speed_pulse',name:'Pulse pickup',purpose:'shaft_speed',role:'speed',driver:2,pin:26
    });
    const tot = hardware.channel_registry.inputs.find(input=>input.purpose==='tot');
    assert.ok(tot);
    Object.assign(tot,{driver:1,pin:39,temp_interface:0});
    const fuelFlow = hardware.channel_registry.inputs.find(input=>input.purpose==='fuel_flow');
    if(fuelFlow) Object.assign(fuelFlow,{driver:1,pin:27});
    else hardware.channel_registry.inputs.push({id:'fuel_flow',name:'Fuel flow',purpose:'fuel_flow',role:'flow',driver:1,pin:27});
    const writes = [];
    await page.route(/\/api\/hardware(?:\?.*)?$/, route => {
      if (route.request().method() === 'GET') {
        return route.fulfill({json:hardware, headers:{'X-OpenTurbine-ECU':'0123456789ab'}});
      }
      writes.push(route.request().postDataJSON());
      return route.fulfill({json:{ok:true}});
    });
    const setCount = (raw, boot_count = 4, analogRaw = 250, i2cFresh = true, flowHealthy = true) => page.request.post(base + '/__sim/data', {data:{
      mode:'STANDBY', boot_count, stop_switch_active:false, has_fuel_flow:true, fuel_flow_type:0,
      fuel_flow:0, fuel_flow_healthy:flowHealthy, registry_inputs:[
        {id:inputId, raw, value:0, healthy:flowHealthy},
        {id:'scavenge_flow', raw:analogRaw, healthy:true, raw_fresh:true},
        {id:'bus_current', raw:analogRaw, healthy:true},
        {id:'coolant_sender', raw:analogRaw, healthy:true, raw_fresh:i2cFresh},
        {id:'shaft_speed_analog', name:'Auxiliary shaft', purpose:'shaft_speed', role:'speed',
          driver:1, raw:analogRaw, value:2400, healthy:true},
        {id:'shaft_speed_i2c', raw:analogRaw, value:3100, healthy:true, raw_fresh:i2cFresh},
        {id:'general_temperature', raw:analogRaw, healthy:true}
      ]
    }});
    await setCount(0x7fffffce);
    await page.goto(base + '/calibration.html');
    await page.locator('#calibration-jump-wrap button').click();
    await page.waitForFunction(() => calibrationConnected() && hasFreshCalibrationTelemetry());
    const busCurrent = page.locator('#analog-cal-bus_current');
    const coolant = page.locator('#analog-cal-coolant_sender');
    for (const [id, rpm] of [['shaft_speed_analog',2400],['shaft_speed_i2c',3100]]) {
      const speed = page.locator('#analog-cal-'+id);
      await speed.getByText(rpm+' RPM',{exact:true}).waitFor();
      await setCount(0x7fffffce,4,250);
      await page.waitForFunction(id=>live.registry_inputs?.find(input=>input.id===id)?.raw===250,id);
      await speed.getByRole('spinbutton',{name:'First reference (RPM)'}).fill('1200');
      await speed.getByRole('button',{name:'Capture first reference'}).click();
      await setCount(0x7fffffce,4,1250);
      await page.waitForFunction(id=>live.registry_inputs?.find(input=>input.id===id)?.raw===1250,id);
      await speed.getByRole('spinbutton',{name:'Second reference (RPM)'}).fill('6200');
      await speed.getByRole('button',{name:'Capture reference',exact:true}).click();
      await speed.getByRole('button',{name:'Save calibration'}).click();
      await speed.getByRole('status').filter({hasText:'Calibration saved'}).waitFor();
      assert.deepEqual(writes.shift(), {channel_registry_calibration:{id,
        calibration_points:[{raw:250,value:1200},{raw:1250,value:6200}],
        _capture:{ecu_id:'0123456789ab',boot_count:4}}});
    }
    assert.equal(await page.locator('#analog-cal-shaft_speed_pulse').count(),0);
    await setCount(0x7fffffce,4,250);
    await page.waitForFunction(()=>live.registry_inputs?.find(input=>input.id==='bus_current')?.raw===250);
    await busCurrent.getByRole('spinbutton',{name:'First reference (A)'}).fill('-2');
    await busCurrent.getByRole('button',{name:'Capture first reference'}).click();
    await setCount(0x7fffffce,4,1250);
    await page.waitForFunction(() => live.registry_inputs?.find(input=>input.id==='bus_current')?.raw===1250);
    await busCurrent.getByRole('spinbutton',{name:'Second reference (A)'}).fill('6');
    await busCurrent.getByRole('button',{name:'Capture reference',exact:true}).click();
    await busCurrent.getByRole('button',{name:'Save calibration'}).click();
    await busCurrent.getByRole('status').filter({hasText:'Calibration saved'}).waitFor();
    assert.deepEqual(writes.shift(), {channel_registry_calibration:{id:'bus_current',
      calibration_points:[{raw:250,value:-2},{raw:1250,value:6}], _capture:{ecu_id:'0123456789ab',boot_count:4}}});
    assert.equal(await busCurrent.getByRole('checkbox',{name:'Use pump for calibration'}).count(),0);
    const temperature = coolant.getByRole('spinbutton').first();
    await temperature.fill('20');
    await page.evaluate(()=>changeCalibrationUnits('temperature'));
    assert.equal(await temperature.inputValue(),'68');
    await coolant.getByRole('button',{name:'Capture first reference'}).click();
    await setCount(0x7fffffce,4,250,false);
    await page.waitForFunction(() => live.registry_inputs?.find(input=>input.id==='coolant_sender')?.raw_fresh===false);
    await coolant.getByRole('spinbutton').last().fill('14');
    await coolant.getByRole('button',{name:'Capture reference',exact:true}).click();
    assert.ok(await coolant.getByRole('button',{name:'Save calibration'}).isDisabled());
    await setCount(0x7fffffce,4,650);
    await page.waitForFunction(() => live.registry_inputs?.find(input=>input.id==='coolant_sender')?.raw===650);
    await coolant.getByRole('button',{name:'Capture reference',exact:true}).click();
    await page.evaluate(()=>changeCalibrationUnits('temperature'));
    assert.equal(await temperature.inputValue(),'20');
    assert.equal(await coolant.getByRole('spinbutton').last().inputValue(),'-10');
    await coolant.getByRole('button',{name:'Save calibration'}).click();
    await coolant.getByRole('status').filter({hasText:'Calibration saved'}).waitFor();
    assert.deepEqual(writes.shift(), {channel_registry_calibration:{id:'coolant_sender',
      calibration_points:[{raw:650,value:-10},{raw:1250,value:20}],
      _capture:{ecu_id:'0123456789ab',boot_count:4}}});
    assert.ok(await page.locator('#analog-cal-'+tot.id).isVisible());
    const thermistor = page.locator('#analog-cal-general_temperature');
    await thermistor.getByRole('spinbutton').first().fill('90');
    const thermistorSample = async raw => {
      await setCount(0x7fffffce,4,raw);
      await page.waitForFunction(raw=>live.registry_inputs?.find(input=>
        input.id==='general_temperature')?.raw===raw,raw);
    };
    await thermistorSample(4095);
    await thermistor.getByRole('button',{name:'Capture first reference'}).click();
    await thermistor.getByRole('status').filter({hasText:'Check the thermistor wiring'}).waitFor();
    await thermistorSample(500);
    await thermistor.getByRole('button',{name:'Capture first reference'}).click();
    await thermistorSample(2200);
    await thermistor.getByRole('spinbutton').last().fill('20');
    await thermistor.getByRole('button',{name:'Capture reference',exact:true}).click();
    await thermistor.getByRole('button',{name:'Save calibration'}).click();
    await thermistor.getByRole('status').filter({hasText:'Calibration saved'}).waitFor();
    assert.deepEqual(writes.shift(), {channel_registry_calibration:{id:'general_temperature',
      calibration_points:[{raw:500,value:90},{raw:2200,value:20}], ntc_use_point_table:true,
      _capture:{ecu_id:'0123456789ab',boot_count:4}}});
    await setCount(0x7fffffce);
    await page.waitForFunction(() => live.registry_inputs?.find(input=>input.id==='scavenge_flow')?.raw===250);
    const row = page.locator('#flow-cal-' + inputId);
    await row.locator('output').filter({hasText:'0.000 L/min'}).waitFor();
    await setCount(0x7fffffce,4,250,true,false);
    await row.locator('output').filter({hasText:'N/A'}).waitFor();
    await page.locator('#cal-ff').filter({hasText:'N/A'}).waitFor();
    await setCount(0x7fffffce);
    await row.locator('output').filter({hasText:'0.000 L/min'}).waitFor();
    const runPump = async sensor => {
      const panel = sensor.locator('.calibration-pump-controls');
      await panel.getByRole('checkbox',{name:'Use pump for calibration'}).check();
      await panel.getByRole('combobox').selectOption('oil_pump');
      await panel.getByRole('button',{name:'Run pump'}).click();
      await page.locator('#ot-dialog-confirm').click();
      const pumpStatus = panel.getByRole('status');
      await pumpStatus.filter({hasText:/Pump demand confirmed|command failed|Reload Calibration|wait for live/}).waitFor();
      assert.match(await pumpStatus.textContent(), /Pump demand confirmed/);
      return async () => {
        await panel.getByRole('button',{name:'Stop pump'}).click();
        await pumpStatus.filter({hasText:'Pump demand is zero. Let the reading settle'}).waitFor();
      };
    };
    const status = row.locator('div.wizard').getByRole('status');
    await row.getByRole('button',{name:'Capture starting count'}).click();
    await status.filter({hasText:'Starting count captured'}).waitFor();
    const stopPulsePump = await runPump(row);
    await setCount(150);
    await stopPulsePump();
    await row.getByRole('button',{name:'Capture ending count'}).click();
    await status.filter({hasText:'Counted 200 pulses'}).waitFor();
    await row.getByRole('spinbutton',{name:'Collected volume (L)'}).fill('2');
    await row.getByRole('button',{name:'Save calibration'}).click();
    await status.filter({hasText:'Saved 100 pulses/L'}).waitFor();
    const capture = {ecu_id:'0123456789ab', boot_count:4};
    assert.deepEqual(writes, [{channel_registry_calibration:{id:inputId, pulses_per_unit:100, _capture:capture}}]);

    const analog = page.locator('#flow-cal-scavenge_flow');
    await analog.getByRole('button',{name:'Capture zero flow'}).click();
    const stopAnalogPump = await runPump(analog);
    await setCount(150, 4, 1250);
    await page.waitForFunction(() => live.registry_inputs?.some(row => row.id==='scavenge_flow' && row.raw===1250));
    await analog.getByRole('spinbutton',{name:'Reference flow (L/min)'}).fill('8');
    await analog.getByRole('button',{name:'Capture reference'}).click();
    await analog.getByRole('spinbutton',{name:'Reference flow (L/min)'}).fill('9');
    assert.ok(await analog.getByRole('button',{name:'Save calibration'}).isDisabled());
    await analog.locator('div.wizard').getByRole('status').filter({hasText:'Capture this reading again'}).waitFor();
    await analog.getByRole('spinbutton',{name:'Reference flow (L/min)'}).fill('8');
    await analog.getByRole('button',{name:'Capture reference'}).click();
    await stopAnalogPump();
    await analog.getByRole('button',{name:'Save calibration'}).click();
    await analog.locator('div.wizard').getByRole('status').filter({hasText:'Flow calibration saved'}).waitFor();
    assert.deepEqual(writes[1], {channel_registry_calibration:{id:'scavenge_flow',
      calibration_points:[{raw:250,value:0},{raw:1250,value:8}], _capture:capture}});

    await row.getByRole('button',{name:'Capture starting count'}).click();
    await status.filter({hasText:'Starting count captured'}).waitFor();
    await setCount(200);
    await row.getByRole('button',{name:'Capture ending count'}).click();
    await status.filter({hasText:'Counted 50 pulses'}).waitFor();
    assert.equal(await row.getByRole('button',{name:'Save calibration'}).isEnabled(),true);
    await setCount(30, 5);
    await page.waitForFunction(() => live.boot_count===5 && hasFreshCalibrationTelemetry());
    await status.filter({hasText:'The ECU restarted'}).waitFor();
    assert.equal(await row.getByRole('button',{name:'Save calibration'}).isDisabled(),true);
    const analogStatus = analog.locator('div.wizard').getByRole('status');
    await analogStatus.filter({hasText:'The ECU restarted'}).waitFor();
    assert.equal(await analog.getByRole('button',{name:'Save calibration'}).isDisabled(),true);
    await analog.getByRole('button',{name:'Capture zero flow'}).click();
    await row.getByRole('button',{name:'Capture starting count'}).click();
    await status.filter({hasText:'Starting count captured'}).waitFor();
    await setCount(80, 5, 1250);
    await row.getByRole('button',{name:'Capture ending count'}).click();
    await status.filter({hasText:'Counted 50 pulses'}).waitFor();
    await page.waitForFunction(() => live.registry_inputs?.some(row => row.id==='scavenge_flow' && row.raw===1250));
    await analog.getByRole('button',{name:'Capture reference'}).click();
    const rebootedSnapshot = async route => {
      const response = await route.fetch();
      await route.fulfill({response, json:{...(await response.json()),boot_count:6}});
    };
    await page.route('**/api/data',rebootedSnapshot);
    await analog.getByRole('button',{name:'Save calibration'}).click();
    await analogStatus.filter({hasText:'The ECU restarted'}).waitFor();
    assert.equal(await analog.getByRole('button',{name:'Save calibration'}).isDisabled(),true);
    await row.getByRole('button',{name:'Save calibration'}).click();
    await status.filter({hasText:'The ECU restarted'}).waitFor();
    assert.equal(writes.length,2);
    await page.unroute('**/api/data',rebootedSnapshot);
    await row.getByRole('button',{name:'Capture starting count'}).click();
    await status.filter({hasText:'Starting count captured'}).waitFor();
    await setCount(130, 5);
    await row.getByRole('button',{name:'Capture ending count'}).click();
    await status.filter({hasText:'Counted 50 pulses'}).waitFor();
    await page.route('**/api/data',async route => {
      const response = await route.fetch();
      await route.fulfill({response, headers:{...response.headers(),'X-OpenTurbine-ECU':'abcdef012345'}});
    });
    await row.getByRole('button',{name:'Save calibration'}).click();
    await status.filter({hasText:'The connected ECU changed'}).waitFor();
    assert.equal(writes.length,2);
    await page.goto(base + '/hardware.html');
    assert.ok(await page.evaluate(() => {
      const channels = [
        {id:'bus_current',purpose:'general_current',role:'current',driver:1,pin:34},
        {id:'shaft_speed_analog',purpose:'shaft_speed',role:'speed',driver:1,pin:33}
      ];
      return channels.every(channel => {
        const target = '/calibration.html#analog-cal-' + channel.id;
        return registryContextLinks('input',channel).includes(target) &&
          !registryContextLinks('input',{...channel,pin:-1}).includes(target);
      });
    }));
    assert.ok(await page.evaluate(() => {
      const editor = registryTemperatureInterfaceEditor(
        {id:'coolant_sender',purpose:'coolant_temp',role:'temperature',driver:9},0);
      return editor.includes('I²C ADC') && !editor.includes('<select');
    }));
    const sensorLimits = await page.evaluate(() => {
      const root = registryRoot();
      const original = root.inputs;
      try {
        const hx = Array.from({length:3},(_,i)=>({id:'hx'+i,name:'Load '+i,
          driver:1,role:'torque',purpose:'general_torque',pin:25+i,hx711_clk:18+i,torque_interface:1,hx711_scale:1}));
        const ds = Array.from({length:5},(_,i)=>({id:'ds'+i,name:'Temperature '+i,
          driver:1,role:'temperature',purpose:'general_temperature',pin:12+i,temp_interface:5}));
        const issues = () => registryInvalidDetails().map(issue=>issue.text).filter(text=>text.startsWith('At most'));
        root.inputs=[...hx,...ds];
        const fitted=issues();
        hx.at(-1).installed = ds.at(-1).installed = false;
        return {fitted,disabled:issues()};
      } finally {root.inputs=original;}
    });
    assert.deepEqual(sensorLimits,{fitted:[
      'At most 2 fitted direct HX711 inputs. Review Load 2.',
      'At most 4 fitted auxiliary OneWire inputs. Review Temperature 4.'
    ],disabled:[]});
    await page.goto(base + '/sequence.html');
    await page.waitForFunction(() => !_seqLoading && getEnabledSensors().some(sensor =>
      sensor.source==='bus_current' && sensor.unit==='A'));
    assert.ok(await page.evaluate(() => !_seqLoading && getEnabledSensors().some(sensor =>
      sensor.source==='shaft_speed_analog' && sensor.unit.toLowerCase()==='rpm')));
    assert.ok(await page.evaluate((flowId) => [flowId,'fuel_flow'].every(key =>
      getEnabledSensors().some(sensor => sensor.key===key && sensor.unit==='L/min' && sensor.step===0.001)), inputId));
    await page.goto(base + '/controllers.html');
    await page.waitForFunction(() => !!hwCfg?.channel_registry && ['bus_current','shaft_speed_analog'].every(id =>
      simpleControlInputs().some(sensor => sensor.id===id)));
    await page.goto(base + '/index.html');
    await page.locator('#registry-input-value-shaft_speed_analog').filter({hasText:/2[,. ]?400/}).waitFor();
    const registrySaved = await page.request.patch(base + '/api/hardware', {data:{channel_registry:hardware.channel_registry}});
    assert.ok(registrySaved.ok());
    await page.goto(base + '/log.html');
    await page.locator('#tab-session').click();
    await page.locator('input[data-registry-log-id="shaft_speed_analog"]').waitFor({state:'attached'});
    console.log('Named analog, shaft speed, and flow calibration passed, including reference capture, restart rejection and cross-page channel selection.');
  } finally {
    await browser.close();
  }
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
