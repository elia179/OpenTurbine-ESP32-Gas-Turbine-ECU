// Isolated simulator: UI unit conversion, explicit idle choices and persistence.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {gunzipSync} = require('node:zlib');
const {chromium} = require('playwright');
(async()=>{
  const port=13000+Math.floor(Math.random()*200), base=`http://127.0.0.1:${port}`;
  globalThis.OT_UI_SIM_PORT=port; await import('./ui_mock_server.mjs');
  const browser=await chromium.launch({headless:true,executablePath:process.env.OT_BROWSER_EXECUTABLE});
  try {
    for(const bundle of ['source','packaged']) {
      const page=await browser.newPage({viewport:{width:1200,height:1000}}), errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      await page.addInitScript(()=>{
        localStorage.setItem('ot_beta_notice_ack_v1','1');
        localStorage.setItem('ot_theme_onboarded_v1','1');
        localStorage.setItem('ot_gs_dismissed','1');
      });
      if(bundle==='packaged') await page.route(/\/(controllers\.html|app\.js|style\.css)(?:\?.*)?$/,async route=>{
        const name=path.basename(new URL(route.request().url()).pathname);
        await route.fulfill({status:200,contentType:name.endsWith('.html')?'text/html':name.endsWith('.js')?'application/javascript':'text/css',body:gunzipSync(fs.readFileSync(path.resolve(__dirname,'../data',name+'.gz')))});
      });
      await page.request.post(`${base}/__sim/reset`);
      const initial=await (await page.request.get(`${base}/__sim/state`)).json();
      initial.hardware.controllers.dynamic_idle=false;
      initial.settings.dynamic_idle.fuel_mode=0;
      initial.settings.rules[0].output_min=.12345;
      initial.settings.rules[0].output_max=.98765;
      await page.request.post(`${base}/api/ecu_config`,{data:initial});
      await page.request.post(`${base}/__sim/data`,{data:{mode:'STANDBY',config_locked:false}});
      await page.goto(`${base}/controllers.html`);
      await page.locator('#cf-fi_mode').waitFor({state:'attached'});
      await page.evaluate(()=>document.querySelectorAll('details').forEach(el=>el.open=true));
      assert.match(await page.locator('[data-configured-idle-source]').innerText(),/Idle input/);
      const low=page.getByLabel('Minimum throttle (%)',{exact:true}), high=page.getByLabel('Full throttle (%)',{exact:true});
      const fuelMinimum=page.getByLabel('Fuel at minimum throttle (%)',{exact:true});
      assert.equal(await low.inputValue(),'0'); assert.equal(await high.inputValue(),'100');
      assert.equal(await fuelMinimum.inputValue(),'12.345');
      await high.fill('87.65'); await high.press('Tab');
      assert.ok(Math.abs(await page.evaluate(()=>cfg.rules[0].input_max)-.8765)<1e-12);
      await fuelMinimum.fill('12.3456');
      await fuelMinimum.press('Tab');
      assert.ok(Math.abs(await page.evaluate(()=>cfg.rules[0].output_min)-.123456)<1e-12);
      const useIdle=page.getByRole('checkbox',{name:/Use idle fuel/});
      assert.equal((await useIdle.boundingBox()).width,16);
      const idleRow = useIdle.locator('..');
      assert.ok((await idleRow.boundingBox()).height >= 32);
      await idleRow.click({position:{x:50,y:16}});
      assert.ok(await useIdle.isChecked());
      const sourceLink = useIdle.locator('xpath=../..').getByRole('link');
      assert.equal(await sourceLink.getAttribute('href'),'#cf-fi_input');
      assert.match(await sourceLink.locator('..').innerText(),/Manual fallback 12\.3456% if idle is unavailable/);
      await page.locator('#cf-fi_input').evaluate(el=>{ el.closest('.config-group').open=false; });
      await sourceLink.click();
      await page.waitForFunction(()=>document.querySelector('#cf-fi_input')?.closest('.cfg-field').classList.contains('deep-link-target'));
      assert.ok(await page.locator('#cf-fi_input').isVisible());
      const liveMinimum=page.locator('[data-idle-mapping-value]');
      assert.ok(await liveMinimum.isDisabled());
      assert.equal(await liveMinimum.inputValue(),'');
      assert.ok(await useIdle.evaluate(el=>el.closest('.cfg-field').contains(document.querySelector('[data-idle-mapping-value]'))));
      await page.evaluate(()=>updateLiveBadges({mode:'STARTUP',main_fuel_mapping_minimum:.251,
        main_fuel_mapping_controller_id:Number(cfg.rules[0].controller_id)}));
      assert.equal(await liveMinimum.inputValue(),'25.1');
      await page.evaluate(()=>updateLiveBadges({mode:'SHUTDOWN',main_fuel_mapping_minimum:.31,
        main_fuel_mapping_controller_id:65535}));
      assert.equal(await liveMinimum.inputValue(),'');
      await page.evaluate(()=>updateLiveBadges({mode:'SHUTDOWN',main_fuel_mapping_minimum:.251,
        main_fuel_mapping_controller_id:Number(cfg.rules[0].controller_id)}));
      assert.equal(await liveMinimum.inputValue(),'25.1');
      await page.evaluate(()=>updateLiveBadges({mode:'STANDBY',main_fuel_mapping_minimum:-1,
        main_fuel_mapping_controller_id:0}));
      assert.equal(await liveMinimum.inputValue(),'');
      const idleMapChange=await page.evaluate(()=>_buildChanges());
      assert.ok(idleMapChange.some(row=>row.label.endsWith('Use idle fuel') && row.now==='On'));
      await useIdle.uncheck();
      assert.equal(await fuelMinimum.inputValue(),'12.3456');
      assert.deepEqual(errors,[]);
      // An edited unrelated field must survive rerendering the idle choice.
      await page.locator('#cf-th_mx').fill('47.25');
      await page.locator('#cf-fi_mode').selectOption('2');
      await page.evaluate(()=>document.querySelectorAll('details').forEach(el=>el.open=true));
      await page.locator('#cf-fi_fixed').fill('32.25');
      await page.locator('#cf-fi_fixed').press('Tab');
      assert.match(await page.locator('[data-configured-idle-source]').innerText(),/Fixed · 32.25%/);
      await useIdle.check();
      const fixedHelp = useIdle.locator('xpath=../..').locator('.cfg-desc');
      assert.match(await fixedHelp.innerText(),/Fixed idle fuel setting 32\.25%/);
      assert.doesNotMatch(await fixedHelp.innerText(),/fallback|12\.3456%/);
      assert.equal(await fixedHelp.getByRole('link').getAttribute('href'),'#cf-fi_fixed');
      const aboutIdle = useIdle.locator('xpath=../..').locator('details.cfg-help');
      await aboutIdle.evaluate(el=>{el.open=false;});
      await aboutIdle.locator('summary').click();
      assert.match(await aboutIdle.innerText(),/while this controller is active/);
      await useIdle.uncheck();
      assert.equal(await page.evaluate(()=>cfg.throttle.idle_max_pct),47.25);
      assert.equal(await page.locator('[data-idle-floor-note]').count(),1);
      const saved=await page.evaluate(()=>({hardware:hwCfg,settings:cfg}));
      await page.request.post(`${base}/api/ecu_config`,{data:saved});
      await page.reload();
      assert.equal(await page.locator('#cf-fi_mode').inputValue(),'2');
      assert.equal(await page.locator('#cf-fi_fixed').inputValue(),'32.25');
      await page.evaluate(()=>document.querySelectorAll('details').forEach(el=>el.open=true));
      await page.locator('#cf-fi_fixed').fill('0'); await page.locator('#cf-fi_fixed').press('Tab');
      assert.equal(await page.locator('[data-idle-floor-note]').count(),0);
      await page.locator('#cf-fi_mode').selectOption('1');
      assert.equal(await page.locator('[data-idle-floor-note]').count(),0);
      assert.equal(await page.locator('#cf-fi_fixed').count(),0);
      assert.match(await page.locator('[data-configured-idle-source]').innerText(),/Off · no idle floor/);
      await page.locator('#cf-fi_mode').selectOption('4');
      assert.equal(await page.evaluate(()=>hwCfg.controllers.dynamic_idle),true);
      assert.equal(await page.locator('.automatic-idle-settings').count(),1);
      await page.locator('#cf-fi_mode').selectOption('3');
      assert.equal(await page.evaluate(()=>hwCfg.controllers.dynamic_idle),false);
      assert.equal(await page.locator('.automatic-idle-settings').count(),0);
      await page.evaluate(()=>document.querySelectorAll('details').forEach(el=>el.open=true));
      assert.equal(await page.locator('#cf-fi_input').inputValue(),'');
      assert.match(await page.locator('#cf-fi_input').innerText(),/Automatic: configured Idle Input/);
      assert.equal(await page.locator('#cf-fi_low').count(),0,'automatic uses the calibrated Idle Input');
      await page.locator('#cf-fi_input').selectOption('operator_throttle');
      assert.equal(await page.locator('#cf-fi_high').inputValue(),'100');
      await page.locator('#cf-fi_high').fill('87.65'); await page.locator('#cf-fi_high').press('Tab');
      assert.ok(Math.abs(await page.evaluate(()=>cfg.dynamic_idle.input_high)-.8765)<1e-12);
      assert.match(await page.locator('[data-configured-idle-source]').innerText(),/0–87.65 %/);
      await page.locator('#cf-fi_input').selectOption('battery_voltage');
      await page.locator('#cf-fi_low').fill('10.5'); await page.locator('#cf-fi_low').press('Tab');
      await page.locator('#cf-fi_high').fill('14.25'); await page.locator('#cf-fi_high').press('Tab');
      assert.equal(await page.locator('#cf-fi_low').getAttribute('aria-label'),'Idle Input Low (V)');
      assert.match(await page.locator('[data-configured-idle-source]').innerText(),/10.5–14.25 V/);
      const changes=await page.evaluate(()=>_buildChanges());
      assert.ok(changes.some(row=>row.label==='Idle / Idle Input Channel' && /Batt/i.test(row.now)));
      assert.ok(changes.some(row=>row.label==='Idle / Idle Input High' && row.now==='14.25 V'));
      // Every theme: unsaved changes use the edit accent, not an amber warning
      // glow across the whole section. Errors retain a separate red marker.
      for (const theme of ['carbon','ember','slate','midnight','contrast','daylight']) {
        await page.evaluate(theme=>OTTheme.set(theme),theme);
        await page.waitForFunction(()=>{
          const probe=document.createElement('span');probe.style.color='var(--accent)';document.body.append(probe);
          const expected=getComputedStyle(probe).color;probe.remove();
          return getComputedStyle(document.getElementById('cf-fi_input')).borderTopColor===expected;
        });
        assert.equal(await page.locator('#cf-fi_input').evaluate(el=>getComputedStyle(el).borderTopColor),await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()).then(async accent=>page.evaluate(accent=>{const el=document.createElement('span');el.style.color=accent;document.body.append(el);const color=getComputedStyle(el).color;el.remove();return color},accent)));
        assert.equal(await page.locator('#cf-fi_mode').evaluate(el=>getComputedStyle(el.closest('.config-group')).boxShadow),'none');
      }
      const selected=await page.evaluate(()=>({hardware:hwCfg,settings:cfg}));
      await page.request.post(`${base}/api/ecu_config`,{data:selected}); await page.reload();
      await page.locator('#cf-fi_input').waitFor({state:'attached'});
      await page.evaluate(()=>document.querySelectorAll('details').forEach(el=>el.open=true));
      assert.equal(await page.locator('#cf-fi_input').inputValue(),'battery_voltage');
      assert.equal(await page.locator('#cf-fi_low').inputValue(),'10.5');
      assert.equal(await page.locator('#cf-fi_high').inputValue(),'14.25');
      await page.locator('#cf-fi_high').fill('10.5'); await page.locator('#cf-fi_high').press('Tab');
      const prompts=await page.evaluate(async()=>{
        const messages=[], original=OTDialog.alert;
        OTDialog.alert=async message=>messages.push(message);
        try {await validateBeforeSave(cfg);} finally {OTDialog.alert=original;}
        return messages;
      });
      assert.ok(prompts.some(message=>/Idle Input Low and High must differ/.test(message)));
      await page.locator('#cf-fi_high').fill('14.25'); await page.locator('#cf-fi_high').press('Tab');
      // Removal must expose the unresolved saved selection, never choose a
      // different registry row or silently revert to the dedicated Idle Input.
      await page.evaluate(()=>{
        hwCfg.channel_registry.inputs=hwCfg.channel_registry.inputs.filter(row=>row.id!=='battery_voltage');
        renderForm(true); document.querySelectorAll('details').forEach(el=>el.open=true);
      });
      assert.equal(await page.locator('#cf-fi_input').inputValue(),'battery_voltage');
      assert.match(await page.locator('[data-configured-idle-source]').innerText(),/Selected input unavailable/);
      const missing=await page.evaluate(async()=>{
        const messages=[],original=OTDialog.alert; OTDialog.alert=async message=>messages.push(message);
        try {await validateBeforeSave(cfg);} finally {OTDialog.alert=original;} return messages;
      });
      assert.ok(missing.some(message=>/choose a fitted input channel/.test(message)));
      await page.locator('#cf-fi_input').selectOption('operator_throttle');
      for(const font of ['native','alternate']) {
        const override=font==='alternate'?await page.addStyleTag({content:':root{--font-ui:Arial,sans-serif;--font-mono:"Courier New",monospace}'}):null;
        for(const width of [320,390,768,1200]) {
        await page.setViewportSize({width,height:1000});
        const layout=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,
          outside:[...document.querySelectorAll('body *')].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().right>innerWidth+1).map(e=>({tag:e.tagName,id:e.id,cls:e.className,right:Math.round(e.getBoundingClientRect().right),text:e.textContent?.trim().slice(0,100)})).slice(-20)}));
        assert.ok(layout.scroll<=width+1,`${bundle} ${font}: overflow at ${width}: ${JSON.stringify(layout)}`);
        }
        if(override)await override.evaluate(el=>el.remove());
      }
      assert.deepEqual(errors,[]);
      // Automatic settings must be visible in the default configured filter,
      // including incomplete hardware. Merely seeing a heading is not a test.
      await page.setViewportSize({width:1200,height:1000});
      async function openIdleState(state) {
        await page.request.post(`${base}/api/ecu_config`,{data:state});
        await page.reload(); await page.locator('#cf-fi_mode').waitFor({state:'attached'});
        await page.evaluate(()=>document.querySelectorAll('details').forEach(el=>el.open=true));
      }
      const automatic=structuredClone(initial);
      automatic.settings.dynamic_idle.fuel_mode=4;
      automatic.hardware.controllers.dynamic_idle=true;
      automatic.settings.throttle.idle_max_pct=35;
      automatic.settings.dynamic_idle.max_multiplier=1.5;
      const governor=structuredClone(automatic);
      Object.assign(governor.settings.dynamic_idle,{source:1,target_rpm:42000});
      Object.assign(governor.settings.rules[0],{kind:2,source:'n2_main',target_source_type:2,
        target_source:'operator_throttle',target_low:32000,target_high:65000});
      await openIdleState(governor);
      const useIdleRpm=page.getByRole('checkbox',{name:/Use idle RPM/});
      const targetLow=page.getByLabel('Target at input low (RPM)',{exact:true});
      await useIdleRpm.check();
      assert.equal(await targetLow.inputValue(),'42000');
      assert.ok(await targetLow.isDisabled());
      const rpmLink = useIdleRpm.locator('xpath=../..').getByRole('link',{name:'Automatic Idle RPM target'});
      await page.locator('#cf-di_tr').evaluate(el=>{ el.closest('.config-group').open=false; });
      await rpmLink.click();
      await page.waitForFunction(()=>document.querySelector('#cf-di_tr')?.closest('.cfg-field').classList.contains('deep-link-target'));
      assert.ok(await page.locator('#cf-di_tr').isVisible());
      assert.ok(await useIdleRpm.evaluate(el=>el.closest('.cfg-field').contains(el.closest('.cfg-field').querySelector('input[type="number"]'))));
      assert.ok((await page.evaluate(()=>_buildChanges())).some(row=>row.label.endsWith('Use idle RPM')&&row.now==='On'));
      governor.settings.rules[0].use_idle_rpm_as_target_minimum=true;
      governor.settings.dynamic_idle.source=0;
      await openIdleState(governor);
      assert.ok(await useIdleRpm.isChecked());
      assert.equal(await targetLow.inputValue(),'32000');
      assert.ok(await targetLow.isEnabled());
      await openIdleState(automatic);
      assert.match(await page.locator('[data-configured-idle-source]').innerText(),/35% base ceiling × 1.5 range multiplier = 52.5%/);
      assert.match(await page.locator('[data-configured-idle-source]').innerText(),/0%–52.5%/);
      assert.equal(await page.locator('#cf-fi_mode option').count(),4);
      assert.doesNotMatch(await page.locator('#cf-fi_mode').innerText(),/Existing|feedback/);
      assert.equal(await page.getByRole('checkbox',{name:'Automatic Idle',exact:true}).count(),0);
      for(const key of ['di_src','di_tr','di_db','di_rl','di_mode','di_ru','di_mx'])
        assert.ok(await page.locator('#cf-'+key).isVisible(),`${bundle}: automatic ${key} visible`);
      assert.equal(await page.locator('#cf-di_tp').isVisible(),false);
      assert.equal(await page.locator('#cf-di_lk').isVisible(),false);
      await page.locator('#cf-di_src').selectOption('2');
      assert.ok(await page.locator('#cf-di_tp').isVisible());
      assert.equal(await page.locator('#cf-di_tr').isVisible(),false);
      const p1Name = await page.evaluate(()=>hwCfg.channel_registry.inputs.find(c=>c.purpose==='p1_pressure').name);
      assert.ok((await page.locator('[data-configured-idle-source]').innerText()).includes('Automatic Idle · '+p1Name));
      assert.ok(await page.getByRole('heading',{name:'Feedback control',exact:true}).isVisible());
      for (const theme of ['carbon','ember','slate','midnight','contrast','daylight']) {
        await page.evaluate(theme=>OTTheme.set(theme),theme);
        for (const width of [320,390,768,1200]) {
          await page.setViewportSize({width,height:1000});
          const layout=await page.evaluate(()=>{
            const bounds=key=>document.getElementById('cf-'+key).closest('.cfg-field').getBoundingClientRect();
            const mode=bounds('fi_mode'), ceiling=bounds('th_mx'), method=bounds('di_mode'), source=bounds('di_src');
            const root=document.querySelector('.idle-setup');
            return {modeY:mode.y,ceilingY:ceiling.y,methodWidth:method.width,sourceWidth:source.width,overflow:root.scrollWidth-root.clientWidth,border:getComputedStyle(root.querySelector('.idle-mode-grid')).borderTopWidth};
          });
          assert.ok(layout.overflow<=1,`${bundle}/${theme}/${width}: idle layout overflow`);
          assert.equal(layout.border,'0px','do not add divider strips to every grid');
          if(width>700) {
            assert.ok(Math.abs(layout.modeY-layout.ceilingY)<2,'mode and fuel ceiling belong in one row');
            assert.ok(layout.methodWidth>layout.sourceWidth*1.8,'method should span the feedback group');
          } else assert.ok(layout.ceilingY>layout.modeY,'mobile fields must stack');
        }
      }
      await page.setViewportSize({width:1200,height:1000});
      await page.locator('#cf-di_mode').selectOption('1');
      assert.ok(await page.locator('#cf-di_pde').isVisible());
      assert.equal(await page.locator('#cf-di_de').isVisible(),false);
      const incomplete=structuredClone(automatic);
      incomplete.hardware.channel_registry.inputs=incomplete.hardware.channel_registry.inputs.filter(row=>!['n1_speed','n2_speed','p1_pressure','p2_pressure'].includes(row.purpose));
      await openIdleState(incomplete);
      assert.ok(await page.locator('#cf-di_src').isVisible(),'missing hardware must not erase settings');
      assert.ok(await page.locator('#cf-di_tr').isVisible());
      assert.match(await page.locator('[data-configured-idle-source]').innerText(),/setup incomplete.*fitted N1 speed/s);
      assert.ok(await page.getByRole('link',{name:'Configure hardware',exact:true}).isVisible());
      assert.equal(await page.locator('.automatic-idle-settings .cfg-inactive-note:visible').count(),0,'missing-hardware explanation should appear once, not below every field');
      assert.doesNotMatch(await page.locator('body').innerText(),/Automatic Idle must be enabled in Hardware > Controllers/);
      const rejection=await page.evaluate(async()=>{const messages=[],old=OTDialog.alert; OTDialog.alert=async text=>messages.push(text);try{await validateBeforeSave(cfg);}finally{OTDialog.alert=old;}return messages;});
      assert.ok(rejection.some(text=>/Automatic Idle needs.*N1/.test(text)));
      const oldAutomatic=structuredClone(automatic);oldAutomatic.settings.dynamic_idle.fuel_mode=0;
      await openIdleState(oldAutomatic);
      assert.equal(await page.locator('#cf-fi_mode').inputValue(),'4');
      assert.ok(await page.locator('#cf-di_src').isVisible());
      assert.equal(await page.evaluate(()=>{collectConfigFields();return cfg.dynamic_idle.fuel_mode;}),0,'display inference must not rewrite old files');
      const oldInput=structuredClone(initial);
      await openIdleState(oldInput);
      assert.equal(await page.locator('#cf-fi_mode').inputValue(),'3');
      assert.equal(await page.evaluate(()=>{collectConfigFields();return cfg.dynamic_idle.fuel_mode;}),0);
      const oldSequence=structuredClone(initial);
      oldSequence.hardware.channel_registry.inputs=oldSequence.hardware.channel_registry.inputs.filter(row=>row.purpose!=='idle');
      oldSequence.hardware.startup_seq=['FuelPumpIdle','TimedDelay'];
      await openIdleState(oldSequence);
      assert.equal(await page.locator('#cf-fi_mode').inputValue(),'0');
      assert.equal(await page.locator('#cf-fi_mode option[value="0"]').getAttribute('hidden'),'');
      assert.match(await page.locator('[data-configured-idle-source]').innerText(),/Choose an idle mode/i);
      assert.equal(await page.evaluate(()=>{collectConfigFields();return cfg.dynamic_idle.fuel_mode;}),0);
      await page.locator('#cf-th_mx').fill('42');await page.locator('#cf-th_mx').press('Tab');
      const review=await page.evaluate(async()=>{const messages=[],old=OTDialog.alert;OTDialog.alert=async text=>messages.push(text);try{await validateBeforeSave(cfg);}finally{OTDialog.alert=old;}return messages;});
      assert.ok(review.some(text=>/Choose an Idle Mode/.test(text)));
      await page.locator('#cf-fi_mode').selectOption('2');
      assert.equal(await page.locator('#cf-fi_mode option').count(),4);
      assert.equal(await page.evaluate(()=>cfg.dynamic_idle.fuel_mode),2);
      assert.deepEqual(errors,[]);
      console.log(`${bundle}: idle modes, automatic settings, missing hardware, old-file preservation/review, units, persistence and responsive layout passed`);
      await page.close();
    }
  } finally {await browser.close();}
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
