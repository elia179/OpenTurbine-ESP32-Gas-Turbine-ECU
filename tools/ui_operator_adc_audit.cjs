const assert=require('node:assert/strict'),fs=require('node:fs'),{gunzipSync}=require('node:zlib');
const {chromium,firefox,webkit}=require('playwright');
(async()=>{
 globalThis.OT_UI_SIM_PORT=16900+Math.floor(Math.random()*60);await import('./ui_mock_server.mjs');
 const base=`http://127.0.0.1:${globalThis.OT_UI_SIM_PORT}`;
 for(const engine of [chromium,firefox,webkit]){
  const browser=await engine.launch({headless:true});
  try{for(const gzip of [false,true]){
   const p=await browser.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));
   await p.addInitScript(()=>{for(const k of ['ot_beta_notice_ack_v1','ot_theme_onboarded_v1'])localStorage.setItem(k,'1');});
   if(gzip)await p.route(/\/(calibration\.html|app\.js|style\.css)(?:\?.*)?$/,r=>{
    const name=new URL(r.request().url()).pathname.slice(1);
    return r.fulfill({status:200,contentType:name.endsWith('html')?'text/html':name.endsWith('js')?'application/javascript':'text/css',body:gunzipSync(fs.readFileSync('data/'+name+'.gz'))});
   });
   await p.request.post(base+'/__sim/data',{data:{mode:'STANDBY',config_locked:false}});
   await p.goto(base+'/calibration.html');await p.waitForFunction(()=>cfg?.hardware&&Number.isInteger(calibrationFrameBoot));
   assert.equal(await p.locator('#btn-th-save').isDisabled(),true,'saved settings cannot be recaptured merely by reopening Calibration');
   assert.equal(await p.locator('#btn-idle-save').isDisabled(),true);
   const restart = await p.evaluate(() => OTWithTelemetryPaused(async () => {
    const initial = _captureInputAverage;
    _captureInputAverage = async () => 1100;
    try {
     await captureThMin();
     await captureIdleMin();
     const captured = [thMin,idleMin];
     applyData({...live,snapshot_id:(calibrationSnapshotId || 0)+1,boot_count:calibrationFrameBoot+1});
     const cleared = [thMin,idleMin];
     _captureInputAverage = async () => 1900;
     await captureThMax();
     await captureIdleMax();
     return {captured,cleared,recovered:[thMax,idleMax],
      blocked:document.getElementById('btn-th-save').disabled && document.getElementById('btn-idle-save').disabled};
    } finally {_captureInputAverage = initial;}
   }));
   assert.deepEqual(restart,{captured:[1100,1100],cleared:[null,null],recovered:[1900,1900],blocked:true});
   const result=await p.evaluate(async()=>{
    cfg.hardware.channel_registry={inputs:[{id:'pot_th',purpose:'throttle',role:'operator',driver:1,installed:true},{id:'pot_idle',purpose:'idle',role:'operator',driver:1,installed:true}]};
    const d={throttle_input_raw:157,idle_input_raw:157,registry_inputs:[{id:'pot_th',raw:4095,healthy:false},{id:'pot_idle',raw:0,healthy:false}]};
    window.applyData({...live,...d,throttle_input_type:'adc',idle_input_type:'adc'});
    const rendered=[document.getElementById('cal-th-raw').textContent,document.getElementById('cal-idle-raw').textContent];
    const physical=[operatorAdcRaw(d,'throttle'),operatorAdcRaw(d,'idle')];
    thMin=thMax=idleMin=idleMax=null;
    const smoothFrame={...d,throttle_input_type:'adc',idle_input_type:'adc',registry_inputs:[
      {id:'pot_th',raw:2048,value:.042,healthy:true},{id:'pot_idle',raw:2048,value:.19,healthy:true}]};
    window.applyData({...live,...smoothFrame});
    const smoothed=[document.getElementById('cal-th-pct').textContent,document.getElementById('cal-idle-pct').textContent,
      operatorAdcRaw(smoothFrame,'throttle'),operatorAdcRaw(smoothFrame,'idle')];
    nextCalibrationFrame=async()=>{await new Promise(r=>setTimeout(r,30));return d;};calibrationConnected=()=>true;
    const captured=[await _captureInputAverage('throttle_input_raw'),await _captureInputAverage('idle_input_raw')];
    let sent;
    saveCalibrationPatch=(hw,local,settings,message,onOk,boot)=>{sent={hw,settings,boot};};
    throttleInputType='adc';thMin=0;thMax=4095;_operatorCaptureBoot.throttle=calibrationFrameBoot;saveThrottle();
    const initialSent=sent, cases=[];
    for(const purpose of ['throttle','idle'])for(const type of ['adc','servo'])for(const reversed of [false,true]) {
      const a=type==='adc'?0:1000,b=type==='adc'?4095:2000;
      const minimum=reversed?b:a,maximum=reversed?a:b;
      cfg.calibration={[purpose+'_min_raw']:minimum,[purpose+'_max_raw']:maximum};
      cfg.hardware.channel_registry.inputs.forEach(c=>c.driver=type==='adc'?1:3);
      const frame={...live,throttle_input_type:type,idle_input_type:type,rc_throttle_valid:true,rc_idle_valid:true};
      window.applyData(frame); // settle input-type changes before staging endpoints
      thMin=thMax=idleMin=idleMax=null;
      const shown=[];
      for(const sample of [minimum,(a+b)/2,maximum]){
        const value=Math.round(sample);
        const data={...frame,throttle_input_us:value,idle_input_us:value,registry_inputs:cfg.hardware.channel_registry.inputs.map(c=>({id:c.id,raw:value,healthy:true}))};
        window.applyData(data);
        const prefix=purpose==='throttle'?'th':'idle';
        shown.push([parseFloat(document.getElementById('bar-'+prefix).style.width),document.getElementById('cal-'+prefix+'-pct').textContent]);
      }
      _operatorCaptureBoot[purpose]=calibrationFrameBoot;
      if(purpose==='throttle'){thMin=minimum;thMax=maximum;throttleInputType=type;saveThrottle();}
      else{idleMin=minimum;idleMax=maximum;idleInputType=type;saveIdle();}
      cases.push({purpose,type,reversed,shown,patch:sent});
    }
    cfg.hardware.channel_registry.inputs.forEach(c=>{c.driver=9;c.i2c_reference_mv=5000;});
    cfg.calibration={throttle_min_raw:0,throttle_max_raw:4095,idle_min_raw:0,idle_max_raw:4095};
    thMin=thMax=idleMin=idleMax=null;
    const i2cRendered=[];
    for(const raw of [0,2048,4095]){
      window.applyData({...live,throttle_input_type:'adc',idle_input_type:'adc',registry_inputs:cfg.hardware.channel_registry.inputs.map(c=>({id:c.id,raw,healthy:true}))});
      i2cRendered.push(['cal-th-raw','cal-idle-raw','th-hi','idle-range-hi'].map(id=>document.getElementById(id).textContent));
    }
    throttleInputType='adc';thMin=0;thMax=4095;_operatorCaptureBoot.throttle=calibrationFrameBoot;saveThrottle();const i2cSaved=sent;
    cfg.hardware.channel_registry.inputs.forEach(c=>Object.assign(c,{driver:7,min:.1,max:.3,invert:c.purpose==='idle'}));
    const dutyFrame={...live,throttle_input_type:'adc',idle_input_type:'adc',registry_inputs:[
      {id:'pot_th',raw:1500,healthy:true},{id:'pot_idle',raw:1500,healthy:true}
    ]};
    window.applyData(dutyFrame);
    const dutyRendered=['th-raw-label','cal-th-raw','cal-th-pct','idle-raw-label','cal-idle-raw','cal-idle-pct','idle-range-lo','idle-range-hi'].map(id=>document.getElementById(id).textContent);
    nextCalibrationFrame=async()=>{await new Promise(r=>setTimeout(r,30));return dutyFrame;};
    const dutyCaptured=await _captureInputAverage('idle_input_duty');
    _operatorCaptureBoot.throttle=_operatorCaptureBoot.idle=calibrationFrameBoot;
    thMin=500;thMax=1000;saveThrottle();const dutyThrottle=sent;
    idleMin=3000;idleMax=1000;saveIdle();const dutyIdle=sent;
    window.applyData({...dutyFrame,registry_inputs:dutyFrame.registry_inputs.map(c=>({...c,healthy:false}))});
    const dutyUnavailable=['cal-th-raw','cal-idle-raw','cal-idle-thr'].map(id=>document.getElementById(id).textContent);
    const dutyUnmeasured=Number.isNaN(operatorSignalRaw({registry_inputs:[{id:'pot_th',raw:0,healthy:true}]},'throttle','duty'));
    const [throttle,idle]=cfg.hardware.channel_registry.inputs;
    Object.assign(throttle,{driver:2,min:0,max:100,invert:false});
    idle.driver=8;
    const frequencyFrame={...dutyFrame,registry_inputs:[{id:'pot_th',raw:5001,healthy:true},{id:'pot_idle',value:1,healthy:true}]};
    window.applyData(frequencyFrame);
    const frequencyAndSwitch=['th-raw-label','cal-th-raw','cal-th-pct','idle-raw-label','cal-idle-raw','cal-idle-pct'].map(id=>document.getElementById(id).textContent);
    const switchCaptureHidden=getComputedStyle(document.getElementById('btn-idle-cap-min').parentElement).display==='none';
    const zeroFrequency={...frequencyFrame,registry_inputs:[{id:'pot_th',raw:1,healthy:true},{id:'pot_idle',value:1,healthy:false}]};
    window.applyData(zeroFrequency);
    const zeroAndUnavailable=['cal-th-raw','cal-idle-raw','cal-idle-thr'].map(id=>document.getElementById(id).textContent);
    nextCalibrationFrame=async()=>{await new Promise(r=>setTimeout(r,30));return zeroFrequency;};
    const frequencyCaptured=await _captureInputAverage('throttle_input_frequency');
    _operatorCaptureBoot.throttle=calibrationFrameBoot;
    thMin=0;thMax=10000;saveThrottle();const frequencySaved=sent;
    cfg.hardware.channel_registry.inputs.unshift(
      {id:'throttle',purpose:'generic',driver:7,pin:18,min:0,max:1},
      {id:'oil_pressure',purpose:'digital_switch',driver:9,i2c_reference_mv:5000},
      {id:'oil_pressure_main',purpose:'oil_pressure',driver:1,pin:34}
    );
    window.applyData({...frequencyFrame,registry_inputs:[
      {id:'throttle',healthy:true,raw:2500},...frequencyFrame.registry_inputs
    ]});
    const collision=[document.getElementById('th-raw-label').textContent,document.getElementById('cal-th-raw').textContent,
      registryCalibrationPatch('throttle',{}).channel_registry_calibration.id,
      registryCalibrationPatch('oil_pressure',{}).channel_registry_calibration.id,
      registryCalibrationPatch(registryInputById('oil_pressure'),{}).channel_registry_calibration.id,
      adcReferenceMv(registryInputById('oil_pressure')),adcReferenceMv('oil_pressure')];
    cfg.hardware.channel_registry.inputs.splice(0,3);
    sent=initialSent;
    cfg.hardware.channel_registry.inputs.forEach(c=>c.driver=1);
    cfg.hardware.channel_registry.inputs.unshift({id:'retired',purpose:'throttle',driver:1,installed:false});
    const retiredSkipped=operatorAdcRaw(d,'throttle')===4095;
    const missing=Number.isNaN(operatorAdcRaw({throttle_input_raw:157},'throttle'));
    return {retiredSkipped,cases,rendered,smoothed,i2cRendered,i2cSaved,dutyRendered,dutyCaptured,dutyThrottle,dutyIdle,dutyUnavailable,dutyUnmeasured,frequencyAndSwitch,switchCaptureHidden,zeroAndUnavailable,frequencyCaptured,frequencySaved,collision,physical,captured,sent,missing,badPercent:operatorPercent(NaN,0,4095),equalPercent:operatorPercent(5,5,5),normalPercent:operatorPercent(2048,82,4054)};
   });
   assert.deepEqual(result.rendered,['3300 mV','0 mV']);assert.deepEqual(result.physical,[4095,0]);assert.deepEqual(result.captured,[4095,0]);
   assert.deepEqual(result.smoothed,['4%','19%',2048,2048]);
   assert.equal(result.sent.settings.calibration.throttle_min_raw,82);assert.equal(result.sent.settings.calibration.throttle_max_raw,4054);
   assert.ok(Number.isInteger(result.sent.boot));
   assert.equal(result.sent.hw.channel_registry_calibration.min,82);assert.equal(result.sent.hw.channel_registry_calibration.max,4054);
   assert.deepEqual(result.i2cRendered,[['0 mV','0 mV','5000 mV','5000 mV'],['2501 mV','2501 mV','5000 mV','5000 mV'],['5000 mV','5000 mV','5000 mV','5000 mV']]);
   assert.equal(result.i2cSaved.settings.calibration.throttle_min_raw,82);assert.equal(result.i2cSaved.settings.calibration.throttle_max_raw,4054);
   assert.deepEqual(result.dutyRendered,['PWM duty','15.00%','25%','PWM duty','15.00%','75%','30.00%','10.00%']);
   assert.equal(result.dutyCaptured,1500);
   assert.deepEqual(result.dutyThrottle.hw.channel_registry_calibration,{id:'pot_th',min:.051,max:.0995,invert:false});
   assert.deepEqual(result.dutyIdle.hw.channel_registry_calibration,{id:'pot_idle',min:.102,max:.296,invert:true});
   assert.equal(result.dutyThrottle.settings,null);assert.equal(result.dutyIdle.settings,null);
   assert.deepEqual(result.dutyUnavailable,['NO SIGNAL','NO SIGNAL','—']);
   assert.ok(result.dutyUnmeasured);
   assert.deepEqual(result.frequencyAndSwitch,['Pulse frequency','50.00 Hz','50%','Switch state','ON','100%']);
   assert.ok(result.switchCaptureHidden);
   assert.deepEqual(result.zeroAndUnavailable,['0.00 Hz','N/A','—']);
   assert.equal(result.frequencyCaptured,0);
   assert.deepEqual(result.frequencySaved.hw.channel_registry_calibration,{id:'pot_th',min:2,max:99,invert:false});
   assert.equal(result.frequencySaved.settings,null);
   assert.deepEqual(result.collision,['Pulse frequency','50.00 Hz','pot_th','oil_pressure_main','oil_pressure',5000,3300]);
   assert.ok(result.retiredSkipped);
   for(const c of result.cases){
    assert.deepEqual(c.shown.map(v=>Math.round(v[0])),[0,50,100],JSON.stringify(c));
    assert.deepEqual(c.shown.map(v=>v[1]),['0%','50%','100%'],JSON.stringify(c));
    const fields=c.patch.hw.channel_registry_calibration;
    assert.ok(fields.min<fields.max);assert.equal(fields.invert,c.reversed);
    const cal=c.patch.settings.calibration;
    assert.equal(cal[c.purpose+'_min_raw']>cal[c.purpose+'_max_raw'],c.reversed);
   }
   assert.ok(result.missing);assert.equal(result.badPercent,null);assert.equal(result.equalPercent,null);assert.ok(Math.abs(result.normalPercent-49.5)<1);
   assert.deepEqual(errors,[]);await p.close();console.log(engine.name(),gzip?'gzip':'source','ADC, RC, PWM duty, frequency and switch readings, physical endpoint capture and saved deadbands passed');
  }}finally{await browser.close();}
 }
})().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
