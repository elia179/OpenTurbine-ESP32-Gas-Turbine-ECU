const assert = require('node:assert/strict');
const {chromium,firefox,webkit} = require('playwright');
const {guidedFixture}=require('./guided_build_fixture.cjs');
(async()=>{
  globalThis.OT_UI_SIM_PORT=17180+Math.floor(Math.random()*28);
  await import('./ui_mock_server.mjs');
  const base='http://127.0.0.1:'+globalThis.OT_UI_SIM_PORT;
  for(const engine of [chromium,firefox,webkit].filter(e=>!process.env.OT_UI_BROWSER||e.name()===process.env.OT_UI_BROWSER)){
    const browser=await engine.launch();
    try{
      const page=await browser.newPage({viewport:{width:1024,height:768}});
      const errors=[];page.on('pageerror',e=>errors.push(e.message));
      await page.addInitScript(()=>{for(const key of ['ot_beta_notice_ack_v1','ot_theme_onboarded_v1','ot_gs_dismissed'])localStorage.setItem(key,'1');});
      await page.request.post(base+'/__sim/reset');
      const state=guidedFixture(await(await page.request.get(base+'/__sim/state')).json(),2);
      await page.request.post(base+'/api/ecu_config',{data:state});
      await page.request.post(base+'/__sim/data',{data:{mode:'STANDBY',config_locked:false}});
      await page.goto(base+'/controllers.html');
      const editor=page.locator('[data-group="internal-variables"]');
      await editor.waitFor();
      assert(await editor.evaluate(el=>{
        const before=node=>!!(node.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING);
        return before(document.querySelector('#output-controllers'))&&!before(document.querySelector('#built-in-subsystems'))&&!before(document.querySelector('[data-group="safety"]'));
      }));
      await editor.locator('summary').click();
      await editor.getByRole('button',{name:'+ Add variable'}).click();
      await page.evaluate(()=>{
        editInternalVariable(0,'name','Oil pressure target');
        editInternalVariable(0,'maximum',6);
        editInternalVariable(0,'initial',4);
      });
      const oil=page.locator('#oil-loop-controller-0');
      const reveal=()=>oil.evaluate(node=>{for(let p=node;p;p=p.parentElement)if(p.tagName==='DETAILS')p.open=true;});
      await reveal();
      const picker=oil.getByLabel('Pressure target source');
      const numeric=oil.locator('.var-number input').first();
      const fixed=await numeric.inputValue();
      const id=await page.evaluate(()=>hwCfg.variables[0].id);
      await picker.selectOption(id);
      await reveal();
      assert.equal(await numeric.isVisible(),false);
      assert.match(await picker.getAttribute('title'),/Oil pressure target starts at 4/);
      await editor.evaluate(el=>el.open=false);
      await oil.locator('.variable-settings').first().click();
      await editor.locator('details[open].deep-link-target').waitFor({timeout:4000});
      assert.equal(await picker.inputValue(),id);
      await reveal();
      await picker.selectOption('');
      await reveal();
      assert.equal(await numeric.inputValue(),fixed);
      assert.equal(await page.evaluate(()=>hwCfg.oil_loops[0].target_source),0);
      await picker.selectOption(id);
      const first=editor.locator('[data-variable-index="0"]');
      await page.evaluate(()=>{const group=document.querySelector('[data-group="internal-variables"]');group.open=true;group.querySelector('[data-variable-index="0"]').open=true;});
      assert.equal(await first.getByLabel('Reset on entering Startup').isChecked(),true);
      assert.equal(await first.getByLabel('Reset on entering Running').isChecked(),false);
      await first.getByLabel('Reset on entering Running').check();
      await first.getByLabel('Reset on entering Shutdown').check();
      await first.getByLabel('Reset on entering Startup').uncheck();
      const variable=await page.evaluate(()=>structuredClone(hwCfg.variables[0]));
      assert.equal(variable.initial,4);
      assert.equal(variable.reset_modes,12);
      assert.equal(await page.evaluate(()=>hwCfg.oil_loops[0].target_variable),variable.id);
      await page.evaluate(async()=>{OTDialog.confirm=async()=>true;await saveConfig();});
      await page.locator('#save-recap-confirm-btn').click();
      await page.waitForFunction(()=>!_controllerHardwareDirty&&!_cfgSavePending);
      await page.reload();await editor.waitFor();
      assert.deepEqual(await page.evaluate(()=>hwCfg.variables[0]),variable);
      assert.equal(await first.getByLabel('Reset on entering Startup').isChecked(),false);
      assert.equal(await first.getByLabel('Reset on entering Running').isChecked(),true);
      assert.equal(await first.getByLabel('Reset on entering Shutdown').isChecked(),true);
      assert.equal(await page.evaluate(()=>hwCfg.oil_loops[0].target_variable),variable.id);
      await page.goto(base+'/sequence.html');
      await page.waitForFunction(()=>!document.querySelector('main').inert && hwCfg.variables?.length);
      const checks=await page.evaluate(v=>{
        const target=getEnabledActuators().find(a=>a.target===v.id);
        const source=getEnabledSensors().find(a=>a.source===v.id);
        const action={target:v.id,act:target.actuator};
        return {target:target.label,source:source.label,demand:actionStoredValue(action,2.8),display:actionDisplayValue(action,actionStoredValue(action,2.8))};
      },variable);
      assert.equal(checks.target,variable.name);assert.equal(checks.source,variable.name);
      assert.equal(checks.display,2.8);assert.ok(Math.abs(checks.demand-2.8/6)<1e-6);
      await page.evaluate(v=>{
        addBlock('startup','SetOutput::'+v.id);
        const index=hwCfg.startup_seq.length-1;
        updateSetOutput('startup',index,null,'2.8');
      },variable);
      const action=await page.evaluate(()=>hwCfg.startup_enter_actions.at(-1)[0]);
      assert.equal(await page.locator('#list-startup .block-card').last().locator('.block-cond').textContent(),'2.8');
      assert.equal(action.target,variable.id);
      assert.ok(Math.abs(action.value-2.8/6)<1e-6);
      await page.evaluate(()=>addBlock('startup','OilPumpOn'));
      const linked=page.locator('#list-startup .block-card[data-block="OilPumpOn"]').last();
      await linked.locator('.block-name').click();
      const demand=linked.getByLabel('Startup oil pump demand source');
      await demand.selectOption(variable.id,{timeout:3500});
      assert.equal(await linked.locator('.block-cond').textContent(),variable.name);
      const opened=page.waitForEvent('popup',{timeout:8000});
      await linked.locator('.variable-settings').first().click({timeout:5000});
      const settings=await opened;
      await settings.locator('#internal-variables[open] details[open].deep-link-target').waitFor({timeout:8000});
      assert.equal(await settings.locator('.deep-link-target').getAttribute('data-subcard'),variable.id);
      await settings.close();
      assert.equal(await demand.inputValue(),variable.id);
      // A realistic long sequence must retain references beyond slot 16.
      await page.evaluate(v=>{
        for(let i=hwCfg.startup_seq.length;i<32;i++){
          addBlock('startup','SetOutput::'+v.id);
          updateSetOutput('startup',i,null,String((i+1)/10));
        }
      },variable);
      assert.equal(await page.locator('#list-startup .block-card').count(),32);
      await require('./save_controls_helper.cjs').clickSaveControls(page,'#save-btn');
      const conflict=page.locator('#ot-dialog-message');
      await page.locator('#ot-dialog-links button').first().waitFor({timeout:6000});
      assert.match(await conflict.innerText(),/Oil pressure target.*bar.*%/);
      const review=page.waitForEvent('popup',{timeout:5000});
      await page.locator('#ot-dialog-links button').filter({hasText:'(bar)'}).click();
      const oilPage=await review;
      await oilPage.locator('#oil-loop-controller-0[open]').waitFor({timeout:8000});
      await oilPage.close();
      assert.equal(await demand.inputValue(),variable.id);
      await require('./save_controls_helper.cjs').clickSaveControls(page,'#save-btn');
      await page.getByRole('button',{name:'Keep both'}).click({timeout:6000});
      await page.waitForFunction(()=>document.querySelector('#save-status').textContent.includes('Saved'));
      await page.reload();
      await page.waitForFunction(()=>!document.querySelector('main').inert && hwCfg.variables?.length);
      assert.equal(await page.locator('#list-startup .block-card').count(),32);
      // Reopening a saved mixed profile or editing an unrelated field must not warn again.
      const checksByUnit=await page.evaluate(async id=>{
        const original=OTDialog.confirm;
        const seen=[];
        try{
          OTDialog.confirm=async text=>{seen.push(text);return false};
          await OTUnits.review(hwCfg,cfg);
          const h={variables:hwCfg.variables,controllers:{idle_pressure_variable:id},
            oil_loops:[{target_source:4,target_variable:id}],startup_seq:['SetOutput'],
            startup_enter_actions:[[{target:id,value:.5}]]};
          OTUnits.baseline({},{});
          await OTUnits.review(h,{rules:[{kind:1,source:'oil_press',input_min_variable:id}]});
          const first=seen.length;
          h.startup_seq=['TimedDelay'];
          h.startup_wait_inputs=[{time_variable:id}];
          await OTUnits.review(h,{rules:[]});
          return [first,seen.length,seen[0]];
        }finally{OTDialog.confirm=original;OTUnits.baseline(hwCfg,cfg)}
      },variable.id);
      assert.deepEqual(checksByUnit.slice(0,2),[0,1]);
      assert.match(checksByUnit[2],/bar and seconds/);
      assert.equal(await demand.inputValue(),variable.id);
      assert.equal(await linked.locator('.block-cond').textContent(),variable.name);
      const last=await page.evaluate(()=>hwCfg.startup_enter_actions[31][0]);
      assert.equal(last.target,variable.id);
      const recap=page.locator('#final-state-startup .fs-row').filter({
        has:page.locator('.fs-label',{hasText:variable.name})
      });
      assert.equal(await recap.locator('.fs-val').textContent({timeout:3000}),'3.2');
      assert.ok(Math.abs(last.value-3.2/6)<1e-6);
      await page.goto(base+'/controllers.html');
      await editor.waitFor();
      await page.evaluate(v=>{
        addInternalVariable();
        editInternalVariable(1,'name','High oil pressure');
        editInternalVariable(1,'reset_modes',0);
        createControllerForOutput(v.id);
        const index=cfg.rules.length-1;
        updateSimpleControl(index,'kind',0);
        updateSimpleControl(index,'source',hwCfg.variables[1].id);
        updateSimpleControl(index,'op',0);
        updateSimpleControl(index,'threshold',.5);
        updateSimpleControl(index,'on_value',4/6);
        updateSimpleControl(index,'off_value',2.8/6);
      },variable);
      const rule=await page.evaluate(()=>structuredClone(cfg.rules.at(-1)));
      assert.equal(rule.target,variable.id);
      assert.equal(rule.kind,0);
      assert.equal(rule.source,await page.evaluate(()=>hwCfg.variables[1].id));
      await page.evaluate(async()=>{OTDialog.confirm=async()=>true;await saveConfig();});
      await page.locator('#save-recap-confirm-btn').click();
      await page.waitForFunction(()=>!_controllerRulesDirty&&!_controllerHardwareDirty&&!_cfgSavePending);
      await page.reload();await editor.waitFor();
      assert.equal(await page.evaluate(()=>cfg.rules.at(-1).target),variable.id);
      assert.deepEqual(Object.keys(await page.evaluate(()=>hwCfg.variables[1])).sort(),['id','initial','maximum','minimum','name','reset_modes']);
      const booleanCard=editor.locator('[data-variable-index="1"]');
      assert.equal(await booleanCard.getByLabel('Initial value',{exact:true}).count(),1);
      assert.equal(await booleanCard.getByLabel('Unit',{exact:true}).count(),0);
      assert.equal(await booleanCard.getByLabel('Type',{exact:true}).count(),0);
      assert.equal(await booleanCard.getByRole('checkbox',{checked:true}).count(),0);
      assert.equal(await booleanCard.getByLabel('Minimum',{exact:true}).count(),1);
      await page.goto(base+'/sequence.html');
      await page.waitForFunction(()=>!document.querySelector('main').inert && hwCfg.variables?.length===2);
      const numericChecks=await page.evaluate(()=>{
        const variable=hwCfg.variables[1];
        const target=getEnabledActuators().find(a=>a.target===variable.id);
        const row={target:variable.id,act:target.actuator};
        return {mode:target.mode,on:actionStoredValue(row,1),off:actionStoredValue(row,0)};
      });
      assert.deepEqual(numericChecks,{mode:'pct',on:1,off:0});
      const variables=await page.evaluate(()=>hwCfg.variables.map((v,i)=>({...v,value:i===0?2.8:1})));
      const loadDashboard=async navigate=>{
        const [response]=await Promise.all([page.waitForResponse(base+'/api/telemetry'),navigate()]);
        assert.equal(response.status(),200);
        assert.equal((await response.json()).mode,'STANDBY');
        await page.waitForFunction(()=>_lastData);
      };
      await loadDashboard(()=>page.goto(base+'/'));
      await page.evaluate(v=>applyData({..._lastData,internal_variables:v}),variables);
      const card=page.locator('#internal-variable-'+variable.id.slice(1));
      await card.waitFor({state:'attached'});
      assert.equal(await card.isVisible(),false);
      const other=page.locator('#internal-variable-'+variables[1].id.slice(1));
      assert.equal(await other.isVisible(),false);
      await page.locator('#dashboard-card-edit-btn').click();
      await page.getByRole('button',{name:'Show Oil pressure target',exact:true}).click();
      await card.waitFor();
      assert.equal(await other.isVisible(),false);
      assert.equal(await card.locator('.value').textContent(),'2.8');
      const display=(unit,value)=>page.evaluate(([unit,value])=>{
        renderInternalVariableCards({internal_variables:[{..._lastData.internal_variables[0],unit,value}]});
        return document.querySelector('.internal-variable-card .value').textContent;
      },[unit,value]);
      await page.evaluate(()=>{setPressUnit('psi',false);setTempUnit('F',false)});
      assert.equal(await display('b',4),'58.015 PSI');
      assert.equal(await display('C',10),'50 °F');
      assert.equal(await display('D',10),'18 Δ°F');
      assert.equal(await display('%',34),'34 %');
      assert.equal(await display('',4),'4');
      await page.evaluate(()=>{setPressUnit('bar',false);setTempUnit('C',false)});
      // Match dashboard navigation so WebKit doesn't tear down an active REST response.
      assert.equal(await page.evaluate(()=>{
        window.dispatchEvent(new Event('ot:navigation-prepare'));
        return window.OTWaitForTelemetryIdle(1600);
      }),true,'dashboard telemetry must drain before reload');
      assert.deepEqual(errors,[]);
      await loadDashboard(()=>page.reload());
      await page.evaluate(v=>applyData({..._lastData,internal_variables:v}),variables);
      await card.waitFor();
      assert.equal(await other.isVisible(),false);
      await page.locator('#dashboard-card-edit-btn').click();
      await card.getByRole('button',{name:'Hide Oil pressure target',exact:true}).click();
      assert.equal(await card.isVisible(),false);
      assert.deepEqual(errors,[]);
      console.log(engine.name()+': variable creation, oil target selection, save/reload and sequence engineering-unit conversion passed');
    }finally{await browser.close();}
  }
})().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
