const assert=require('node:assert/strict'),fs=require('node:fs');
const {gunzipSync}=require('node:zlib');
const {chromium,firefox,webkit}=require('playwright');
(async()=>{
 globalThis.OT_UI_SIM_PORT=14800+Math.floor(Math.random()*70);await import('./ui_mock_server.mjs');
 const base=`http://127.0.0.1:${globalThis.OT_UI_SIM_PORT}`;
 const config=fs.readFileSync('src/system/Config.cpp','utf8');
 const limits=Object.fromEntries([...config.matchAll(/validInt\(tools\["([^"]+)"\], (\d+), (\d+)\)/g)].map(m=>[m[1],[Number(m[2])/1000,Number(m[3])/1000]]));
 for(const [,min,max,keys] of config.matchAll(/validIntFields\(tools, (\d+), (\d+), \{([^}]+)\}/g))
  for(const [,key] of keys.matchAll(/"([^"]+)"/g)) limits[key]=[Number(min)/1000,Number(max)/1000];
 for(const [name,type] of Object.entries({chromium,firefox,webkit})){
  const browser=await type.launch({headless:true});
  try{for(const gzip of [false,true]){
   const p=await browser.newPage({viewport:{width:400,height:1000}}),errors=[],writes=[];
   p.on('pageerror',e=>errors.push(e.message));p.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/')&&!['GET','HEAD'].includes(r.method()))writes.push(r.method()+' '+r.url());});
   await p.addInitScript(()=>{for(const k of ['ot_beta_notice_ack_v1','ot_theme_onboarded_v1'])localStorage.setItem(k,'1');});
   if(gzip)await p.route(/\/(tools\.html|app\.js|style\.css|theme\.js)(?:\?.*)?$/,async r=>{
    const file=new URL(r.request().url()).pathname.split('/').pop();
    await r.fulfill({status:200,contentType:file.endsWith('.html')?'text/html':file.endsWith('.js')?'application/javascript':'text/css',body:gunzipSync(fs.readFileSync('data/'+file+'.gz'))});
   });
   await p.request.post(base+'/__sim/reset');await p.request.post(base+'/__sim/data',{data:{mode:'STANDBY',stop_switch_active:false,extra_cooldown_active:false}});
   await p.request.patch(base+'/api/hardware',{data:{actuators:{glow_plug:{enabled:true,type:2,pin:17,fuel_pin:16}},channel_registry:{version:2,inputs:[],outputs:[
    {id:'custom_glow',name:'Workshop heater',purpose:'glow_plug',role:'ignition',driver:5,pin:17},
    {id:'linked_heat',name:'Second heater <A>',purpose:'general_pwm',role:'generic',driver:5,pin:18,mirror_of:'custom_glow'},
    {id:'unused',name:'Removed output',purpose:'general_relay',role:'generic',driver:4,pin:19,installed:false},
    {id:'aux_free',name:'Drain valve',purpose:'general_relay',role:'generic',driver:4,pin:20},
    {id:'pump_a',name:'Auxiliary oil',purpose:'oil_pump',role:'oil_pump',driver:5,pin:21},
    {id:'pump_b',name:'Main lubrication',purpose:'oil_pump',role:'oil_pump',driver:5,pin:22},
    {id:'fuel_shutoff',name:'Fuel cutoff',purpose:'fuel_shutoff',role:'generic',driver:4,pin:23}
   ],bindings:[{key:'primary_oil_pump',channel:'pump_b'}]}}});
   await p.goto(base+'/tools.html');await p.waitForSelector('#linked-outputs-card');
   assert.deepEqual(await p.locator('[id^="card-REGISTRY_OUTPUT_TEST_"]').evaluateAll(a=>a.map(x=>x.id)),['card-REGISTRY_OUTPUT_TEST_3','card-REGISTRY_OUTPUT_TEST_4']);
   assert.match(await p.locator('#linked-outputs-card').innerText(),/Second heater <A> → Workshop heater/);
   assert.equal(await p.locator('#linked-outputs-card button').count(),0);assert.equal(await p.locator('#linked-outputs-card a').count(),0);
   // Exercise canonical migration preference, explicit ownership override and
   // multiple unbound devices rather than assuming every purpose is core-owned.
   assert.deepEqual(await p.evaluate(()=>{
    const c={id:'custom_fan',purpose:'cooling_fan',installed:true};
    const canonical={id:'cooling_fan',purpose:'cooling_fan',installed:true};
    return [registryCoreOutputOwner(c,[c]),registryCoreOutputOwner(c,[c,canonical]),registryCoreOutputOwner(c,[c,{...c,id:'fan_two'}])];
   }),[true,false,false]);
   // Every offered duration must agree with the actual firmware validator.
   await p.waitForFunction(()=>engineMode==='STANDBY');
   const open=id=>p.locator('#edit-'+id).click();
   const save=p.locator('#btn-save-test-settings');
   const commit=async()=>{await save.click();await p.locator('#test-editor').waitFor({state:'hidden'});};
   await p.locator('#btn-OIL_PRIME').click();
   await p.locator('#ot-dialog-check').check();
   await p.locator('#ot-dialog-confirm').click();
   const stop=p.locator('#card-OIL_PRIME .test-stop');
   await stop.click();
   await p.waitForFunction(()=>activeId===null);
   assert.equal((await (await p.request.get(base+'/__sim/state')).json()).commands.at(-1).cmd,'STOP');
   await p.reload();
   await p.locator('#btn-OIL_PRIME').click();
   await stop.click();
   await p.waitForFunction(()=>activeId===null);
   assert.equal(await p.locator('#ot-app-dialog.show').count(),0);
   await open('GLOW_TEST');
   const seconds=await p.locator('.test-setting[data-kind="seconds"]').evaluateAll(a=>a.map(x=>({key:x.dataset.key,min:Number(x.min),max:Number(x.max)})));
   for(const x of seconds)assert.deepEqual([x.min,x.max],limits[x.key],x.key);
   const glow=p.locator('[data-key="glow_test_ms"]');
   const before=writes.length;
   for(const value of ['','0','0.05','60.01']){
    await glow.fill(value);await save.click();assert.match(await p.locator('#test-settings-status').innerText(),/enter 0.1–60 seconds/);
    assert.equal(writes.length,before,'Invalid duration must not reach the ECU');
   }
   await glow.fill('0.1');await commit();await open('START_TEST');const percent=p.locator('[data-key="start_test_pct"]');
   await percent.fill('101');await save.click();assert.match(await p.locator('#test-settings-status').innerText(),/enter 0–100%/);assert.equal(writes.length,before+1);
   await percent.fill('0');await commit();await open('FUEL_SOL_TEST');
   await p.locator('[data-key="fuel_sol_test_ms"]').fill('0.05');await commit();
   await p.locator('#card-IDLE_TEST .tool-desc').click();
   await p.locator('[data-key="idle_test_ms"]').fill('15');
   await p.locator('[data-key="main_fuel_test_pct"]').fill('34');
   assert.ok(await p.locator('#btn-IDLE_TEST').isDisabled());await commit();
   await p.locator('#test-editor').waitFor({state:'hidden'});
   await p.locator('#tools-save-feedback').filter({hasText:'Saved'}).waitFor();
   const saved=await(await p.request.get(base+'/api/config')).json();assert.equal(saved.tools.glow_test_ms,100);assert.equal(saved.tools.fuel_sol_test_ms,50);assert.equal(saved.tools.start_test_pct,0);
   assert.equal(saved.tools.main_fuel_test_pct,34);
   assert.equal(saved.tools.idle_test_ms,15000);
   assert.match(await p.locator('#card-IDLE_TEST').innerText(),/34% for 15 s/);
   // Manual cooling is independent of the shutdown sequence.
   await p.evaluate(()=>{
    Object.assign(hwCfg.actuators,{starter:{enabled:true,type:1},oil_pump:{enabled:true,type:2},cool_fan:{enabled:true,type:1},oil_scavenge_pump:{enabled:false}});
    Object.assign(cfgData.tools,{extra_starter_pct:40,extra_oil_pct:30,extra_fan_pct:0});
    renderTools();openTestSettings('COOL_FAN_TEST');
   });
   const row=k=>p.locator('.test-setting-row').filter({has:p.locator('[data-key="extra_'+k+'_pct"]')});
   assert.equal(await p.locator('[data-key="oil_prime_pct"]').count(),0);
   assert.equal(await p.locator('[data-key="cool_fan_test_pct"]').count(),1);
   await open('OIL_PRIME');assert.equal(await p.locator('[data-kind=percent]').count(),0);await open('EXTRA_COOLDOWN');
   assert.equal(await row('scavenge').count(),0);
   assert.equal(await row('oil').locator('.test-setting').getAttribute('type'),'hidden');
   for(const k of ['starter','oil'])await row(k).getByRole('checkbox').uncheck();
   await row('fan').getByRole('checkbox').check();
   await row('fan').locator('.test-setting').fill('37.5');
   await save.click();await p.locator('#test-editor').waitFor({state:'hidden'});
   assert.equal(await p.evaluate(()=>extraCooldownDescription()),'Cooling fan 37.5%');
   const manual=await(await p.request.get(base+'/api/config')).json();
   assert.deepEqual(manual.sequence.shutdown,saved.sequence.shutdown);
   assert.deepEqual(['starter','oil','fan'].map(k=>manual.tools['extra_'+k+'_pct']),[0,0,37.5]);
   await p.locator('#edit-EXTRA_COOLDOWN').click();
   await row('fan').getByRole('checkbox').uncheck();
   await save.click();await p.locator('#test-editor').waitFor({state:'hidden'});
   assert.equal(await p.locator('#btn-EXTRA_COOLDOWN').isDisabled(),true);
   // Repeated settings refresh must not duplicate friendly output-name suffixes.
   assert.equal(await p.evaluate(()=>{syncDynamicToolText();syncDynamicToolText();return TOOLS.find(t=>t.id==='FUEL_PRIME').desc.split('Fitted output:').length-1;}),1);
   // A previous completion callback must not reset a restarted running card.
   await p.evaluate(()=>stopToolsTelemetry());await p.clock.install();
   await p.evaluate(()=>{const t=TOOLS.find(t=>t.id==='GLOW_TEST');t.durationMs=1000;startProgress(t);});
   await p.clock.runFor(1100);assert.equal(await p.locator('#state-GLOW_TEST').innerText(),'Done');
   await p.evaluate(()=>{const t=TOOLS.find(t=>t.id==='GLOW_TEST');t.durationMs=5000;startProgress(t);});
   await p.clock.runFor(2100);assert.equal(await p.locator('#state-GLOW_TEST').innerText(),'Active');
   assert.equal(await p.locator('#prog-GLOW_TEST').getAttribute('class'),'prog-fill running');
   await p.clock.runFor(5000);
   await p.reload();
   await p.locator('#edit-GLOW_TEST:not([disabled])').click();
   let submitted;
   const restart = async route => {
     if (route.request().method() !== 'PATCH') return route.continue();
     submitted = {body:route.request().postDataJSON(),ecu:new URL(route.request().url()).searchParams.get('ecu_id')};
     const response=await route.fetch();
     await route.fulfill({response,json:{...await response.json(),reboot:true}});
   };
   await p.route('**/api/config?*',restart);
   await p.evaluate(() => {
     const showReboot = window.OTShowRebootOverlay;
     window.OTShowRebootOverlay = options => showReboot({...options,seconds:3});
   });
   await glow.fill('2.5');
   await save.click();
   await p.locator('#reboot-overlay.show').waitFor();
   assert.deepEqual(submitted,{body:{tools:{glow_test_ms:2500}},ecu:'0123456789ab'});
   await p.clock.runFor(3200);
   await p.locator('#edit-GLOW_TEST:not([disabled])').click();
   assert.equal(await glow.inputValue(),'2.5');
   await p.route('**/api/config',route=>route.fulfill({status:500,json:{error:'test load failure'}}));
   await p.reload();
   await p.getByText('Tool settings and fitted hardware could not be loaded.',{exact:false}).waitFor();
   assert.equal(await p.locator('.tool-edit').count(),0);
   assert.deepEqual(errors,[]);await p.close();
   console.log(`${name} ${gzip?'gzip':'source'}: firmware-matched setting limits, no invalid writes, linked/removed/core ownership, escaped names and restart countdown passed`);
  }}finally{await browser.close();}
 }
 process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
