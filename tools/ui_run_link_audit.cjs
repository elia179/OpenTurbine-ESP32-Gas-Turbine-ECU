const assert=require('node:assert/strict'),fs=require('node:fs'),{gunzipSync}=require('node:zlib'),{chromium,firefox,webkit}=require('playwright');
(async()=>{globalThis.OT_UI_SIM_PORT=18917;await import('./ui_mock_server.mjs');const base='http://127.0.0.1:18917';
for(const engine of [chromium,firefox,webkit])for(const compressed of [false,true]){const b=await engine.launch();try{const p=await b.newPage({viewport:{width:1280,height:960}}),errors=[];p.on('pageerror',e=>errors.push(e.message));await p.addInitScript(()=>{for(const k of ['ot_beta_notice_ack_v1','ot_theme_onboarded_v1'])localStorage.setItem(k,'1');});if(compressed)await p.route(/\/(app\.js|log\.html|index\.html|style\.css|theme\.js)(?:\?.*)?$/,async r=>{const file=new URL(r.request().url()).pathname.split('/').pop();await r.fulfill({status:200,contentType:file.endsWith('.html')?'text/html':file.endsWith('.js')?'application/javascript':'text/css',body:gunzipSync(fs.readFileSync('data/'+file+'.gz'))});});
await p.request.post(base+'/__sim/reset');await p.goto(base+'/index.html');await p.waitForFunction(()=>typeof _lastData!=="undefined"&&_lastData&&document.querySelector('#throttle-demand')?.textContent!=='—');await p.evaluate(async()=>{_telemetryPauseDepth++;if(!await waitForGlobalTelemetryIdle(4000))throw new Error('Telemetry did not settle before isolated rendering checks');stopGlobalTelemetry();});
await p.evaluate(()=>applyData({..._lastData, mode:'STARTUP', seq_block_total:6, seq_block_idx:1, current_block:'TimedDelay',seq_wait_reason:'5 s delay',seq_elapsed_s:0}));
assert.equal(await p.locator('#seq-step-text').textContent(),'2 / 6');
assert.equal(await p.locator('#seq-block-name').textContent(),'5 s delay');
await p.waitForFunction(()=>/^0\.[1-9] s$/.test(document.querySelector('#seq-wait-reason').textContent),null,{timeout:2500});
await p.evaluate(()=>applyData({seq_block_idx:2,current_block:'custom_123',block_label:'Starter deactivate',seq_wait_reason:'Boost pressure 0.1 bar',seq_elapsed_s:1.2}));
assert.match(await p.locator('#seq-wait-reason').textContent(),/1\.\d s · Boost pressure/);
assert.equal(await p.locator('#seq-timeline-strip').textContent(),'5 s delay');
await p.evaluate(()=>{
  _prevMode=null; // First telemetry on returning to Dashboard mid-run.
  applyData({mode:'RUNNING'});
  applyData({mode:'SHUTDOWN'});
  applyData({mode:'STANDBY',last_run_seconds:243});
});
assert.match(await p.locator('#run-summary-stats').textContent(),/4m 3s/);
let events=[];
await p.route('**/api/log',r=>r.fulfill({json:events}));
for (const type of ['empty','normal','fault']){
 if(type!=='empty') {
   // Drain the log poll before forcing the next fixture. The real summary link
   // below must still work with dashboard telemetry active.
   await p.evaluate(async()=>{
     stopGlobalTelemetry();
     if(!await waitForGlobalTelemetryIdle(4000))throw Error('Log polling did not settle');
   });
   await p.goto(base+'/index.html');
 }
 await p.waitForFunction(()=>!!window._lastData || typeof _lastData!=='undefined' && !!_lastData);
 const fault=type==='fault';
 events=type==='empty'?[]:[{ev:'START_ATTEMPT',t:fault?92:81},
 {ev:'BLOCK_ENTER',block:'SetOutput',label:'Ignition ON',t:92},
 {ev:'BLOCK_EXIT',block:'SetOutput',res:'ok',t:92},
 {ev:'BLOCK_ENTER',block:'SetOutput',label:'Pilot Fuel 25.5%',t:92},
 {ev:'BLOCK_EXIT',block:'SetOutput',res:'ok',t:92},{ev:fault?'FAULT_SHUTDOWN':'NORMAL_SHUTDOWN',t:92,code:fault?'LOW_OIL':''},{ev:'BLOCK_EXIT',t:92}];
 await p.evaluate(f=>_showRunSummary({..._lastData,mode:f?'FAULT':'STANDBY',uptime_s:94},f?0:13000),fault);
 await p.locator(fault?'#run-summary-title':'#run-summary-stats').click();
 await p.waitForURL(/log[.]html.*#latest/,{timeout:5000});
 await p.locator(type==='empty'?'#runs-container:has-text("No engine runs")':'#run-det-0.open').waitFor({timeout:5000});
 if(type!=='empty')assert.match(await p.locator('#run-det-0').innerText(),/Ignition ON.*Pilot Fuel 25[.]5%/s);
}
assert.deepEqual(errors,[]);
console.log(engine.name(),compressed,'completed-run link and missing run passed');
}finally{await b.close();}}})().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
