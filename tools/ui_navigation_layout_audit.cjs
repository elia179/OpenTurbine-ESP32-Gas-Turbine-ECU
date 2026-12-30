const assert = require('node:assert/strict');
const {chromium, firefox, webkit} = require('playwright');

(async () => {
  globalThis.OT_UI_SIM_PORT = 17550 + Math.floor(Math.random()*80);
  await import('./ui_mock_server.mjs');
  const base = 'http://127.0.0.1:' + OT_UI_SIM_PORT;
  const main = ['Dashboard','Tools','Log','System'];
  const setup = ['Hardware','Calibration','Controllers','Safety','Sequence'];
  const routes = [main[0],...setup,...main.slice(1)];
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.addInitScript(() => {
        for(const key of ['ot_beta_notice_ack_v1','ot_theme_onboarded_v1','ot_gs_dismissed'])localStorage.setItem(key,'1');
      });
      await page.request.post(base+'/__sim/reset');
      await page.request.post(base+'/__sim/data',{data:{mode:'STANDBY',config_locked:false}});
      await page.goto(base+'/');
      const more = page.locator('.ot-more');
      const panel = page.locator('#ot-more-pages');
      await more.tap();
      assert.deepEqual(await panel.locator('a').allTextContents(),setup);
      await page.keyboard.press('Escape');
      assert.equal(await panel.isVisible(),false);
      for(const name of [...routes.slice(1),'Dashboard']) {
        const link = page.locator('nav a').filter({hasText:new RegExp('^'+name+'$')});
        if(!await link.isVisible())await more.tap();
        await link.tap();
        await page.locator('nav.ot-nav a[aria-current="page"]').filter({hasText:name}).waitFor({state:'attached'});
        await page.waitForLoadState('load');
        await page.waitForTimeout(300);
        // Setup pages keep their siblings in view. Other pages open them on demand.
        assert.equal(await panel.isVisible(),setup.includes(name));
        if(name==='Calibration'){
          await page.locator('.cal-groups section:visible').first().waitFor();
          const sections=await page.evaluate(()=>[...document.querySelectorAll('.cal-groups section:not([hidden])')].map(section=>[
            section.querySelector('h2').textContent,
            [...section.querySelectorAll('.sensor-row')].filter(row=>row.offsetWidth).map(row=>row.id)
          ]));
          assert.ok(sections.every(([,ids])=>ids.length>0),'Empty calibration section');
          assert.deepEqual(sections,await page.locator('#calibration-jump optgroup').evaluateAll(groups=>
            groups.map(g=>[g.label,[...g.children].map(o=>o.value)])),'Calibration menu and visible groups must match');
          await page.locator('#calibration-jump-wrap button').click();
        }
        if(setup.includes(name)){
          // On a phone, Setup opens the page menu here too, and the page stays where it is.
          const top=()=>page.evaluate(()=>[Math.round(document.querySelector('main').getBoundingClientRect().top),Math.round(document.querySelector('nav').getBoundingClientRect().height)]);
          const sheet=()=>panel.evaluate(e=>getComputedStyle(e).position==='fixed'&&e.getBoundingClientRect().bottom<=document.querySelector('.ot-links').getBoundingClientRect().top+1);
          const rest=await top();
          assert.equal(await sheet(),false);
          for(const close of [()=>more.tap(),()=>page.keyboard.press('Escape'),()=>page.touchscreen.tap(195,130)]){
            await more.tap();
            assert.equal(await sheet(),true,name+': Setup must open the page menu');
            assert.equal(await more.getAttribute('aria-expanded'),'true');
            assert.deepEqual(await top(),rest,name+': the page must not jump');
            await close();
            assert.equal(await sheet(),false,name+': the page menu must close');
          }
        }
        for (const width of [320,390,820,980,1280,390]) {
          await page.setViewportSize({width,height:width===820?480:844});
          const dock=await page.evaluate(()=>matchMedia('(max-width:520px),(max-width:960px) and (pointer:coarse)').matches);
          assert.equal(dock||width>520,true);
          assert.deepEqual(await page.locator('nav .ot-links > a').allTextContents(),main);
          assert.deepEqual(await panel.locator('a').allTextContents(),setup);
          assert.equal(await page.locator('nav a').count(),9);
          assert.equal(await page.locator('.ot-page-name').isVisible(),dock);
          assert.equal(await page.locator('.ot-page-name').textContent(),name);
          const issues=await page.evaluate(dock=>{
            const links=document.querySelector('.ot-links').getBoundingClientRect();
            const save=document.querySelector('.ot-managed-save');
            const problems=[];
            if(document.documentElement.scrollWidth>innerWidth+1)problems.push('overflow');
            if(dock&&save&&getComputedStyle(save).visibility==='visible'&&getComputedStyle(save).position==='fixed'&&save.getBoundingClientRect().bottom>links.top+1)problems.push('save overlap');
            for(const a of document.querySelectorAll('nav .ot-links > a,nav .ot-more')){
              const r=a.getBoundingClientRect();
              if(r.left<0||r.right>innerWidth+1||r.height<42||a.scrollWidth>a.clientWidth+1)problems.push(a.textContent);
            }
            return problems;
          },dock);
          assert.deepEqual(issues,[],engine.name()+' '+name+' '+width+' '+issues.join(','));
        }
        console.log(engine.name(), name, 'navigation, rotation and widths passed');
      }
      await page.setViewportSize({width:390,height:844});
      await more.tap();
      await panel.locator('a').filter({hasText:'Hardware'}).tap();
      await page.waitForFunction(()=>document.querySelectorAll('#hw-jump optgroup').length>1);
      const devices=await page.locator('#hw-jump option').allTextContents();
      assert.deepEqual(devices.slice(1),await page.evaluate(()=>hardwareJumpCards().map(card=>
        card.querySelector(card.matches('.hw-item-card')?'strong':'.hw-title').firstChild.textContent)),'Hardware menu and cards must match');
      for(const index of [devices.length-2,0,Math.floor(devices.length/2)]){
        await page.locator('#hw-jump').selectOption(String(index));
        await page.waitForFunction(index=>{
          const rect=hardwareJumpCards()[index].getBoundingClientRect();
          return hardwareJumpCards()[index].matches('.deep-link-target') &&
            rect.bottom>document.querySelector('nav').getBoundingClientRect().bottom &&
            rect.top+50<document.querySelector('.ot-links').getBoundingClientRect().top;
        },index);
      }
      await page.locator('nav a').filter({hasText:'Sequence'}).tap();
      const steps=page.locator('#list-startup .block-card');
      await steps.first().waitFor();
      const before=await steps.count();
      await page.locator('#tab-startup .add-btn').filter({hasText:'Add block'}).tap();
      await page.locator('#block-picker-list .block-picker-option').filter({hasText:'Timed Delay'}).tap();
      assert.equal(await steps.count(),before+1);
      const delay=steps.last().locator('.block-params.open input[id$="-timed_delay_ms"]');
      await delay.waitFor();
      const rect=await delay.boundingBox();
      assert.ok(rect.y>40&&rect.y+rect.height<780,'new delay should be in view');
      await more.tap();
      assert.equal(await panel.evaluate(e=>getComputedStyle(e).position),'fixed');
      await panel.locator('a').filter({hasText:'Controllers'}).tap();
      await page.locator('#ot-app-dialog.show').waitFor();
      await page.locator('#ot-dialog-cancel').tap();
      assert.equal(await steps.count(),before+1);
      assert.equal(await delay.isVisible(),true);
      console.log(engine.name(),'hardware jumps, add/edit step and unsaved navigation passed');
      assert.deepEqual(errors,[]);
    } finally {await browser.close();}
  }
})().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
