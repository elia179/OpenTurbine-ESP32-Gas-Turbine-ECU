const assert=require('node:assert/strict'),fs=require('node:fs'),{gunzipSync}=require('node:zlib'),{chromium,firefox,webkit}=require('playwright');
(async()=>{globalThis.OT_UI_SIM_PORT=18776;await import('./ui_mock_server.mjs');const base='http://127.0.0.1:18776';
for(const engine of [chromium,firefox,webkit])for(const compressed of [false,true]){const b=await engine.launch();try{const p=await b.newPage({viewport:{width:1280,height:960}}),errors=[];p.on('pageerror',e=>errors.push(e.message));await p.addInitScript(()=>{for(const k of ['ot_beta_notice_ack_v1','ot_theme_onboarded_v1'])localStorage.setItem(k,'1');});if(compressed)await p.route(/\/(app\.js|index\.html|style\.css|theme\.js)(?:\?.*)?$/,async r=>{const file=new URL(r.request().url()).pathname.split('/').pop();await r.fulfill({status:200,contentType:file.endsWith('.html')?'text/html':file.endsWith('.js')?'application/javascript':'text/css',body:gunzipSync(fs.readFileSync('data/'+file+'.gz'))});});
await p.request.post(base+'/__sim/reset');await p.goto(base+'/index.html');await p.waitForFunction(()=>typeof _lastData!=="undefined"&&_lastData&&document.querySelector('#throttle-demand')?.textContent!=='—');await p.evaluate(async()=>{_telemetryPauseDepth++;if(!await waitForGlobalTelemetryIdle(4000))throw new Error('Telemetry did not settle before isolated rendering checks');stopGlobalTelemetry();});
const apply=async d=>p.evaluate(d=>applyData(d),d);
for(const mode of ['STANDBY','STARTUP','RUNNING','SHUTDOWN','FAULT']){await apply({mode,has_throttle:true,has_oil_pump:true,oil_pct:32,oil_demand:0,fuel_pump_min_pct:10,fuel_idle_max_pct:20,oil_pump_on_pct:100,throttle_command_owner:'Main Fuel',oil_command_owner:'Oil Circuit 1',prop_pitch_command_owner:'Pitch control',throttle_feedback_inhibited:false});assert.equal(await p.locator('#throttle-startup-range-row').count(),0);assert.equal(await p.locator('#oil-startup-setting-note').count(),0);assert(await p.locator('#throttle-floor-row').isVisible());assert(!(await p.locator('#oil-target-row').isVisible()));assert.match(await p.locator('#throttle-command-details').textContent(),/Main Fuel/);}
for(const [code,reason] of [[1,/RAM/],[8,/fields/]]){
 await apply({session_logger_healthy:false,session_logger_error:code,session_dropped_rows:0});
 assert.match(await p.locator('#logging-health-text').innerText(),reason);
}
await apply({session_logger_healthy:true,session_logger_error:0});
for(const loss of [true,false,true]){
 await apply({mode:'RUNNING',limp_mode:true,auto_limp:true,feedback_lost:loss,limp_override_sensor:null,limp_throttle_cap:35});
 assert.match(await p.locator('#limited-run-banner').innerText(),loss?/loss.*35%/:/recovered.*35%/);
}
await apply({auto_limp:false,feedback_lost:false});
for(const mode of ['STARTUP','RUNNING']){await apply({mode,has_tot:true,egt_source:1,tot_healthy:false,has_n1:true,n1_healthy:false,limp_mode:true,limp_override_sensor:'engine temperature',throttle_feedback_inhibited:false});assert(!(await p.locator('#throttle-feedback-inhibit-note').isVisible()));await apply({throttle_feedback_inhibited:true});assert(await p.locator('#throttle-feedback-inhibit-note').isVisible());assert.match(await p.locator('#throttle-feedback-inhibit-note').textContent(),/required feedback/);await apply({throttle_feedback_inhibited:false});assert(!(await p.locator('#throttle-feedback-inhibit-note').isVisible()));}
await apply({mode:'STANDBY',throttle_feedback_inhibited:true});assert(!(await p.locator('#throttle-feedback-inhibit-note').isVisible()));
assert.equal(await p.evaluate(()=>decodeCompactTelemetry({cv:2,v:Array(50).fill(0),m:2,h:4}).throttle_feedback_inhibited),true);assert.equal(await p.evaluate(()=>decodeCompactTelemetry({cv:2,v:Array(50).fill(0),m:2,h:0}).throttle_feedback_inhibited),false);
const pressure=p.locator('#oil-card'),links=pressure.locator('.dashboard-card-links');
await apply({has_oil_press:true,oil:2.1,oil_healthy:true,has_oil_pump:true,oil_demand:2,min_oil:.8});
assert.equal(await pressure.locator('details').evaluate(el=>el.open),false);
for(const id of ['#oil-target-row','#oil-min-bar-row','.dashboard-card-links'])assert.equal(await pressure.locator(id).isVisible(),false,id);
await pressure.locator('#oil').click();
assert(await links.isVisible());
await apply({oil_min_bar:1.8,min_oil:null});assert(!(await p.locator('#oil-min-bar-row').isVisible()));
await apply({min_oil:0});assert(await p.locator('#oil-min-bar-row').isVisible());assert.equal(await p.locator('#oil-min-bar-val').textContent(),'0.0');
await apply({min_oil:.8});assert.equal(await p.locator('#oil-min-bar-val').textContent(),'0.8');assert.match(await p.locator('#oil-min-bar-row').textContent(),/run minimum/);
await apply({min_oil:null});assert(!(await p.locator('#oil-min-bar-row').isVisible()));
await apply({mode:'RUNNING',has_oil_pump:false,oil_demand:2});assert(!(await p.locator('#oil-target-row').isVisible()));await apply({has_oil_pump:true});assert(await p.locator('#oil-target-row').isVisible());assert.match(await p.locator('#oil-target-row').textContent(),/pressure target/);
await pressure.locator('#oil').click();
await apply({has_oil_pump:true,oil_demand:2.4,min_oil:.8});
assert.equal(await links.isVisible(),false);
assert.equal(await p.locator('#oil-target-row').isVisible(),false);
assert.equal(await p.locator('#oil-min-bar-row').isVisible(),false);
await apply({throttle_command_owner:'',oil_command_owner:'',prop_pitch_command_owner:''});assert.match(await p.locator('#throttle-command-details').textContent(),/Unavailable/);assert(!/Main Fuel/.test(await p.locator('#throttle-output-card').getAttribute('title')));assert.match(await p.locator('#oil-command-details').textContent(),/Unavailable/);assert.match(await p.locator('#adv-pitch').getAttribute('title'),/Unavailable/);
await apply({has_governor:true,governor_mode:'throttle',governor_target_rpm:85000,governor_controller_state:'Off',dynamic_idle_enabled:true,idle_target:1.5,idle_target_unit:'bar'});assert.match(await p.locator('#governor-card').textContent(),/configured target/);assert.match(await p.locator('#gov-mode').getAttribute('title'),/When active/);assert.match(await p.locator('#throttle-di-wrap').textContent(),/configured target/);assert.equal(await p.locator('#throttle-di-unit').textContent(),await p.evaluate(()=>dispPressUnit()));
for(const width of [1280,800,390]){await p.setViewportSize({width,height:960});assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));}
for(const width of [1280,800,390]){
  await p.setViewportSize({width,height:960});
  const base={mode:'RUNNING',has_throttle:true,has_oil_pump:true,has_n1:true,n1_healthy:true,rpm_limit:100000,rpm_limit_active:false,n1:60000,oil_demand:0,min_oil:null,oil_failsafe_active:false,oil_flow_warning:false,standby_oil_feed_active:false,throttle_feedback_inhibited:false};
  const bounds=()=>p.evaluate(()=>Object.fromEntries(['n1-card','oil-card','oil-output-card','throttle-output-card'].map(id=>[id,document.getElementById(id)?.getBoundingClientRect().height||0])));
  await apply(base);const before=await bounds();
  const stable=async reason=>{
    const after=await bounds();
    // Firefox reports tiny float differences when the page shifts vertically.
    for(const [id,height] of Object.entries(before))
      assert(Math.abs(height-after[id])<0.01,reason+' ('+id+': '+height+' to '+after[id]+')');
  };
  await apply({...base,n1:95000,oil_demand:4,min_oil:3,oil_failsafe_active:true,oil_flow_warning:true,standby_oil_feed_active:true,throttle_feedback_inhibited:true});
  await stable('Live warnings and targets must preserve card heights');
  assert(!(await p.locator('#n1-approach-warn').isVisible()));
  await apply({...base,n1_healthy:false});await stable('Missing readings must preserve card heights');
}
assert.deepEqual(errors,[]);console.log(engine.name()+' '+(compressed?'gzip':'source')+': unused startup presets absent, physical minimum visible, actual feedback hold flag and compact bit, conditional pressure target, cleared owners, configured targets and mobile passed');
}finally{await b.close();}}})().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
