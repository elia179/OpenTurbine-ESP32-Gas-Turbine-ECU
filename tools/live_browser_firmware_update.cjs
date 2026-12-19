// Flash the current same-target image through the actual System page on an unloaded fixture.
const assert=require('node:assert/strict'),fs=require('node:fs');
const {joinFixtureWifi}=require('./fixture_wifi_helper.cjs');
const {chromium}=require('playwright');
if(!process.argv.includes('--allow-write'))throw Error('Requires --allow-write on the confirmed unloaded fixture');
const target=process.argv[2],out=process.argv[3],base='http://192.168.4.1';
assert(['esp32dev','esp32s3dev','esp32s3n8r2'].includes(target));assert(out);
let recoveredReadRetries=0;
const read=async path=>{for(let n=0;n<5;n++){try{const r=await fetch(base+path,{headers:{Connection:'close'},signal:AbortSignal.timeout(15000)});if(r.status===503&&n<4){recoveredReadRetries++;await new Promise(r=>setTimeout(r,500));continue;}assert(r.ok,`${path}: ${r.status}`);return await r.json();}catch(error){if(error instanceof assert.AssertionError||error instanceof SyntaxError||n===4)throw error;recoveredReadRetries++;await new Promise(r=>setTimeout(r,500));}}};
(async()=>{
 const before=await read('/api/ecu_config');let info=await read('/api/device_info');assert.equal(info.target,target);assert.equal(info.outputs_active,false);
 // A preceding web update can still be settling through an unloaded shutdown.
 // Observe it; never upload while active or bypass the ECU's maintenance gate.
 for(let n=0;info.state==='SHUTDOWN'&&!info.outputs_active&&n<90;n++){await new Promise(r=>setTimeout(r,1000));info=await read('/api/device_info');}
 assert(['STANDBY','FAULT'].includes(info.state),'unsafe initial engine state');assert.equal(info.outputs_active,false);
 const bootBefore=(await read('/api/data')).boot_count;
 const imagePath=process.env.OT_FIRMWARE_IMAGE||`.pio3/${target}/firmware.bin`;
 const image=fs.readFileSync(imagePath);assert.equal(image.readUInt32LE(32),0xABCD5432);const expectedBuild=image.subarray(176,184).toString('hex');
 const browser=await chromium.launch();let finalText;const errors=[];const chunks=[];
 const dropReply=process.argv.includes('--interrupt-reply');
 const interrupt=process.argv.includes('--interrupt-chunk');
 let lostReply=false,disconnected=false;
 try{
  const p=await browser.newPage();p.on('pageerror',e=>{errors.push(e.message);console.log('Browser error: '+e.message);});p.on('request',r=>{if(r.url().includes('/api/firmware_chunk')){chunks.push(r.url());if(chunks.length===1||chunks.length%80===0)console.log(target+': update chunk '+chunks.length);}});
  await p.addInitScript(()=>{for(const key of ['ot_beta_notice_ack_v1','ot_theme_onboarded_v1'])localStorage.setItem(key,'1');});
  await p.goto(base+'/system.html',{waitUntil:'domcontentloaded',timeout:45000});
  await p.waitForFunction(state=>runtimeMode===state&&document.getElementById('ota-file')&&!document.querySelector('main').inert&&typeof cfg!=='undefined'&&cfg.profile_id&&typeof _fieldSnap!=='undefined'&&Object.keys(_fieldSnap).length>0&&typeof startSystemOTA==='function'&&Boolean(window.OTConnectedEcuId?.()),info.state,{timeout:30000});
  assert(await p.locator('#ota-btn').isEnabled(),'Updater must be interactive before file selection');
  console.log(target+': System editor ready; selecting firmware.');
  if(dropReply){
   await p.route('**/api/firmware_chunk?*',async route=>{
    if(lostReply)return route.continue();
    const response=await route.fetch();
    assert.equal(response.status(),202,'first chunk must be committed before dropping the reply');
    lostReply=true;
    await route.abort('connectionclosed');
   });
  }
  if(interrupt){
   await p.route('**/api/firmware_chunk?*',async route=>{
    const url=new URL(route.request().url());
    if(disconnected||url.searchParams.get('offset')!=='8192')return route.continue();
    disconnected=true;
    await require('./interrupt_upload_helper.cjs').disconnectDuringBody(url,route.request().postDataBuffer());
    await route.abort('connectionclosed');
   });
  }
  await p.locator('#ota-file').setInputFiles(imagePath);
  await p.waitForTimeout(300);console.log('Update state: '+JSON.stringify(await p.evaluate(()=>({state:document.getElementById('ota-state')?.textContent,message:document.getElementById('ota-msg')?.textContent,dialogs:[...document.querySelectorAll('[role=dialog]')].filter(n=>getComputedStyle(n).display!=='none').map(n=>n.textContent)}))));
  await p.waitForFunction(()=>/^(Done|Error|Unconfirmed)/.test(document.getElementById('ota-state')?.textContent||''),null,{timeout:300000});
  finalText=await p.locator('#ota-state').textContent();assert(finalText.startsWith('Done'),await p.locator('#ota-msg').textContent());assert.deepEqual(errors,[]);
 }finally{await browser.close();}
 let final,verified=false;
 for(let n=0;n<25;n++){
  await new Promise(r=>setTimeout(r,2000));
  try{
   if(process.platform==='win32'&&n%3===0)joinFixtureWifi(before.hardware.profile_id);
   final=await read('/api/device_info');if(final.target===target&&final.state===info.state&&!final.outputs_active&&final.build_id===expectedBuild&&(await read('/api/data')).boot_count!==bootBefore){
    const after=await read('/api/ecu_config');assert.deepEqual(after,before);verified=true;break;
   }
  }catch(error){if(n===24)throw error;}
 }
 assert(verified&&final&&final.target===target&&final.state===info.state&&!final.outputs_active);assert(chunks.length>1);
 if(interrupt){
  assert(disconnected);
  const offsets=chunks.map(url=>Number(new URL(url).searchParams.get('offset')));
  assert.equal(offsets.filter(offset=>offset===0).length,2,'expected one fresh upload');
  assert(offsets.lastIndexOf(0)>offsets.indexOf(8192));
  console.log('Partial firmware request discarded and whole transfer restarted once.');
 }
 if(dropReply){
  assert(lostReply);
  const first=new URL(chunks[0]);const retry=new URL(chunks[1]);
  assert.equal(first.searchParams.get('offset'),'0');
  assert.match(first.searchParams.get('ecu_id')||'',/^[a-f0-9]{12}$/);
  assert.equal(retry.search,first.search);
  assert(chunks.every(url=>new URL(url).searchParams.get('ecu_id')===first.searchParams.get('ecu_id')));
  console.log('The browser retried a lost acknowledgement with the same ECU identity and offset.');
 }
 fs.mkdirSync(out,{recursive:true});fs.writeFileSync(`${out}/${target}-browser-ota.json`,JSON.stringify({passed:true,before:info,after:final,finalText,chunks:chunks.length,errors,configurationUnchanged:true,expectedBuild,recoveredReadRetries},null,2));
 console.log(`${target}: actual System firmware updater accepted ${chunks.length} chunks, reported success, reconnected and preserved the complete engine file.`);
})().catch(e=>{console.error(e);process.exit(1)});
