const assert = require('node:assert/strict');
const fs = require('node:fs');
const {gunzipSync} = require('node:zlib');
const {chromium, firefox, webkit} = require('playwright');

(async () => {
  globalThis.OT_UI_SIM_PORT = 17210 + Math.floor(Math.random()*30);
  await import('./ui_mock_server.mjs');
  const base = 'http://127.0.0.1:' + globalThis.OT_UI_SIM_PORT;
  const engines = [chromium, firefox, webkit].filter(engine =>
    !process.env.OT_UI_BROWSER || engine.name() === process.env.OT_UI_BROWSER);
  assert.ok(engines.length, 'OT_UI_BROWSER must be chromium, firefox, or webkit');
  for (const engine of engines) {
    const browser = await engine.launch();
    try {
      for (const packed of [false,true]) {
        const page = await browser.newPage({viewport:{width:390,height:844}});
        if (packed) await page.route(/\/(sequence\.html|app\.js|ui_dialog\.js|theme\.js|style\.css)(?:\?.*)?$/, route => {
          const file = new URL(route.request().url()).pathname.slice(1);
          const contentType = file.endsWith('.html') ? 'text/html' : file.endsWith('.js') ? 'application/javascript' : 'text/css';
          return route.fulfill({contentType,body:gunzipSync(fs.readFileSync('data/'+file+'.gz'))});
        });
        await page.addInitScript(() => {
          localStorage.setItem('ot_beta_notice_ack_v1','1');
          localStorage.setItem('ot_theme_onboarded_v1','1');
        });
        await page.request.post(base+'/__sim/reset');
        await page.request.post(base+'/__sim/data',{data:{mode:'STANDBY',config_locked:false}});
        const timed = label => ({label,type:'wait',duration_ms:1200});
        const fixture = {
          custom_blocks:{custom_used:timed('Shared wait'),custom_unused:timed('Spare wait')},
          startup_seq:['TimedDelay','custom_used','TimedDelay','custom_used'],
          startup_delay_ms:[700,0,825,0],
          shutdown_seq:['custom_used','TimedDelay'],
          shutdown_delay_ms:[0,1600],
          ab_seq:[],ab_shut_seq:[],
        };
        await page.request.patch(base+'/api/hardware',{data:fixture});
        await page.goto(base+'/sequence.html');
        await page.waitForFunction(() => /Load failed|No unsaved changes/.test(document.querySelector('#save-status')?.textContent));
        assert.doesNotMatch(await page.locator('#save-status').textContent(), /Load failed/);
        await page.waitForFunction(() => !document.querySelector('main').inert && customBlocks.custom_unused);
        await page.evaluate(() => {
          hwCfg.channel_registry.inputs.push(
            {id:'remote_interlock',name:'Remote interlock',purpose:'generic',role:'generic',driver:8,i2c_address:32,device_channel:4},
            {id:'oil_switch_test',name:'Oil switch',purpose:'low_oil_switch',role:'low_oil_switch',driver:1,pin:35},
            {id:'oil_zero_test',name:'Oil zero switch',purpose:'oil_zero_switch',role:'oil_zero_switch',driver:9,i2c_address:16,device_channel:2}
          );
          hwCfg.custom_blocks.custom_previous={label:'Existing interlock condition',type:'while',timeout_ms:1000,steps:[],
            condition:{sensor:'remote_interlock',source:'remote_interlock',exact_input:true,op:'>',value:0.5}};
          editCustomBlock('custom_previous','startup');
        });
        const outcomes = await page.evaluate(() => {
          const key = 'custom_timeout_test';
          try {
            return ['abort','fault','continue'].map(timeout_action => {
              customBlocks[key] = buildRuntimeBlockDef(key,{...hwCfg.custom_blocks.custom_previous,timeout_action});
              return buildParamsHtml(key,0,'startup');
            });
          } finally { delete customBlocks[key]; }
        });
        assert.match(outcomes[0],/shutdown sequence runs.*Standby/);
        assert.match(outcomes[1],/fault shutdown begins.*latched/);
        assert.match(outcomes[2],/startup continues even if/);
        assert.equal(await page.locator('#cblk-cond-op').inputValue(),'>');
        assert.equal(await page.locator('#cblk-cond-val').inputValue(),'0.5');
        assert.equal(await page.locator('#cblk-cond-state').isVisible(),false);
        await page.locator('#cblk-confirm-btn').click();
        const savedComparison = await page.evaluate(() => hwCfg.custom_blocks.custom_previous.condition);
        assert.deepEqual([savedComparison.op,savedComparison.value,savedComparison.source], ['>',0.5,'remote_interlock']);
        await page.evaluate(() => {
          delete hwCfg.custom_blocks.custom_previous;
          editCustomBlock('custom_unused','startup');
        });
        await page.locator('#cblk-type').selectOption('while');
        for (const id of ['oil_switch_test','oil_zero_test','remote_interlock']) {
          await page.locator('#cblk-cond-sensor').selectOption(id);
          assert.ok(await page.getByLabel('Switch state').isVisible());
          assert.equal(await page.locator('#cblk-cond-val').isVisible(),false);
        }
        await page.getByLabel('Switch state').selectOption('0');
        assert.equal(await page.locator('#cblk-cond-preview').textContent(),'Wait until Remote interlock is OFF');
        await page.locator('#cblk-confirm-btn').click();
        const savedState = await page.evaluate(() => hwCfg.custom_blocks.custom_unused.condition);
        assert.deepEqual([savedState.op,savedState.value,savedState.source,savedState.exact_input], ['==',0,'remote_interlock',true]);
        assert.match(await page.evaluate(() => customBlocks.custom_unused.condition()), /^Remote interlock is OFF/);
        await page.evaluate(() => editCustomBlock('custom_unused','startup'));
        assert.equal(await page.getByLabel('Switch state').inputValue(),'0');
        await page.locator('#cblk-relative').check();
        await page.locator('#cblk-cond-val').fill('-1');
        assert.match(await page.locator('#cblk-cond-preview').textContent(), /change in Remote interlock == -1/);
        await page.locator('#cblk-confirm-btn').click();
        assert.equal(await page.evaluate(() => hwCfg.custom_blocks.custom_unused.condition.value),-1);
        await page.evaluate(() => editCustomBlock('custom_unused','startup'));
        assert.equal(await page.locator('#cblk-cond-val').inputValue(),'-1');
        await page.locator('#cblk-type').selectOption('wait');
        await page.locator('#cblk-confirm-btn').click();
        await page.evaluate(() => {
          hwCfg.mavlink = {enabled:true, rx_pin:16};
          hwCfg.channel_registry.inputs.push({id:'mavlink_throttle',name:'Local signal',
            purpose:'generic',role:'generic',driver:1,pin:33});
          editCustomBlock('custom_unused','startup');
        });
        await page.locator('#cblk-type').selectOption('while');
        await page.locator('#cblk-cond-sensor').selectOption({label:'MAVLink throttle demand'});
        assert.equal(await page.locator('#cblk-cond-unit').textContent(),'(%)');
        await page.locator('#cblk-cond-val').fill('40');
        await page.locator('#cblk-confirm-btn').click();
        const mavlinkCondition = await page.evaluate(() => hwCfg.custom_blocks.custom_unused.condition);
        assert.deepEqual([mavlinkCondition.source, mavlinkCondition.exact_input, mavlinkCondition.value],
          ['mavlink_throttle',false,40]);
        await page.evaluate(() => editCustomBlock('custom_unused','startup'));
        assert.equal(await page.locator('#cblk-cond-val').inputValue(),'40');
        await page.evaluate(() => {
          hwCfg.mavlink.enabled = false;
          editCustomBlock('custom_unused','startup');
        });
        assert.equal(await page.locator('#cblk-cond-sensor option:checked').textContent(),'Missing input: mavlink_throttle');
        await page.locator('#cblk-cond-sensor').selectOption({label:'Local signal'});
        await page.locator('#cblk-cond-val').fill('0.4');
        await page.locator('#cblk-confirm-btn').click();
        assert.equal(await page.evaluate(() => hwCfg.custom_blocks.custom_unused.condition.exact_input),true);
        await page.evaluate(() => editCustomBlock('custom_unused','startup'));
        await page.locator('#cblk-type').selectOption('wait');
        await page.locator('#cblk-confirm-btn').click();
        await page.evaluate(() => {
          const saved=hwCfg;
          const pressure=(id,purpose,pin)=>({id,purpose,pin,driver:1,role:'pressure',name:id});
          const alias=pressure('p1','general_pressure',33);
          try {
            hwCfg={...saved,channel_registry:{inputs:[pressure('named_p1','p1_pressure',32),alias,
              pressure('p2_main','general_pressure',34)],outputs:[]}};
            const inputs=getEnabledSensors(), field=document.getElementById('cblk-cond-sensor');
            if(inputs.filter(s=>s.source==='p2_main').length!==1)throw Error('Repurposed pressure input was hidden');
            _buildCondSensorSelect('p1',true);
            if(field.value!=='#p1')throw Error('Saved alias selected a different channel');
            hwCfg.channel_registry.inputs.splice(1,1);
            _buildCondSensorSelect('p1',true);
            if(!field.selectedOptions[0]?.textContent.includes('Missing input'))throw Error('Missing input fell back to another channel');
          } finally {hwCfg=saved;}
        });
        const outputChoices = await page.evaluate(() => {
          const saved = hwCfg;
          const pump = (id,name,pin) => ({id,name,purpose:'oil_pump',role:'oil',driver:6,pin});
          try {
            hwCfg = {...saved, channel_registry:{inputs:[], outputs:[
              pump('oil_pump','Auxiliary oil pump',25), pump('supply_pump','Primary oil pump',26)
            ], bindings:[{key:'primary_oil_pump',channel:'supply_pump'}]}};
            return getEnabledActuators().map(({label,target,actuator}) => ({label,target,actuator}));
          } finally { hwCfg = saved; }
        });
        assert.deepEqual(outputChoices, [
          {label:'Primary oil pump',target:'supply_pump',actuator:7},
          {label:'Auxiliary oil pump',target:'oil_pump',actuator:64}
        ]);
        const picker = page.locator('[onclick="openBlockPicker(\'startup\')"]');
        await picker.click();
        await page.getByRole('button',{name:'Edit Spare wait',exact:true}).click();
        await page.locator('#cblk-type').selectOption('while');
        const sources = await page.evaluate(() => getEnabledSensors().filter(sensor => !sensor.bool).slice(0,2).map(sensor=>sensor.key));
        const sensor = page.locator('#cblk-cond-sensor');
        await sensor.selectOption(sources[0]);
        await page.locator('#cblk-cond-op').selectOption('>');
        await sensor.selectOption(sources[1]);
        assert.equal(await page.locator('#cblk-cond-op').inputValue(),'>');
        await page.locator('#cblk-type').selectOption('wait');
        await page.locator('#cblk-label').fill('Updated spare wait');
        await page.locator('#cblk-confirm-btn').click();
        assert.equal(await page.evaluate(() => hwCfg.startup_seq.includes('custom_unused')),false);
        await picker.click();
        await page.getByRole('button',{name:'Edit Shared wait',exact:true}).click();
        const remove = page.locator('#cblk-delete-btn');
        await remove.click();
        await page.locator('#ot-dialog-message').filter({hasText:'3 sequence placements'}).waitFor();
        await page.locator('#ot-dialog-cancel').click();
        assert.equal(await page.evaluate(() => hwCfg.startup_seq.filter(key=>key==='custom_used').length),2);
        await remove.click();
        await page.locator('#ot-dialog-confirm').click();
        await page.locator('#custom-dlg').waitFor({state:'hidden'});
        assert.deepEqual(await page.evaluate(() => ({
          startup:hwCfg.startup_seq,startDelay:hwCfg.startup_delay_ms,
          shutdown:hwCfg.shutdown_seq,stopDelay:hwCfg.shutdown_delay_ms
        })),{startup:['TimedDelay','TimedDelay'],startDelay:[700,825],shutdown:['TimedDelay'],stopDelay:[1600]});
        assert.deepEqual(await page.evaluate(() => validateCustomBlockLimits()),[]);
        assert.deepEqual(await page.evaluate(() => validateSequenceHardwareForSave()),[]);
        const saveCall = page.waitForRequest(request =>
          request.method()==='PATCH' && new URL(request.url()).pathname==='/api/hardware');
        saveCall.catch(()=>{});
        await page.getByRole('button',{name:'Save',exact:true}).click();
        const patch = (await saveCall).postDataJSON();
        assert.deepEqual(Object.keys(patch.custom_blocks),['custom_unused']);
        assert.equal(patch.custom_blocks.custom_unused.label,'Updated spare wait');
        await page.waitForFunction(() => document.getElementById('save-status').textContent.includes('Saved'));
        await page.goto(base+'/sequence.html');
        await page.waitForFunction(() => !document.querySelector('main').inert && customBlocks.custom_unused);
        await picker.click();
        await page.getByRole('button',{name:'Edit Updated spare wait',exact:true}).waitFor();
        assert.equal(await page.getByRole('button',{name:'Edit Shared wait',exact:true}).count(),0);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1));
        const defs = Object.fromEntries(Array.from({length:8},(_,i)=>['custom_limit_'+i,{
          label:'Delay group '+i, type:'action',
          steps:Array.from({length:8},(_,j)=>({type:'delay_ms',val:100*(8*i+j+1)}))
        }]));
        const list = [...Object.keys(defs),...Object.keys(defs).reverse()];
        await page.request.patch(base+'/api/hardware',{data:{custom_blocks:defs,has_afterburner:true,
          startup_seq:list,shutdown_seq:list,ab_seq:list,ab_shut_seq:list}});
        await page.reload();
        await page.waitForFunction(()=>!document.querySelector('main').inert && customBlocks.custom_limit_7);
        const errors = await page.evaluate(()=>{
          const blocks=hwCfg.custom_blocks;
          const valid=validateCustomBlockLimits();
          blocks.custom_extra=blocks.custom_limit_0;
          const extra=validateCustomBlockLimits();
          delete blocks.custom_extra;
          blocks.custom_limit_7.steps.push({type:'delay_ms',val:900});
          const steps=validateCustomBlockLimits();
          blocks.custom_limit_7.steps.pop();
          blocks.custom_limit_7.steps[7].val=6500;
          markSequenceDirty();
          return {valid,extra,steps};
        });
        assert.deepEqual(errors.valid,[]);
        assert.match(errors.extra.join(),/9\/8/);
        assert.match(errors.steps.join(),/9\/8 steps/);
        await page.getByRole('button',{name:'Save',exact:true}).click();
        await page.waitForFunction(()=>document.querySelector('#save-status').textContent.includes('Saved'));
        await page.reload();
        await page.waitForFunction(()=>!document.querySelector('main').inert && customBlocks.custom_limit_7);
        defs.custom_limit_7.steps[7].val=6500;
        assert.deepEqual(await page.evaluate(()=>hwCfg.custom_blocks),defs);
        for(const key of ['startup_seq','shutdown_seq','ab_seq','ab_shut_seq'])
          assert.deepEqual(await page.evaluate(k=>hwCfg[k],key),list,key);
        await page.evaluate(()=>editCustomBlock('custom_limit_7','startup'));
        const grips=page.locator('#cblk-steps-section .step-grip');
        const order=()=>page.evaluate(()=>_cblkSteps.map(step=>step.val));
        const values=defs.custom_limit_7.steps.map(step=>step.val);
        await grips.nth(1).press('ArrowUp');
        assert.deepEqual(await order(),[values[1],values[0],...values.slice(2)]);
        assert.ok(await grips.first().evaluate(el=>el===document.activeElement));
        await grips.first().dragTo(grips.nth(1));
        assert.deepEqual(await order(),values);
        await page.close();
      }
      console.log(engine.name(), 'custom block edit, delete, placement alignment and save survived reload on source and packaged pages');
    } finally { await browser.close(); }
  }
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
