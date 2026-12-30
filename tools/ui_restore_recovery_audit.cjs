const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {gunzipSync} = require('node:zlib');
const {chromium} = require('playwright');
const roots=[process.env.PROGRAMFILES,process.env['PROGRAMFILES(X86)'],process.env.LOCALAPPDATA].filter(Boolean);
const executablePath=roots.flatMap(root=>[path.join(root,'Google','Chrome','Application','chrome.exe'),path.join(root,'Microsoft','Edge','Application','msedge.exe')]).find(file=>fs.existsSync(file));
(async()=>{
  const port=14000+Math.floor(Math.random()*200);
  globalThis.OT_UI_SIM_PORT=port;
  await import('./ui_mock_server.mjs');
  const base=`http://127.0.0.1:${port}`;
  const browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})});
  try {
    for(const bundle of ['source','packaged']) {
      const page=await browser.newPage({viewport:{width:390,height:844}});
      await page.request.post(base+'/__sim/scenario/minimal');
      const errors=[];page.on('pageerror',e=>errors.push(e.message));
      let requests=0;
      const engineFile = /\/api\/ecu_config(?:\?|$)/;
      page.on('request',r=>{if(r.method()==='POST'&&engineFile.test(r.url()))requests++;});
      if(bundle==='packaged') await page.route(/\/(system|calibration)\.html(?:\?.*)?$/,route=>route.fulfill({status:200,contentType:'text/html',body:gunzipSync(fs.readFileSync(path.resolve(__dirname,'../data/'+new URL(route.request().url()).pathname.slice(1)+'.gz')))}));
      await page.addInitScript(()=>{
        localStorage.setItem('ot_beta_notice_ack_v1','1');localStorage.setItem('ot_theme_onboarded_v1','1');
        const read=FileReader.prototype.readAsText;
        FileReader.prototype.readAsText=function(...args){
          const fault=window.failEngineFileRead;
          if(!fault)return read.apply(this,args);
          window.failEngineFileRead=null;
          if(fault==='throw'){window.fileReadFaultDelivered=true;throw new DOMException('Read unavailable','NotReadableError');}
          queueMicrotask(()=>{this.dispatchEvent(new ProgressEvent(fault));window.fileReadFaultDelivered=true;});
        };
      });
      const file={name:'saved-engine.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(await (await page.request.get(base+'/api/ecu_config')).json()))};
      await page.goto(base+'/system.html');
      await page.waitForFunction(()=>typeof runtimeMode!=='undefined'&&runtimeMode==='STANDBY');
      let firmwareRequests=0;
      page.on('request',r=>{if(r.url().includes('/api/firmware_chunk'))firmwareRequests++;});
      await page.locator('#ota-file').setInputFiles({name:'firmware.bin',mimeType:'application/octet-stream',buffer:Buffer.alloc(0)});
      assert.equal(await page.locator('#ota-state').textContent(),'Error','empty firmware must not report a successful update');
      assert.match(await page.locator('#ota-msg').textContent(),/empty/i);
      assert.equal(await page.locator('#ota-btn').isDisabled(),false);
      assert.equal(await page.locator('#ota-file').inputValue(),'');
      assert.equal(await page.locator('#reboot-overlay.show').count(),0);
      assert.equal(firmwareRequests,0);
      let assetRequests=0;
      page.on('request',r=>{if(r.url().includes('/api/web_asset_chunk'))assetRequests++;});
      const assetNames=['calibration.html.gz','controllers.html.gz','hardware.html.gz','index.html.gz','log.html.gz','sequence.html.gz','app.js.gz','style.css.gz','system.html.gz','theme.js.gz','ui_dialog.js.gz','tools.html.gz'];
      await page.locator('#assets-files').setInputFiles(assetNames.map(name=>({name,mimeType:'application/gzip',buffer:name==='tools.html.gz'?Buffer.alloc(0):fs.readFileSync(path.resolve(__dirname,'../data/'+name))})));
      assert.equal(assetRequests,0,'an empty asset must reject the complete selection before writing any pages');
      await page.locator('#ot-dialog-confirm').waitFor();
      assert.match(await page.locator('#ot-dialog-message').textContent(),/Empty: tools\.html\.gz/);
      await page.locator('#ot-dialog-confirm').click();
      assert.equal(await page.locator('#assets-btn').isDisabled(),false);
      assert.equal(await page.locator('#assets-files').inputValue(),'');
      const smallAssets = assetNames.map(name => ({name, mimeType:'application/gzip', buffer:Buffer.from('fixture')}));
      let uploadAttempts = 0;
      let interrupted = false;
      const resumedAssets = async route => {
        const params = new URL(route.request().url()).searchParams;
        const name = params.get('name');
        if (name === assetNames[0]) {
          assert.equal(params.has('resume'), false);
          uploadAttempts++;
        } else {
          assert.equal(params.get('resume'), '1');
        }
        if (!interrupted && name === assetNames[1]) {
          interrupted = true;
          return route.fulfill({status:409, json:{ok:false,restart:true}});
        }
        return route.fulfill({status:202, json:{ok:true,continue:true}});
      };
      await page.route('**/api/web_asset_chunk?*', resumedAssets);
      await page.locator('#assets-files').setInputFiles(smallAssets);
      await page.waitForFunction(() => document.getElementById('assets-state').textContent === 'Unconfirmed');
      assert.equal(uploadAttempts, 2, 'an expired upload must restart once from its first asset');
      assert.equal(await page.locator('#assets-btn').isDisabled(),false);
      assert.equal(await page.locator('#reboot-overlay.show').count(),0,'a staging acknowledgement does not confirm a commit');
      await page.unroute('**/api/web_asset_chunk?*', resumedAssets);
      await page.evaluate(()=>{
        localStorage.setItem('ot_dashboard_card_order_v1','["p2-card","p1-card"]');
        localStorage.setItem('ot_dashboard_card_views_v1','{"p2-card":{"size":"wide","detail":"minimal"}}');
        localStorage.setItem('ot_units','{"press":"psi"}');
      });
      for(const fault of ['network','json']) {
        const badTelemetry=route=>fault==='network'?route.abort('failed'):route.fulfill({status:200,contentType:'application/json',body:'not JSON'});
        await page.route('**/api/status',badTelemetry);
        await page.evaluate(()=>{document.getElementById('cfg-backup-state').textContent='Ready';});
        const downloaded=page.waitForEvent('download',{timeout:5000});
        // Observe a failed download promise too, so an assertion cannot leave an unhandled rejection.
        downloaded.catch(()=>{});
        await page.evaluate(()=>backupConfig());
        await page.waitForFunction(()=>['Download started','Error'].includes(document.getElementById('cfg-backup-state').textContent)||document.getElementById('cfg-backup-msg').textContent.startsWith('Backup failed:'));
        assert.equal(await page.locator('#cfg-backup-state').textContent(),'Download started','optional telemetry failure must not prevent an engine-file backup');
        const saved=JSON.parse(fs.readFileSync(await (await downloaded).path(),'utf8'));
        const original=JSON.parse(file.buffer.toString());
        assert.deepEqual(saved.hardware,original.hardware);
        assert.deepEqual(saved.settings,original.settings);
        assert.equal(saved._backup_meta.fw_version,'unknown');
        if(fault==='network'){
          await page.evaluate(()=>{
            localStorage.removeItem('ot_dashboard_card_order_v1');
            localStorage.removeItem('ot_dashboard_card_views_v1');
            localStorage.removeItem('ot_units');
            window.originalConfirm=OTDialog.confirm;
            OTDialog.confirm=async()=>true;
          });
          await page.locator('#dashboard-file').setInputFiles(await (await downloaded).path());
          await page.waitForFunction(()=>document.querySelector('#cfg-backup-msg').textContent.includes('Dashboard restored'));
          assert.deepEqual(await page.evaluate(()=>{
            OTDialog.confirm=window.originalConfirm;
            return ['ot_dashboard_card_order_v1','ot_dashboard_card_views_v1','ot_units'].map(k=>JSON.parse(localStorage.getItem(k)));
          }),[['p2-card','p1-card'],{'p2-card':{size:'wide',detail:'minimal'}},{press:'psi'}]);
          assert.equal(requests,0);
        }
        await page.unroute('**/api/status',badTelemetry);
      }
      const noEngineFile=route=>route.fulfill({status:503,contentType:'application/json',body:'{"error":"busy"}'});
      await page.route('**/api/ecu_config',noEngineFile);
      await page.evaluate(()=>{document.getElementById('cfg-backup-state').textContent='Ready';backupConfig();});
      await page.waitForFunction(()=>document.getElementById('cfg-backup-state').textContent==='Error');
      assert.match(await page.locator('#cfg-backup-msg').textContent(),/Backup failed: HTTP 503/);
      await page.unroute('**/api/ecu_config',noEngineFile);
      let backupReads=0;
      const interruptedBackup=route=>++backupReads===1?route.abort('connectionclosed'):route.continue();
      await page.route('**/api/ecu_config',interruptedBackup);
      const retriedDownload=page.waitForEvent('download',{timeout:10000});
      retriedDownload.catch(()=>{});
      await page.evaluate(()=>backupConfig());
      const retriedFile=JSON.parse(fs.readFileSync(await (await retriedDownload).path(),'utf8'));
      const expectedBackup=JSON.parse(file.buffer.toString());
      assert.equal(backupReads,2);
      assert.deepEqual(retriedFile.hardware,expectedBackup.hardware);
      assert.deepEqual(retriedFile.settings,expectedBackup.settings);
      await page.unroute('**/api/ecu_config',interruptedBackup);
      const differentStatus=route=>route.fulfill({json:{fw_version:'other-ecu'},headers:{'X-OpenTurbine-ECU':'abcdef012345'}});
      await page.route('**/api/status',differentStatus);
      const unannotated=page.waitForEvent('download',{timeout:5000});
      unannotated.catch(()=>{});
      await page.evaluate(()=>backupConfig());
      assert.equal(JSON.parse(fs.readFileSync(await (await unannotated).path(),'utf8'))._backup_meta.fw_version,'unknown');
      await page.unroute('**/api/status',differentStatus);
      const mismatchedProfiles=Buffer.from(JSON.stringify({hardware:{profile_id:'Bench'},settings:{profile_id:'Other'}}));
      for (const damaged of [Buffer.from('{"hardware":{}}'), mismatchedProfiles, Buffer.from([0x7b,0x22,0xff])]) {
        const brokenEngineFile=route=>route.fulfill({status:200,contentType:'application/json',body:damaged});
        await page.route('**/api/ecu_config',brokenEngineFile);
        const downloaded=page.waitForEvent('download',{timeout:5000});
        downloaded.catch(()=>{});
        await page.evaluate(()=>backupConfig());
        const copy=await downloaded;
        assert.match(copy.suggestedFilename(),/^OpenTurbine_recovery_/);
        assert.deepEqual(fs.readFileSync(await copy.path()),damaged);
        assert.match(await page.locator('#cfg-backup-msg').textContent(),/damaged or incomplete.*complete engine file to restore/i);
        await page.unroute('**/api/ecu_config',brokenEngineFile);
      }
      for(const fault of ['error','abort','throw']) {
        await page.goto(base+'/system.html');
        await page.waitForFunction(()=>typeof runtimeMode!=='undefined'&&runtimeMode==='STANDBY');
        await page.evaluate(kind=>{window.failEngineFileRead=kind;window.fileReadFaultDelivered=false;},fault);
        await page.locator('#cfg-restore-file').setInputFiles(file);
        await page.waitForFunction(()=>window.fileReadFaultDelivered);
        await page.waitForFunction(()=>document.getElementById('cfg-backup-state').textContent==='Error');
        assert.equal(await page.locator('#cfg-restore-btn').isDisabled(),false,'file-read failure must unlock retry');
        assert.equal(await page.locator('#cfg-restore-file').inputValue(),'');
        assert.equal(await page.locator('#cfg-backup-state').textContent(),'Error');
        assert.match(await page.locator('#cfg-backup-msg').textContent(),/Select.*again/i);
        assert.equal(requests,0,'unreadable files must not reach the ECU');
      }
      // Selecting that same file after the failure must trigger a real restore.
      let releaseRestore;
      const heldRestore=new Promise(resolve=>releaseRestore=resolve);
      const holdPost=async route=>{if(route.request().method()==='POST')await heldRestore;await route.continue();};
      await page.route(engineFile,holdPost);
      await page.evaluate(()=>{OTSetup.mark('hardware');OTSetup.mark('tools');});
      await page.locator('#cfg-restore-file').setInputFiles(file);
      const posted=page.waitForRequest(r=>r.method()==='POST'&&engineFile.test(r.url()));
      await page.locator('#ot-dialog-confirm').click();
      assert.equal(await page.locator('#cfg-backup-btn').isDisabled(),true);
      const payload=(await posted).postDataJSON();
      assert.ok(payload.hardware&&payload.settings);
      await page.evaluate(()=>window.applyData({mode:'STANDBY'}));
      assert.equal(await page.locator('#cfg-restore-btn').isDisabled(),true,'status refresh must not unlock a pending restore');
      await page.locator('#cfg-restore-file').setInputFiles(file);
      assert.equal(await page.locator('#cfg-restore-file').inputValue(),'');
      assert.equal(requests,1);
      assert.ok((await page.evaluate(()=>OTSetup.state())).tools,'pending restore preserves progress until confirmed');
      releaseRestore();
      await page.locator('#reboot-overlay.show').waitFor();
      assert.deepEqual(await page.evaluate(()=>OTSetup.state()),{},'restored engine file clears the previous setup progress');
      await page.unroute(engineFile,holdPost);
      assert.equal(requests,1);
      await page.request.post(base+'/__sim/reset');
      await page.request.post(base+'/__sim/scenario/minimal');
      await page.goto(base+'/system.html');
      await page.waitForFunction(()=>runtimeMode==='STANDBY');
      let resetRequests=0, heldReset;
      await page.locator('#card-factory-reset').evaluate(section=>{
        for(let node=section;node;node=node.parentElement) if(node.tagName==='DETAILS')node.open=true;
      });
      const loseResetReply=route=>{resetRequests++;heldReset=route;};
      await page.route('**/api/factory_reset',loseResetReply);
      await page.evaluate(()=>{
        const field=document.getElementById('cf-tm_lh');
        field.value=String(Number(field.value)+50);
        field.dispatchEvent(new Event('input',{bubbles:true}));
        collectConfigFields();
        OTSetup.mark('hardware');
        factoryReset();
      });
      assert.match(await page.locator('#ot-dialog-message').textContent(),/Unsaved System edits will also be discarded/);
      await page.locator('#ot-dialog-confirm').click();
      await page.locator('#ot-dialog-input').fill('RESET');
      await page.locator('#ot-dialog-confirm').click();
      await page.waitForFunction(()=>_factoryResetPending);
      await page.evaluate(()=>{applyData({mode:'STANDBY'});factoryReset();});
      assert.equal(await page.locator('#btn-factory-reset').isDisabled(),true);
      for(let attempt=0;attempt<100&&!heldReset;attempt++) await new Promise(resolve=>setTimeout(resolve,5));
      assert.ok(heldReset);
      assert.equal(resetRequests,1);
      await heldReset.abort('connectionclosed');
      await page.locator('#factory-reset-msg').filter({hasText:'Reset unconfirmed'}).waitFor();
      assert.equal(await page.evaluate(()=>_cfgDirty),true);
      assert.ok((await page.evaluate(()=>OTSetup.state())).hardware);
      assert.equal(await page.locator('#reboot-overlay.show').count(),0);
      await page.unroute('**/api/factory_reset',loseResetReply);
      await page.evaluate(()=>{void factoryReset();});
      await page.locator('#ot-dialog-confirm').click();
      await page.locator('#ot-dialog-input').fill('RESET');
      await page.locator('#ot-dialog-confirm').click();
      await page.locator('#reboot-overlay.show').waitFor();
      assert.equal(await page.evaluate(()=>_cfgDirty),false,'an acknowledged reset must not prompt again about drafts');
      assert.deepEqual(await page.evaluate(()=>OTSetup.state()),{},'factory reset clears the previous setup progress');
      await page.request.post(base+'/__sim/reset');
      for(const role of ['throttle','idle']) {
        const prefix=role==='throttle'?'th':'idle';
        await page.request.post(base+'/__sim/data',{data:{mode:'STANDBY',[role+'_input_type']:'adc',[role+'_input_raw']:1000}});
        await page.goto(base+'/calibration.html');
        await page.waitForFunction(role=>calibrationConnected()&&live[role+'_input_raw']===1000&&live[role+'_input_type']==='adc',role);
        await page.locator('#calibration-jump').selectOption(role+'-cal-row');
        const captured=async ([value,maximum])=>{
          await page.waitForFunction(role=>!_operatorCaptureBusy[role],role);
          const actual=await page.evaluate(({role,maximum})=>
            role==='throttle'?(maximum?thMax:thMin):(maximum?idleMax:idleMin),{role,maximum});
          assert.equal(actual,value,await page.locator('#'+prefix+'-status').textContent());
        };
        const stimulus=async raw=>{
          await page.request.post(base+'/__sim/data',{data:{[role+'_input_raw']:raw}});
          await page.waitForFunction(({role,raw})=>live[role+'_input_raw']===raw,{role,raw});
        };
        await page.locator('#btn-'+prefix+'-cap-min').click();await captured([1000,false]);
        await stimulus(3000);
        await page.locator('#btn-'+prefix+'-cap-max').click();await captured([3000,true]);
        assert.equal(await page.locator('#btn-'+prefix+'-save').isDisabled(),false);
        const pausedTelemetry=route=>route.fulfill({status:503,json:{error:'temporarily unavailable'}});
        await page.route('**/api/telemetry',pausedTelemetry);
        await page.waitForResponse(r=>r.url().endsWith('/api/telemetry')&&r.status()===503);
        assert.ok(await page.evaluate(()=>calibrationConnected()),'one missed poll leaves the connection indicator active');
        await page.locator('#btn-'+prefix+'-cap-max').click();
        await page.waitForFunction(role=>!_operatorCaptureBusy[role],role);
        assert.match(await page.locator('#'+prefix+'-status').textContent(),/Capture failed.*fresh/i);
        assert.equal(await page.locator('#btn-'+prefix+'-save').isDisabled(),true);
        await page.locator('#ot-dialog-confirm').click();
        await page.unroute('**/api/telemetry',pausedTelemetry);
        await page.waitForResponse(r=>r.url().endsWith('/api/telemetry')&&r.ok());
        await page.waitForFunction(()=>calibrationConnected());
        await page.locator('#btn-'+prefix+'-cap-max').click();await captured([3000,true]);

        if (role==='throttle') {
          const frozen=await (await page.request.get(base+'/api/data')).json();
          const repeated=route=>route.fulfill({json:{...frozen,snapshot_id:42}});
          await page.route('**/api/telemetry',repeated);
          await page.waitForFunction(()=>calibrationSnapshotId===42);
          await page.locator('#btn-th-cap-max').click();
          await page.waitForFunction(()=>!_operatorCaptureBusy.throttle);
          assert.match(await page.locator('#th-status').textContent(),/Capture failed.*fresh/i);
          await page.locator('#ot-dialog-confirm').click();
          await page.unroute('**/api/telemetry',repeated);
          await page.waitForResponse(r=>r.url().endsWith('/api/telemetry')&&r.ok());
          await page.waitForFunction(()=>calibrationSnapshotId!==42&&calibrationConnected());
          await page.locator('#btn-th-cap-max').click();await captured([3000,true]);

          const nextBoot=await page.evaluate(()=>live.boot_count+1);
          await page.locator('#btn-th-cap-max').click();
          await page.request.post(base+'/__sim/data',{data:{boot_count:nextBoot}});
          await page.waitForFunction(boot=>live.boot_count===boot,nextBoot);
          await page.waitForFunction(()=>document.getElementById('th-status').textContent.includes('restarted during capture'));
          await page.locator('#ot-dialog-confirm').click();
          assert.equal(await page.locator('#btn-th-save').isDisabled(),true);
          await page.locator('#btn-th-cap-max').click();await captured([3000,true]);
        }

        await stimulus(null);
        await page.locator('#btn-'+prefix+'-cap-min').click();
        assert.equal(await page.locator('#btn-'+prefix+'-save').isDisabled(),true);
        assert.equal(await page.locator('#btn-'+prefix+'-cap-max').isDisabled(),true);
        await page.waitForFunction(prefix=>document.getElementById(prefix+'-status').textContent.startsWith('Capture failed.'),prefix);
        await page.locator('#ot-dialog-confirm').click();
        assert.equal(await page.locator('#btn-'+prefix+'-cap-min').isDisabled(),false);
        await captured([null,false]);
        await stimulus(1200);
        await page.locator('#btn-'+prefix+'-cap-min').click();await captured([1200,false]);
        assert.equal(await page.locator('#btn-'+prefix+'-save').isDisabled(),false);
        const typeChange={[role+'_input_type']:'servo',[role+'_input_us']:1500,['rc_'+role+'_valid']:true};
        await page.evaluate(({prefix,typeChange})=>{
          document.getElementById('btn-'+prefix+'-cap-max').click();
          window.applyData({...live,...typeChange});
        },{prefix,typeChange});
        await page.request.post(base+'/__sim/data',{data:typeChange});
        await page.waitForFunction(prefix=>document.getElementById(prefix+'-status').textContent.includes('Input type changed'),prefix);
        await page.locator('#ot-dialog-confirm').click();
        await captured([null,false]);await captured([null,true]);
        assert.equal(await page.locator('#btn-'+prefix+'-save').isDisabled(),true);
      }
      assert.deepEqual(errors,[]);
      await page.close();
    }
    console.log('Restore/calibration recovery audit passed: empty files, expired web upload and missing commit acknowledgement; engine-file backup, restore retry, and throttle/idle capture recovery on source and packaged mobile pages.');
  } finally {await browser.close();}
  process.exit(0);
})().catch(e=>{console.error(e.stack||e);process.exit(1);});
