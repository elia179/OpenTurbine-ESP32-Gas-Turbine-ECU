const {clickSaveControls}=require('./save_controls_helper.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {gunzipSync}=require('node:zlib');
const {chromium}=require('playwright');
(async()=>{
 globalThis.OT_UI_SIM_PORT=14520+Math.floor(Math.random()*50);
 await import('./ui_mock_server.mjs');
 const base=`http://127.0.0.1:${globalThis.OT_UI_SIM_PORT}`;
 const browser=await chromium.launch({headless:true});
 try{
  for(const platform of ['esp32','esp32s3'])for(const packaged of [false,true]){
   const context=await browser.newContext({viewport:{width:800,height:1100},hasTouch:true});
   const page=await context.newPage();const errors=[],dialogs=[];
   page.on('pageerror',e=>errors.push(e.message));
   page.on('dialog',async d=>{dialogs.push(d.message());await d.dismiss();});
   if(packaged)await page.route(/\/(hardware\.html|theme\.js|app\.js|style\.css)(?:\?.*)?$/,async route=>{
    const name=new URL(route.request().url()).pathname.split('/').pop();
    await route.fulfill({status:200,contentType:name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':'text/html',body:gunzipSync(fs.readFileSync('data/'+name+'.gz'))});
   });
   await page.request.post(base+'/__sim/blank');
   await page.request.patch(base+'/api/hardware',{data:{
    platform,controls:platform==='esp32s3'?{stop_pin:12,start_pin:13}:{stop_pin:27,start_pin:26},
    actuators:{glow_plug:{enabled:true,pin:17,type:2,fuel_pin:16,fuel_type:1,fuel_delay_ms:8000,has_current:true,current_pin:platform==='esp32s3'?2:36,current_mv_a:185}},
    channel_registry:{version:2,inputs:[],outputs:[{id:'glow_plug',name:'Workshop wet plug',purpose:'glow_plug',role:'glow_plug',driver:5,pin:17,min:0,max:1,pwm_freq_hz:1000,pwm_res_bits:8}],bindings:[]}
   }});
   await page.goto(base+'/hardware.html');
   await page.waitForFunction(()=>typeof cfg!=='undefined'&&/Loaded.*no unsaved changes/.test(document.querySelector('#save-msg')?.textContent||''));
   await page.evaluate(()=>{
    const saved=structuredClone(cfg), settings=structuredClone(settingsCfg);
    try {
     const outputs=registryRoot().outputs, index=outputs.length;
     outputs.push({id:'audit_out',name:'Spare output',purpose:'generic_pwm_output',role:'output',driver:5,pin:-1},
       {id:'following',name:'Next output',purpose:'generic_pwm_output',role:'output',driver:5,pin:-1});
     cfg.startup_seq=['CoolFanOn'];
     cfg.startup_device_target=['audit_out'];
     settingsCfg.session_log={registry_inputs:['@audit_out']};
     removeRegistryChannel('output',index);
     const warning=document.getElementById('registry-remove-body').textContent;
     if(!warning.includes('Sequence output selection')||!warning.includes('Session Data'))
       throw Error('Removal did not warn about the selected output and its current log');
     confirmRegistryRemoveChannel();
     if(cfg.startup_device_target[0]!=='audit_out'||outputs[index]?.id!=='following')
       throw Error('Removing a selected output retargeted a sequence block');
    } finally {cfg=saved;settingsCfg=settings;closeRegistryRemoveDialog();renderRegistryInventory();dirty();updateSaveButton();}
   });
   await page.evaluate(()=>{
    const saved=structuredClone(cfg);
    const points=[{raw:500,value:0},{raw:2000,value:5}];
    const pressure={id:'test_pressure',name:'Test pressure',purpose:'general_pressure',role:'pressure',
      driver:1,pin:cfg.platform==='esp32s3'?4:34,analog_zero_mv:404,analog_mv_per_unit:360,calibration_points:structuredClone(points)};
    try {
     const inputs=registryRoot().inputs,index=inputs.push(pressure)-1;
     updateRegistryChannel('input',index,'name','Inlet pressure');
     updateRegistryChannel('input',index,'purpose','p1_pressure');
     if(pressure.id!=='test_pressure'||pressure.name!=='Inlet pressure'||pressure.purpose!=='p1_pressure'||
        JSON.stringify(pressure.calibration_points)!==JSON.stringify(points)||pressure.analog_zero_mv!==404||pressure.analog_mv_per_unit!==360)
       throw Error('Renaming or reassigning an unchanged pressure interface lost calibration');
     cfg.i2c.enabled=true;
     updateRegistryChannel('input',index,'driver',9);
     if(pressure.driver!==9||pressure.calibration_points.length||pressure.analog_mv_per_unit!==400)
       throw Error('Switching ADC interfaces kept stale calibration points');
     const flow={id:'audit_flow',name:'Pulse flow',purpose:'general_flow',role:'flow',driver:2,pin:25,pulses_per_unit:6500.125};
     const flowIndex=inputs.push(flow)-1;
     const field=document.createElement('div');
     field.innerHTML=registryPulseScaleEditor('input',flow,flowIndex);
     const input=field.querySelector('input');
     if(input.value!=='6500.125') throw Error('Hardware rounded a saved flow multiplier');
     updateRegistryChannel('input',flowIndex,'pulses_per_unit',7500.125);
     if(flow.pulses_per_unit!==7500.125) throw Error('Hardware capped a valid flow multiplier');
     updateRegistryChannel('input',flowIndex,'pulses_per_unit',0);
     if(flow.pulses_per_unit!==0) throw Error('Hardware replaced an invalid multiplier with a valid default');
     const temp={id:'audit_temp',name:'Oil temperature',purpose:'oil_temperature',role:'temperature',
       driver:1,pin:cfg.platform==='esp32s3'?4:34,temp_interface:4,calibration_points:structuredClone(points),ntc_use_point_table:true};
     const tempIndex=inputs.push(temp)-1;
     const priorSpi=cfg.spi, priorAlert=window.alert;
     cfg.spi={enabled:false};
     const previous=JSON.stringify(temp);
     let notice='';
     window.alert=msg=>{notice=msg};
     try { updateRegistryChannel('input',tempIndex,'temp_interface',2); }
     finally { window.alert=priorAlert;cfg.spi=priorSpi; }
     if(JSON.stringify(temp)!==previous || !notice.includes('Shared sensor buses') || !_workflowEditOpen.has('buses'))
       throw Error('Rejected SPI selection must preserve calibration and reveal bus settings');
     updateRegistryChannel('input',tempIndex,'temp_interface',4);
     if(temp.calibration_points.length!==2) throw Error('Selecting the existing temperature interface cleared its calibration');
     updateRegistryChannel('input',tempIndex,'temp_interface',0);
     if(temp.temp_interface!==0||temp.calibration_points.length) throw Error('NTC calibration survived conversion to a voltage transmitter');
     temp.calibration_points=structuredClone(points);
     updateRegistryChannel('input',tempIndex,'temp_interface',4);
     if(temp.temp_interface!==4||temp.calibration_points.length) throw Error('Voltage transmitter calibration survived conversion to NTC');
     const interlock={id:'audit_switch',name:'Bench interlock',purpose:'digital_switch',role:'digital_switch',
       driver:0,pin:temp.pin,active_high:false,pullup:true};
     const switchIndex=inputs.push(interlock)-1;
     updateRegistryChannel('input',switchIndex,'driver',1);
     if(interlock.driver!==1||interlock.active_high!==false||interlock.pullup)
       throw Error('Switching to an ADC threshold changed the logical polarity or kept the GPIO pull-up');
    } finally {cfg=saved;renderRegistryInventory();dirty();updateSaveButton();}
   });
   const solo=await page.evaluate(async()=>{
    stopHardwareTelemetry();
    const baseline=JSON.stringify(cfg),results=[];
    for (const [key,value,expected] of [['min_run_demand',.15,'15%'],['ignition_on_demand',.75,'75%'],['pwm_zero_mode',1,'Coast'],['pwm_zero_mode',0,'Brake']])
      if(_registryFieldValue(key,value,'output')!==expected)throw Error(key+' review units');
    const adc={id:'review_adc',purpose:'general_pressure',role:'pressure',driver:9,min:0,max:4095,i2c_reference_mv:5000};
    cfg.channel_registry.inputs=[adc];_snapshotFields();adc.min=819;
    if(!_registryDiffRows('input').some(r=>r.label.includes('Minimum valid signal (mV)')&&r.now==='1000'))throw Error('ADC review must use displayed mV');
    const setup=()=>{cfg=JSON.parse(baseline);_registryEditOpen.clear();_registryEditOpen.add(registryEditKey('output',0));renderRegistryInventory();};
    const check=(label)=>{const changes=_buildChanges();if(!changes.some(r=>r.label.includes(label)))throw Error(label+' missing: '+JSON.stringify(changes));if(!_changedFieldCount())throw Error(label+' missing from change counter');results.push(label);};
    for(const [key,value,label] of [
     ['fuel_pin',18,'Pilot-fuel GPIO'],['fuel_active_h',false,'Pilot-fuel active state'],
     ['fuel_freq_hz',2000,'Pilot-fuel PWM frequency'],['fuel_res_bits',9,'Pilot-fuel PWM resolution'],
     ['fuel_pwm_min_pct',10,'Pilot-fuel minimum PWM duty'],['fuel_pwm_max_pct',90,'Pilot-fuel maximum PWM duty'],
     ['fuel_min_us',1100,'Pilot-fuel minimum pulse'],['fuel_max_us',1900,'Pilot-fuel maximum pulse'],['fuel_demand_pct',70,'Pilot-fuel command']]){
     setup();if(key.endsWith('_us'))cfg.actuators.glow_plug.fuel_type=2;
     renderRegistryInventory();_snapshotFields();await setAct('glow_plug',key,value);check(label);
    }
    for(const [action,value,label] of [['setRegistryGlowType',0,'Glow-plug type'],['setRegistryWetGlowFuelType',2,'Pilot-fuel signal'],['setRegistryWetGlowDelaySeconds',9.5,'Pilot-fuel delay']]){
     setup();_snapshotFields();window[action](value);check(label);
    }
    for(const act of ['oil_pump','glow_plug','igniter','igniter2']){
     for(const [field,value,label] of [['mv_a',200,'Current sensitivity'],['zero_v',1.2,'Zero-current voltage'],['current_max_a',9,'Overcurrent shutdown'],['current_trip_delay_ms',700,'Overcurrent confirmation'],...(act==='glow_plug'?[['ready_a',4,'Hot-status current']]:[])]){
      setup();const purpose={oil_pump:'oil_pump',glow_plug:'glow_plug',igniter:'igniter',igniter2:'ab_igniter'}[act];
      cfg.actuators[act]={enabled:true,pin:17,has_current:true,current_pin:36,current_mv_a:100};
      cfg.channel_registry.outputs=[{id:act,name:'Named '+act,purpose,role:purpose,driver:5,pin:17,min:0,max:1}];
      renderRegistryInventory();_snapshotFields();await setActCurrentSensor(act,field,value);check(label);
     }
     setup();cfg.actuators[act]={enabled:true,pin:17,has_current:false};
     const purpose=act==='igniter2'?'ab_igniter':act;
     cfg.channel_registry.outputs=[{id:act,name:'Named '+act,purpose,role:purpose,driver:5,pin:17,min:0,max:1}];
     renderRegistryInventory();_snapshotFields();setCoreActuatorCurrentEnabled(act,true);check('Current sensing');
    }
    setup();
    const first=cfg.platform==='esp32s3'?2:36, second=cfg.platform==='esp32s3'?4:39;
    const glow=cfg.channel_registry.outputs[0];
    Object.assign(glow,{has_current:true,current_pin:first});
    cfg.actuators.starter={enabled:true,pin:18};
    cfg.channel_registry.outputs.push({id:'starter',name:'Starter <bench>',role:'starter',
      purpose:'starter',driver:5,pin:18,has_current:true,current_pin:first,current_mv_a:100});
    const collision=()=>_checkGpioConflicts().find(row=>row.pin===first);
    const option=pin=>{
      const select=document.createElement('select');
      select.innerHTML=buildPinOptions(-1,'adc');
      return select.querySelector(`option[value="${pin}"]`);
    };
    if(collision()?.names.length!==2)throw Error('Both independent current sensors must claim the same ADC pin');
    if(!option(first)?.disabled || !option(first)?.textContent.includes('Starter <bench>'))
      throw Error('Occupied ADC pin must name both owners as text');
    cfg.actuators.glow_plug.enabled=false;
    _releaseInactivePinConflicts();
    if(cfg.actuators.glow_plug.current_pin!==first)throw Error('Fitted glow ADC was cleared from a registry-owned output');
    if(cfg.actuators.glow_plug.fuel_pin!==16)throw Error('Fitted wet-glow pilot GPIO was cleared from a registry-owned output');
    cfg.actuators.glow_plug.enabled=true;
    _snapshotFields();
    await setActCurrentSensor('glow_plug','pin',second);
    const currentChanges=_buildChanges().filter(row=>/Current sensor (?:GPIO|pin)/.test(row.label));
    if(collision() || option(first).disabled!==true || option(second).disabled!==true || currentChanges.length!==1)
      throw Error('Moving the glow sensor must release one claim and produce one review row');
    setCoreActuatorCurrentEnabled('glow_plug',false);
    if(option(second).disabled || !option(first).disabled)throw Error('Disabling glow current must free only its own ADC');
    cfg.actuators.glow_plug.type=0;
    cfg.channel_registry.outputs[1].pin=16;
    _releaseInactivePinConflicts();
    if(cfg.actuators.glow_plug.fuel_pin!==-1)throw Error('Inactive pilot GPIO must be released for reuse');
    setup();
    const timerLimit=cfg.platform==='esp32s3'?4:8;
    cfg.buzzer={enabled:false};
    cfg.actuators.glow_plug.enabled=false;
    const pilot=cfg.actuators.glow_plug;
    Object.assign(pilot,{fuel_type:1,fuel_freq_hz:15000,fuel_res_bits:8});
    for(let i=1;i<timerLimit;i++)cfg.channel_registry.outputs.push({
      id:'extra_pwm_'+i,pin:4,driver:5,pwm_freq_hz:1000+100*i,pwm_res_bits:8
    });
    if(!/independent PWM timer/.test(registryPwmResourceProblem()))throw Error('Wet-glow pilot PWM must count toward the timer limit');
    pilot.fuel_freq_hz=1000;
    if(registryPwmResourceProblem())throw Error('Matching pilot PWM settings must share an existing timer');
    pilot.fuel_type=2;
    if(!/independent PWM timer/.test(registryPwmResourceProblem()))throw Error('Wet-glow pilot servo must count toward the timer limit');
    cfg.channel_registry.outputs.at(-1).driver=6;
    if(registryPwmResourceProblem())throw Error('Pilot servo must share the other servo timer');
    for(const [mode,key,value,label] of [[0,'ignition_on_demand',.5,'Ignition On level'],[0,'ignition_ramp_ms',700,'Ignition ramp-up'],[1,'ignition_dwell_ms',9,'Ignition dwell'],[1,'ignition_rest_ms',8,'Ignition rest'],[2,'ignition_coil_sat_a',5,'Coil saturation'],[0,'ignition_mode',1,'Ignition mode']]){
     setup();cfg.channel_registry.outputs=[{id:'igniter',name:'Named igniter',purpose:'igniter',role:'igniter',driver:5,pin:17,min:0,max:1,ignition_mode:mode}];
     renderRegistryInventory();_snapshotFields();updateRegistryChannel('output',0,key,value);check(label);
    }
    for(const [key,value,label] of [['phase_pin',36,'Torque pickup GPIO'],['phase_pulses_per_unit',2,'Torque pickup pulses'],['phase_speed_source',3,'Shaft speed source'],['phase_zero_deg',2,'Zero-torque phase'],['phase_deg_per_nm',.1,'Phase sensitivity'],['filter_alpha',1,'Input filter'],['pullup',true,'Internal pull-up']]){
     setup();cfg.channel_registry.inputs=[{id:'torque_main',name:'Named phase torque',purpose:'torque',role:'torque',driver:2,pin:25,min:0,max:100,torque_interface:2,phase_pin:34,pulses_per_unit:1}];
     renderRegistryInventory();_snapshotFields();updateRegistryChannel('input',0,key,value);check(label);
    }
    for(const [bus,key,value,label] of [
     ['i2c','enabled',true,'Installed'],['i2c','sda_pin',21,'SDA GPIO'],['i2c','scl_pin',22,'SCL GPIO'],
     ['i2c','interrupt_pin',25,'Interrupt GPIO'],['i2c','frequency_hz',100000,'Bus speed'],
     ['spi','enabled',true,'Installed'],['spi','sck_pin',18,'SCK GPIO'],['spi','miso_pin',19,'MISO GPIO'],['spi','mosi_pin',23,'MOSI GPIO']]){
     setup();_snapshotFields();
     if(bus==='i2c')setI2cField(key,value);else setSpiField(key,value);
     document.querySelector('#hardware-buses-editor').style.display='none';
     check(label);
     if(_buildChanges().length!==1 || _changedFieldCount()!==1)throw Error('Bus edit must have one review row even after closing its editor: '+JSON.stringify(_buildChanges()));
    }
    if(_registryFieldValue('phase_deg_per_nm',.000001,'input')===_registryFieldValue('phase_deg_per_nm',.000002,'input'))throw Error('Small calibration change was rounded away');
    // Keep the rendered registry editors and the review predicate in sync.
    // A newly exposed field must not silently disappear from the save recap.
    const fixtures=[];
    for(const driver of [0,1,2,3,7,8,9,10])
     fixtures.push(['input',{purpose:driver===10?'thrust':driver===2?'n1_speed':'generic',role:driver===10?'thrust':driver===2?'speed':'generic',driver}]);
    for(const purpose of ['throttle','idle','flame','ab_flame','battery_voltage','oil_pressure','low_oil_switch'])
     fixtures.push(['input',{purpose,role:['flame','ab_flame'].includes(purpose)?'flame':purpose==='battery_voltage'?'voltage':purpose==='oil_pressure'?'pressure':purpose==='low_oil_switch'?'low_oil_switch':'operator',driver:1}]);
    for(const temp_interface of [0,1,2,3,4,5])
     fixtures.push(['input',{purpose:'oil_temperature',role:'temperature',driver:1,temp_interface}]);
    for(const torque_interface of [0,1,2])
     fixtures.push(['input',{purpose:'torque',role:'torque',driver:torque_interface===2?2:1,torque_interface}]);
    for(const purpose of ['generic','main_fuel','oil_pump','scavenge_pump','glow_plug','igniter','ab_igniter'])
     for(const driver of [4,5,6,11])
      fixtures.push(['output',{purpose,role:purpose,driver,has_current:true,has_flow_monitor:true,ignition_mode:0}]);
    let reviewedControls=0;
    for(const [direction,fixture] of fixtures){
     setup();cfg.i2c.enabled=true;
     const c={id:'audit_device',name:'Named device',pin:25,min:0,max:1,...fixture};
     cfg.channel_registry={version:2,inputs:direction==='input'?[c]:[],outputs:direction==='output'?[c]:[],bindings:[]};
     _registryEditOpen.clear();_registryEditOpen.add(registryEditKey(direction,0));renderRegistryInventory();
     for(const el of document.querySelectorAll('[data-registry-id="audit_device"] input,[data-registry-id="audit_device"] select')){
      const handler=el.getAttribute('oninput')||el.getAttribute('onchange')||'';
      const match=handler.match(/updateRegistryChannel\('(input|output)',\d+,'([^']+)'/);
      if(!match)continue;
      if(!_registryFieldRelevant(direction,c,match[2]))throw Error('Rendered field has no review coverage: '+JSON.stringify({fixture,key:match[2]}));
      reviewedControls++;
     }
    }
    if(reviewedControls<100)throw Error('Registry editor coverage unexpectedly small: '+reviewedControls);
    results.push(reviewedControls+' rendered registry controls covered');
    for(const [key,value,label] of [['physical_port','connector_b','PCB connection'],['physical_mode','alternate_mode','PCB connection mode']]){
     setup();_snapshotFields();cfg.channel_registry.outputs[0][key]=value;dirty();check(label);
    }
    // A default-valued edit must not create a phantom recap.
    setup();_snapshotFields();setRegistryWetGlowDelaySeconds(8);
    if(_buildChanges().length)throw Error('Unchanged wet-glow delay created a review row');
    cfg=JSON.parse(baseline);renderRegistryInventory();_snapshotFields();
    return results;
   });
   // Reproduce the user's exact path: only the visible delay changes, then the
   // editor closes before review. No rename or unrelated edit is supplied.
   await page.evaluate(()=>{_registryEditOpen.add(registryEditKey('output',0));renderRegistryInventory();});
   await page.locator('input[oninput*="setRegistryWetGlowDelaySeconds"]').fill('9.5');
   await page.evaluate(()=>{_registryEditOpen.clear();renderRegistryInventory();});
   await clickSaveControls(page);
   await page.locator('#save-recap-modal').waitFor({state:'visible'});
   assert.match(await page.locator('#save-recap-body').innerText(),/Workshop wet plug.*Pilot-fuel delay.*8.*9\.5/s);
   await page.setViewportSize({width:400,height:900});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Review must fit a phone viewport');
   const rejectHardware = route => route.request().method() === 'PATCH'
    ? route.fulfill({status:400,json:{ok:false,error:'Hardware patch rejected',
      detail:'GPIO 17 is assigned more than once',rebooting:false}})
    : route.continue();
   await page.route('**/api/hardware?source=hardware**',rejectHardware);
   await page.locator('#save-recap-confirm-btn').click();
   await page.locator('#save-msg').filter({hasText:'GPIO 17 is assigned more than once'}).waitFor();
   await page.locator('#ot-dialog-message').filter({hasText:'GPIO 17 is assigned more than once'}).waitFor();
   await page.locator('#ot-dialog-confirm').click();
   assert.equal(await page.locator('#reboot-overlay.show').count(),0);
   assert.equal((await (await page.request.get(base+'/api/hardware')).json()).actuators.glow_plug.fuel_delay_ms,8000);
   await page.unroute('**/api/hardware?source=hardware**',rejectHardware);
   await clickSaveControls(page);
   await page.locator('#save-recap-modal').waitFor({state:'visible'});
   assert.match(await page.locator('#save-recap-body').innerText(),/Pilot-fuel delay.*9\.5/s);
   const sent=page.waitForRequest(r=>r.url().includes('/api/hardware?source=hardware')&&r.method()==='PATCH');
   const response=page.waitForResponse(r=>r.url().includes('/api/hardware?source=hardware')&&r.request().method()==='PATCH');
   await page.locator('#save-recap-confirm-btn').click();
   const request=await sent;assert.equal(request.postDataJSON().actuators.glow_plug.fuel_delay_ms,9500);
   assert.ok((await response).ok());
   const saved=await(await page.request.get(base+'/api/hardware')).json();
   assert.equal(saved.actuators.glow_plug.fuel_delay_ms,9500);
   assert.equal(saved.channel_registry.outputs[0].name,'Workshop wet plug');
   assert.deepEqual(dialogs,[]);assert.deepEqual(errors,[]);
   console.log(`${platform} ${packaged?'packaged':'source'}: ${solo.length-1} isolated edits reviewed; ${solo.find(row=>row.endsWith('rendered registry controls covered'))}; pin rejection retains the draft and a deliberate retry persists it.`);
   await context.close();
  }
 }finally{await browser.close();}
 process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
