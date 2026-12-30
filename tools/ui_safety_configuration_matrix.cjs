const assert=require('node:assert/strict');
const {chromium,firefox,webkit}=require('playwright');
(async()=>{
 globalThis.OT_UI_SIM_PORT=18600+Math.floor(Math.random()*100);await import('./ui_mock_server.mjs');const base=`http://127.0.0.1:${OT_UI_SIM_PORT}`;
 for(const engine of [chromium,firefox,webkit])for(const compressed of [false,true]){
  const browser=await engine.launch();try{
   const page=await browser.newPage({viewport:{width:1280,height:960}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.addInitScript(()=>{for(const k of ['ot_beta_notice_ack_v1','ot_theme_onboarded_v1'])localStorage.setItem(k,'1');});
   globalThis.OT_UI_PACKAGED_ASSETS=compressed;
   await page.request.post(base+'/__sim/reset');await page.request.post(base+'/__sim/data',{data:{mode:'STANDBY',dev_mode:false,stop_switch_active:false,extra_cooldown_active:false}});
   const statusResponse = page.waitForResponse(base + '/api/status');
   await page.goto(base+'/safety.html');await page.waitForFunction(()=>document.querySelector('#cf-sf_p1en'));
   const matrix=await page.evaluate(()=>{
    const menuCards=()=>[...document.querySelectorAll('#cfg-jump option')].filter(o=>o.value&&!document.getElementById('cfg-jump-wrap').hidden).map(o=>configCards()[o.value]);
    const originalHw=JSON.parse(JSON.stringify(hwCfg)),originalCfg=JSON.parse(JSON.stringify(cfg));
    const purposes=[...new Set(originalHw.channel_registry.inputs.map(r=>r.purpose))];
    const cases=[{name:'all',inputs:purposes},{name:'none',inputs:[]},{name:'removed',inputs:[],remove:true},{name:'unassigned channels',inputs:[],invalid:true},...purposes.map(p=>({name:p,inputs:[p]})),
     {name:'TOT and TIT / TOT selected',inputs:['tot','tit'],source:1},{name:'TOT and TIT / TIT selected',inputs:['tot','tit'],source:2},
     {name:'no outputs',inputs:purposes,noOutputs:true},{name:'low oil switch only',inputs:['low_oil_switch']},{name:'zero oil switch only',inputs:['oil_zero_switch']},
     {name:'general oil pressure protection',inputs:purposes,oilLoop:false},{name:'second oil pump monitored',inputs:['oil_flow'],secondFlow:true}];
    const expectedFields=ALL_CONFIG_SCHEMA.filter(s=>WORKSPACE_GROUPS.find(g=>g.id==='safety').sections.includes(s.title)).flatMap(s=>s.fields.map(f=>f.key));
    const check=(condition,message)=>{if(!condition)throw Error(message);};
    let checks=0;
    for(const item of cases){
     hwCfg=JSON.parse(JSON.stringify(originalHw));cfg=JSON.parse(JSON.stringify(originalCfg));isLocked=false;runtimeMode='STANDBY';_cfgDirty=false;
     for(const p of ['low_oil_switch','oil_zero_switch'])hwCfg.channel_registry.inputs.push({id:p,name:p,purpose:p,role:p,driver:0,pin:35,installed:false});
     hwCfg.channel_registry.inputs.forEach(r=>r.installed=item.inputs.includes(r.purpose));
     if(item.remove)hwCfg.channel_registry.inputs=[];
     if(item.invalid)hwCfg.channel_registry.inputs.forEach(r=>Object.assign(r,{installed:true,pin:-1,spi_clk:-1,spi_cs:-1,spi_miso:-1,i2c_address:0,device_channel:-1}));
     hwCfg.channel_registry.outputs.forEach(r=>{r.installed=!item.noOutputs&&item.name!=='none'&&item.name!=='removed';r.has_flow_monitor=false;});
     if(item.secondFlow)hwCfg.channel_registry.outputs.push({id:'second_oil',name:'Second oil pump',purpose:'oil_pump',driver:5,pin:22,installed:true,has_flow_monitor:true});
     if(item.oilLoop===false)hwCfg.controllers.oil_loop=false;
     cfg.safety.egt_source=item.source||0;
     for(const field of ALL_CONFIG_SCHEMA.flatMap(s=>s.fields))if(field.key.startsWith('pb_')&&field.key.endsWith('e'))setPath(cfg,field.path,1);
     renderForm(true);refreshFeatureCachesFromHardware();_applyAllVisibility();
     for(const mode of ['configured','explore']){
      setWorkspaceFilter(mode);const group=document.querySelector('[data-group="safety"]');group.open=true;group.querySelectorAll('details').forEach(d=>d.open=true);
      const pressureOwned=hwCfg.controllers.oil_loop===true&&item.inputs.includes('oil_pressure')&&!item.noOutputs;
      for(const key of expectedFields){const expectedCount=key==='oil_rm'&&pressureOwned?0:1;check(document.querySelectorAll('#cf-'+key).length===expectedCount,item.name+': missing/duplicate or ignored field '+key);checks++;}
      const fitted=p=>item.inputs.includes(p);
      const expected={n1:fitted('n1_speed'),n2:fitted('n2_speed'),egt:fitted('tot')||fitted('tit'),p1:fitted('p1_pressure'),p2:fitted('p2_pressure'),torque:fitted('torque')};
      for(const [key,available] of Object.entries(expected)){
       const card=group.querySelector(`[data-protection="${key}"]`),hidden=card.classList.contains('filter-hidden');
       // A shutdown left on without its sensor stays visible, says why, and can be turned off.
       const orphan=card.querySelector('[data-safety-available="false"]:has(input:checked)');
       check(hidden===(mode==='configured'&&!available&&!orphan),item.name+'/'+mode+': card '+key);
       if(orphan)check(!available&&orphan.textContent.includes('Not available: ')&&!orphan.querySelector('input').disabled,item.name+': enabled protection without hardware '+key);
       check(menuCards().includes(card)===!hidden,item.name+': menu/card mismatch '+key);checks++;
      }
      for(const input of group.querySelectorAll('.cfg-field[data-hardware-unavailable="1"] input[type="checkbox"]')){check(input.checked||input.disabled,item.name+': unfitted activation editable '+input.id);checks++;}
      if(mode==='configured')for(const field of group.querySelectorAll('.cfg-field[data-hardware-unavailable="1"]')){check(field.classList.contains('filter-hidden'),item.name+': unavailable field visible '+field.dataset.key);checks++;}
      for(const part of group.querySelectorAll('.protection-part:not(.filter-hidden),.startup-trip-card:not(.filter-hidden)')){check(!!part.querySelector('.cfg-field:not(.filter-hidden),[data-safety-available="false"] input:checked'),item.name+': empty subsection');checks++;}
      check(document.querySelector('#cf-rh_jt').closest('.cfg-field').dataset.hardwareUnavailable===String(!(fitted('n1_speed')||fitted('n2_speed'))?1:0),item.name+': RPM-health availability');
      if(item.name.includes('oil switch')&&mode==='configured'){
       const key='low_oil',card=group.querySelector(`[data-protection="${key}"]`);
       check(!card.classList.contains('filter-hidden')&&!card.closest('.cfg-section').classList.contains('filter-hidden'),item.name+': switch safety hidden');
       check(!card.querySelector('[data-safety-key] input').disabled,item.name+': switch toggle unavailable');
       check(card.textContent.includes('20 ms debounce'),item.name+': switch guidance missing');
      }
      if(mode==='configured'&&pressureOwned&&!fitted('low_oil_switch')&&!fitted('oil_zero_switch')){
       const was=hwCfg.safety.low_oil;hwCfg.safety.low_oil=true;renderForm(true);refreshFeatureCachesFromHardware();_applyAllVisibility();setWorkspaceFilter(mode);
       check(document.querySelector('[data-protection="low_oil"]').classList.contains('filter-hidden'),item.name+': unused oil switch protection shown');checks++;
       hwCfg.safety.low_oil=was;renderForm(true);refreshFeatureCachesFromHardware();_applyAllVisibility();setWorkspaceFilter(mode);
      }
      if(item.secondFlow)check(document.querySelector('#cf-oil_ufs').closest('.cfg-field').dataset.hardwareUnavailable==='0','second pump monitor missed');
     }
    }
    return {cases:cases.length,fields:expectedFields.length,checks};
   });
   const staged=await page.evaluate(()=>{
    const menuCards=()=>[...document.querySelectorAll('#cfg-jump option')].filter(o=>o.value&&!document.getElementById('cfg-jump-wrap').hidden).map(o=>configCards()[o.value]);
    hwCfg.channel_registry.inputs.push({id:'review_tot',name:'Review TOT',purpose:'tot',role:'temperature',driver:1,pin:34,installed:true});
    cfg.sequence.startup.startup_egt_guard_enabled=true;cfg.sequence.startup.startup_egt_immediate_enabled=false;cfg.sequence.startup.startup_egt_dwell_enabled=false;
    renderForm(true);refreshFeatureCachesFromHardware();_applyAllVisibility();setWorkspaceFilter('configured');
    const missing=document.querySelector('[data-startup-guard-state]').textContent,before=document.querySelector('[data-protection-active-count]').textContent;
    document.getElementById('cf-sf_st_en').checked=true;document.getElementById('cf-sf_st').value='900';refreshStartupGuardUi();
    const ready=document.querySelector('[data-startup-guard-state]').textContent,after=document.querySelector('[data-protection-active-count]').textContent;
    setConfigSearch('nothing-matches-this-search');const emptyMenu=menuCards().length===0;
    setConfigSearch('');setWorkspaceFilter('changed');const changedMenu=menuCards().every(card=>!card.classList.contains('filter-hidden'));
    setWorkspaceFilter('explore');return {missing,before,ready,after,emptyMenu,changedMenu};
   });
   assert.match(staged.missing,/needs setup/);assert.match(staged.ready,/ON/);assert.equal(parseInt(staged.after),parseInt(staged.before)+1);assert.ok(staged.emptyMenu&&staged.changedMenu);
   await page.setViewportSize({width:390,height:844});await page.evaluate(()=>{setWorkspaceFilter('explore');document.querySelector('[data-group="safety"]').open=true;});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'mobile overflow');
   // Finish the controller heartbeat before WebKit tears down this document.
   const status = await statusResponse;
   assert.equal(status.status(), 200);
   assert.equal((await status.json()).mode, 'STANDBY');
   await page.evaluate(() => window.dispatchEvent(new Event('ot:navigation-prepare')));
   await page.waitForFunction(() => !_statusHeartbeatInFlight);
   assert.deepEqual(errors, []);
   await page.goto(base+'/index.html');await page.waitForFunction(()=>typeof renderAdditionalSensorViews==='function');
   const bars=await page.evaluate(()=>{
    _sensorRanges={};const d={has_p1:true,has_p2:true,has_torque:true,p1:0,p2:0,torque:0,p1_healthy:true,p2_healthy:true,torque_healthy:true,p1_trip_bar:10,p2_trip_bar:10,torque_trip_nm:100,trip_enabled:0};
    const rows=[];for(const fraction of [0,.5,.85,.975,1,1.1]){d.p1=d.p2=fraction*10;d.torque=fraction*100;renderAdditionalSensorViews(d,false);
     for(const key of ['p1','p2','torque']){const card=document.getElementById(key+'-card'),track=card.querySelector('.sensor-view-track'),marker=track.querySelector('.sensor-limit-marker');rows.push({fraction,key,color:track.querySelector('.gauge-bar').style.background,expected:shutdownGaugeColor(fraction),marker:marker.style.left,visible:!marker.hidden,advisory:track.title.includes('Advisory')});}}
    _unitPrefs.press='psi';renderAdditionalSensorViews(d,false);const psi={position:document.querySelector('#p1-card .sensor-limit-marker').style.left,text:document.querySelector('#p1-card .sensor-view-scale').textContent};
    _sensorRanges.p1={min:0,max:20};renderAdditionalSensorViews(d,false);const manual=document.querySelector('#p1-card .sensor-limit-marker').style.left;
    d.p1_healthy=false;renderAdditionalSensorViews(d,false);const unhealthy=document.querySelector('#p1-card .sensor-view-track .gauge-bar').style.width;
    _sensorRanges={};d.p1_trip_bar=0;renderAdditionalSensorViews(d,false);const auto={hidden:document.querySelector('#p1-card .sensor-limit-marker').hidden,text:document.querySelector('#p1-card .sensor-view-scale').textContent};
    return {rows,psi,manual,unhealthy,auto};
   });
   for(const row of bars.rows){assert.equal(row.color,row.expected,JSON.stringify(row));assert.equal(row.marker,'90%');assert.ok(row.visible&&row.advisory);}
   // Stripes mark the shutdown side: above a maximum, below a monitored minimum.
   const zones=await page.evaluate(()=>{
    _sensorRanges={};const d={has_p1:true,p1:5,p1_healthy:true,p1_trip_bar:10,trip_enabled:1,has_oil_press:true,oil:3,oil_healthy:true,
     oil_running_min:2,oil_running_min_active:true,oil_running_min_modes:2,has_batt_voltage:true,batt_voltage:12,batt_healthy:true,batt_volt_min:10,batt_volt_min_active:true};
    const zone=id=>{const z=document.querySelector(id+' .sensor-limit-zone');return z.hidden?null:[parseFloat(z.style.left),100-parseFloat(z.style.right)];};
    const marker=id=>{const m=document.querySelector(id+' .sensor-limit-marker');return m.hidden?null:parseFloat(m.style.left);};
    const out={};for(const mode of ['STANDBY','STARTUP','RUNNING','SHUTDOWN']){renderAdditionalSensorViews({...d,mode},false);out[mode]={oil:zone('#oil-card'),oilMarker:marker('#oil-card'),p1:zone('#p1-card'),batt:zone('#batt-card'),battMarker:marker('#batt-card')};}
    renderAdditionalSensorViews({...d,mode:'RUNNING',trip_enabled:0},false);out.advisory=zone('#p1-card');return out;
   });
   await page.waitForFunction(()=>_lastData?.has_oil_temp!==undefined); // the first complete reading has arrived
   const oilTemperature=await page.evaluate(()=>{const d={mode:'STANDBY',has_oil_temp:true,oil_temp:78,oil_temp_limit:115,oil_temp_limit_active:true};
    const read=()=>document.getElementById('oil-temp').textContent;applyData({...d,oil_temp_healthy:true});const good=read();applyData({...d,oil_temp_healthy:false});return [good,read()];});
   assert.deepEqual(oilTemperature,['78','—'],'a failed oil temperature sensor must not leave a plausible reading');
   for(const mode of ['STANDBY','STARTUP','RUNNING','SHUTDOWN']){assert.deepEqual(zones[mode].p1,[90,100]);assert.equal(zones[mode].batt[0],0);assert.ok(Math.abs(zones[mode].batt[1]-zones[mode].battMarker)<.01);}
   assert.equal(zones.STARTUP.oil[0],0);assert.ok(Math.abs(zones.STARTUP.oil[1]-zones.STARTUP.oilMarker)<.01);
   assert.equal(zones.STANDBY.oilMarker,null);assert.equal(zones.RUNNING.oil,null,'a minimum that is not monitored while running is advisory');
   assert.ok(zones.RUNNING.oilMarker>0);assert.equal(zones.SHUTDOWN.oilMarker,null,'pressure falls normally while the engine stops');assert.equal(zones.advisory,null);
   assert.equal(bars.psi.position,'90%');assert.match(bars.psi.text,/PSI/);assert.equal(bars.manual,'50%');assert.equal(bars.unhealthy,'0%');assert.ok(bars.auto.hidden);assert.match(bars.auto.text,/auto/);assert.deepEqual(errors,[]);
   console.log(engine.name(),compressed?'compressed':'source',JSON.stringify(matrix),'pressure/torque colours, marker positions, advisory state, manual/auto range, unhealthy readings and mobile passed');
  }finally{await browser.close();}
 }
})().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
