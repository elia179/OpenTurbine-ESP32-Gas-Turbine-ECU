const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium,firefox,webkit}=require('playwright');const {gunzipSync}=require('node:zlib');
const {latestPcbFixture,discovery}=require('./latest_pcb_fixture.cjs');
(async()=>{globalThis.OT_UI_SIM_PORT=15139;globalThis.OT_UI_SIM_I2C_DISCOVERY=discovery;await import('./ui_mock_server.mjs');const base='http://127.0.0.1:15139';
for(const engine of [chromium,firefox,webkit])for(const packed of [false,true]){const b=await engine.launch();try{const p=await b.newPage({viewport:{width:1024,height:768}}),errors=[];p.on('pageerror',e=>errors.push(e.message));
if(packed)await p.route(/\/(index\.html|hardware\.html|tools\.html|controllers\.html|theme\.js|app\.js|style\.css)(?:\?.*)?$/,r=>{const name=new URL(r.request().url()).pathname.slice(1);return r.fulfill({status:200,contentType:name.endsWith('html')?'text/html':name.endsWith('js')?'application/javascript':'text/css',body:gunzipSync(fs.readFileSync('data/'+name+'.gz'))});});
await p.request.post(base+'/__sim/reset');
const initial=await(await p.request.get(base+'/__sim/state')).json();await p.request.post(base+'/api/ecu_config',{data:latestPcbFixture(initial)});await p.request.post(base+'/__sim/data',{data:{mode:'STANDBY',config_locked:false,stop_switch_active:false}});
await p.goto(base+'/controllers.html');await require('./save_controls_helper.cjs').waitForEditorBaseline(p,'controllers');
await p.locator('[data-group="safety"]>summary').click();const link=p.locator('[data-protection-target="batt_low"]');await link.waitFor({state:'visible'});await link.click();const voltage=p.locator('[data-protection="batt_low"]');assert.equal(await voltage.getAttribute('open'),'');assert.match(await voltage.textContent(),/Low supply voltage shutdown/);assert.equal(await p.locator('#cf-sf_bv').isVisible(),true);
await p.goto(base+'/hardware.html');await require('./save_controls_helper.cjs').waitForEditorBaseline(p,'hardware');assert.equal(await p.evaluate(()=>registryRoot().inputs.filter(c=>['start_switch','stop_switch'].includes(c.purpose)&&c.pullup).length),2);await p.locator('#btn-edit-comms').click();assert.equal(await p.locator('#hardware-comms-summary .registry-status-disabled').count()>0,true);assert.equal(await p.locator('[data-pcb-indicator="status_led"] .registry-status-ok').count(),1,await p.locator('[data-pcb-indicator="status_led"]').innerText());await p.evaluate(()=>{const m=pcbProfile.ports.find(p=>p.id==='fault_led').modes[0];cfg._i2c_discovery.devices.find(d=>Number(d.address)===Number(m.i2c_address)).present=false;renderRegistryInventory();});assert.equal(await p.locator('[data-pcb-indicator="fault_led"] .registry-status-error').count(),1);await p.goto(base+'/tools.html');await p.waitForFunction(()=>typeof TOOLS!=='undefined'&&TOOLS.some(t=>t.configKey==='tools.status_led_test_ms'));await p.waitForFunction(()=>toolsTelemetryAvailable);await p.evaluate(()=>openTestSettings(TOOLS.find(t=>t.configKey==='tools.status_led_test_ms').id));
const modal=p.locator('#test-editor');
await modal.locator('[data-key="status_led_test_ms"]').fill('2.5');

const toolsPatch=/\/api\/config(?:\?.*)?$/;
let confirmRequested;
const confirmationRequested=new Promise(resolve=>{confirmRequested=resolve;});
await p.route('**/api/status?apply_generation=29',route=>{confirmRequested(route);});
await p.route(toolsPatch,async route=>{
 if(route.request().method()!=='PATCH')return route.continue();
 const response=await route.fetch();
 await route.fulfill({response,json:{ok:true,saved:true,applying:true,apply_generation:29,apply_boot:12}});
});
await modal.getByRole('button',{name:'Save',exact:true}).click();
const awaitingConfirmation=await confirmationRequested;
assert.equal(await modal.isVisible(),true);
assert.match(await modal.locator('#test-settings-status').textContent(),/applying/);
await awaitingConfirmation.fulfill({json:{boot_count:12,apply_result:'applied'},
 headers:{'X-OpenTurbine-ECU':'0123456789ab'}});
await modal.waitFor({state:'hidden'});
await p.locator('#tools-save-feedback').filter({hasText:'Saved and applied'}).waitFor();
await p.unroute(toolsPatch);
await p.evaluate(()=>openTestSettings(TOOLS.find(t=>t.configKey==='tools.fault_led_test_ms').id));
await modal.locator('[data-key="fault_led_test_ms"]').fill('4.25');
await modal.locator('#btn-save-test-settings').click();
await modal.waitFor({state:'hidden'});
assert.equal(await p.evaluate(()=>TOOLS.find(t=>t.configKey==='tools.status_led_test_ms').durationMs),2500);assert.equal(await p.evaluate(()=>TOOLS.find(t=>t.configKey==='tools.fault_led_test_ms').durationMs),4250);
await p.reload();await p.waitForFunction(()=>typeof TOOLS!=='undefined'&&TOOLS.some(t=>t.configKey==='tools.fault_led_test_ms'));
assert.equal(await p.evaluate(()=>TOOLS.find(t=>t.configKey==='tools.fault_led_test_ms').durationMs),4250);await p.request.post(base+'/__sim/data',{data:{pcb_profile_active:true,registry_outputs:[{id:'status_led',name:'Status LED',purpose:'status_led',driver:11,demand:0},{id:'fault_led',name:'Fault LED',purpose:'fault_led',driver:11,demand:1}]}});await p.goto(base+'/index.html');await p.waitForFunction(()=>_lastData?.registry_outputs?.length===2);assert.equal(await p.locator('#actuator-outputs-card .registry-output-row').count(),0,'dedicated LEDs do not appear as actuator outputs');assert.equal(await p.locator('.registry-output-row.card').count(),0);assert.equal(await p.locator('#actuator-outputs-card .registry-output-row').count(),0);assert.deepEqual(errors,[]);console.log(engine.name(),packed?'compressed':'source','voltage shutdown shortcut and independently persisted LED test durations passed');}finally{await b.close();}}
process.exit(0);})().catch(e=>{console.error(e);process.exit(1)});
