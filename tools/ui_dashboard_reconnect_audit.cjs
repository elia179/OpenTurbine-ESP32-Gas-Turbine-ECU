// Isolated regression for compact frames arriving without full metadata.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {gunzipSync} = require('node:zlib');
const {chromium} = require('playwright');
(async()=>{
  const port=13200+Math.floor(Math.random()*200),base=`http://127.0.0.1:${port}`;
  globalThis.OT_UI_SIM_PORT=port;await import('./ui_mock_server.mjs');
  const browser=await chromium.launch({headless:true,executablePath:process.env.OT_BROWSER_EXECUTABLE});
  try {
    for(const bundle of ['source','packaged']) {
      const page=await browser.newPage(),errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      await page.addInitScript(()=>{
        localStorage.setItem('ot_beta_notice_ack_v1','1');
        localStorage.setItem('ot_theme_onboarded_v1','1');
        localStorage.setItem('ot_gs_dismissed','1');
      });
      if(bundle==='packaged')await page.route(/\/(index\.html|app\.js|style\.css)(?:\?.*)?$/,async route=>{
        const name=path.basename(new URL(route.request().url()).pathname);
        await route.fulfill({status:200,contentType:name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':'text/html',body:gunzipSync(fs.readFileSync(path.resolve(__dirname,'../data',name+'.gz')))});
      });
      await page.request.post(base+'/__sim/reset');
      let failures=2,allow=false,boot=4;
      const compact=()=>({cv:2,v:Array(73).fill(0),bc:boot,u:20,m:0,f:0,g:0,h:3,iv:[0,0,0],ov:[0,0,0,0,0,0]});
      await page.route('**/api/telemetry',route=>route.fulfill({json:compact()}));
      await page.route('**/api/data',async route=>{
        if(failures-->0)return route.fulfill({status:503,json:{error:'busy'},headers:{'Retry-After':'1'}});
        if(!allow)return route.fulfill({json:{_snapshot_deferred:true}});
        return route.continue();
      });
      await page.goto(base+'/index.html');
      await page.locator('#dashboard-loading-banner').waitFor({state:'visible'});
      await page.evaluate(frame=>applyData(frame),compact());
      assert.equal(await page.locator('#btn-start').isEnabled(),false);
      assert.equal(await page.locator('#btn-stop').isEnabled(),true);
      assert.equal(await page.locator('#oil-card').isVisible(),false);
      assert.equal(await page.locator('[data-registry-output-id="0"]').count(),0);
      allow=true;
      await page.waitForFunction(()=>!document.body.classList.contains('dashboard-awaiting-snapshot'));
      assert.equal(await page.locator('#oil-card').isVisible(),true);
      await page.evaluate(()=>{
        applyData({mode:'STANDBY'});
        if (!document.getElementById('btn-stop').disabled) throw new Error('STOP should be idle in fresh STANDBY');
        setTelemetryStale(true, 6000);
        if (document.getElementById('btn-stop').disabled) throw new Error('Stale STANDBY blocked STOP');
        if (!document.getElementById('btn-start').disabled) throw new Error('Stale data must still block START');
        applyData({mode:'STANDBY'});
      });
      const controls = await page.evaluate(async () => {
        const stop = document.getElementById('btn-stop');
        const start = document.getElementById('btn-start');
        const originalFetch = window.fetch;
        const requests = [];
        window.fetch = (url, options) => {
          if (['/api/start','/api/start-limited','/api/stop','/api/hardware'].includes(new URL(url,location.href).pathname)) {
            requests.push([url,options?.method]);
            return Promise.resolve(new Response('{"ok":true}'));
          }
          return originalFetch(url,options);
        };
        try {
          applyData({mode:'STANDBY',extra_cooldown_active:true});
          const cooldown = {stopEnabled:!stop.disabled,startBlocked:start.disabled};
          stop.click();
          applyData({mode:'STANDBY',extra_cooldown_active:false,startup_seq_count:3});
          _telemetryStale = false;
          await showStartConfirm();
          const checks = document.getElementById('start-confirm-checks');
          const countShown = checks.textContent.includes('3 blocks');
          const saved = _lastData;
          const rows = () => Array.from(checks.querySelectorAll('.start-confirm-checks-row'),
            row => row.lastElementChild.textContent);
          _lastData = {...saved, has_n1:true, n1:0, n1_healthy:true, has_tot:true,
            egt_source:1, tot:null, tot_healthy:true, has_oil_press:true, oil:3, oil_healthy:false,
            stop_switch_configured:true,stop_switch_healthy:false,stop_switch_active:false};
          renderStartChecks();
          const feedback=rows().slice(1,5);
          _lastData = {...saved, mode:'STANDBY', has_tot:true, egt_source:1,
            start_feedback:4100, limited_start_allowed:false, bench_mode:false};
          renderStartChecks();
          if (!checks.textContent.includes('Idle input') || !document.getElementById('btn-confirm-start').disabled)
            throw Error('A second failed input must be visible and prevent normal START');
          _lastData = {..._lastData, start_feedback:1, limited_start_allowed:true,
            limited_start_sensor:'N1 speed', limp_throttle_cap:35};
          renderStartChecks();
          if (!checks.textContent.includes('35%') || document.getElementById('btn-confirm-start').disabled)
            throw Error('Eligible reduced power start must show the configured fuel cap');
          _lastData = saved;
          renderStartChecks();
          applyData({mode:'STANDBY',start_feedback:4,limited_start_allowed:true,limited_start_sensor:'TOT'});
          await confirmStart();
          const reconfirm = {
            updated:document.getElementById('btn-confirm-start').textContent === 'Start Reduced Power',
            notice:checks.textContent.includes('Review and confirm again'),
            requests:requests.length
          };
          await confirmStart();
          return {cooldown,requests,countShown,feedback,reconfirm};
        } finally {
          window.fetch = originalFetch;
        }
      });
      assert.deepEqual(controls.cooldown,{stopEnabled:true,startBlocked:true});
      assert.equal(controls.countShown,true);
      assert.deepEqual(controls.feedback,['0 RPM · OK','Unavailable','FAULT','Unavailable']);
      assert.deepEqual(controls.reconfirm,{updated:true,notice:true,requests:1});
      assert.deepEqual(controls.requests,[['/api/stop','POST'],['/api/start-limited?ecu_id=0123456789ab&feedback=4','POST']]);
      await page.setViewportSize({width:667,height:320});
      await page.evaluate(() => showStartConfirm());
      const confirm = page.locator('#btn-confirm-start');
      await confirm.scrollIntoViewIfNeeded();
      await confirm.evaluate(button => {
        const bounds = button.getBoundingClientRect();
        if (bounds.top < 0 || bounds.bottom > innerHeight) throw new Error('START confirmation is clipped');
      });
      await page.evaluate(() => cancelStart());
      // A reboot loses metadata even though compact values keep arriving.
      boot=5;allow=false;failures=1;
      await page.request.post(base+'/__sim/data',{data:{boot_count:boot,uptime_s:20}});
      await page.evaluate(frame=>applyData(frame),compact());
      assert.equal(await page.locator('#dashboard-loading-banner').isVisible(),true);
      assert.equal(await page.locator('#btn-start').isEnabled(),false);
      await page.evaluate(frame=>applyData(frame),compact());
      assert.equal(await page.locator('[data-registry-output-id="0"]').count(),0);
      allow=true;
      await page.waitForFunction(()=>!document.body.classList.contains('dashboard-awaiting-snapshot'));
      assert.equal(await page.locator('#oil-card').isVisible(),true);
      let busy = true;
      const second = await browser.newPage();
      await second.route('**/api/telemetry', route => busy
        ? route.fulfill({status:503,json:{error:'ECU is busy'},headers:{'Retry-After':'1'}}) : route.continue());
      await second.goto(base+'/index.html');
      await second.waitForFunction(()=>document.getElementById('telemetry-stale-banner')?.textContent.includes('ECU busy'));
      assert.equal(await second.locator('#btn-start').isDisabled(),true);
      assert.equal(await page.locator('#telemetry-stale-banner').isVisible(),false);
      busy = false;
      await second.locator('#telemetry-stale-banner').waitFor({state:'hidden'});
      await second.close();
      await page.route('**/api/command', route => route.fulfill({status:409, json:{error:'Transfer busy'}}));
      const abStopRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/ab-stop');
      assert.equal(await page.evaluate(async()=> (await sendAbCmd('AB_STOP')).ok), true);
      assert.equal((await abStopRequest).postData(), null);
      const unconfirmed = await page.evaluate(async()=>{
        const realFetch = window.fetch;
        const realAlert = window.alert;
        let attempts = 0;
        let message = '';
        window.alert = text => { message = text; };
        window.fetch = (url, options) => {
          if (new URL(url, location.href).pathname !== '/api/stop') return realFetch(url, options);
          attempts++;
          return new Promise((resolve, reject)=>{
            options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true});
          });
        };
        try { return {reply:await sendCmd('/api/stop'), attempts, message}; }
        finally { window.fetch = realFetch; window.alert = realAlert; }
      });
      // A refused connection: STOP is repeated, START is sent once only.
      const refused = await page.evaluate(async () => {
        const realFetch = window.fetch, realAlert = window.alert;
        const seen = {stop:0, start:0}, messages = [];
        window.alert = text => messages.push(text);
        window.fetch = (url, options) => {
          const path = new URL(url, location.href).pathname;
          if (path === '/api/start') { seen.start++; return Promise.reject(new TypeError('refused')); }
          if (path !== '/api/stop') return realFetch(url, options);
          return ++seen.stop < 3 ? Promise.reject(new TypeError('refused')) : Promise.resolve(new Response('{"ok":true}'));
        };
        try {
          const stop = await sendCmd('/api/stop'), afterStop = messages.length;
          const start = await sendCmd('/api/start');
          return {seen, stop:stop.ok, start:start.ok, afterStop};
        } finally { window.fetch = realFetch; window.alert = realAlert; }
      });
      assert.deepEqual(refused, {seen:{stop:3, start:1}, stop:true, start:false, afterStop:0});
      // START warns about an analog throttle that still has the full raw range, and only then.
      const calibrationNote = await page.evaluate(async () => {
        const realFetch = window.fetch, notes = [];
        const data = await (await realFetch('/api/data')).json();
        for (const row of [{driver:1,min:0,max:4095}, {driver:1,min:82,max:4054}, {driver:3,min:1000,max:2000}]) {
          const registry_inputs = [{id:'operator_throttle',name:'Hand <b>lever</b>',role:'operator',purpose:'throttle',...row}];
          window.fetch = (url, options) => url === '/api/data' ? Promise.resolve(new Response(JSON.stringify({...data, registry_inputs}))) : realFetch(url, options);
          try { await loadDashboardSnapshot(); } finally { window.fetch = realFetch; }
          renderStartChecks();
          const box = document.getElementById('start-confirm-checks');
          notes.push([/Not calibrated: Hand <b>lever<\/b>\./.test(box.textContent), !!box.querySelector('a[href="/calibration.html"]')]);
        }
        await loadDashboardSnapshot();
        return notes;
      });
      assert.deepEqual(calibrationNote, [[true,true],[false,false],[false,false]]);
      // A request that gets stuck: STOP is sent again on another one, START is not. Late ones are dropped.
      const stuck = await page.evaluate(async () => {
        const realFetch = window.fetch, realAlert = window.alert;
        const seen = {stop:0, start:0, dropped:0, marks:[]}, messages = [];
        const hang = options => new Promise((resolve, reject) => options.signal.addEventListener('abort', () => {
          seen.dropped++; reject(options.signal.reason);
        }, {once:true}));
        window.alert = text => messages.push(text);
        let answer = () => new Response('{"ok":true}');
        window.fetch = (url, options) => {
          const path = new URL(url, location.href).pathname;
          if (path === '/api/start') { seen.start++; return hang(options); }
          if (path !== '/api/stop') return realFetch(url, options);
          seen.marks.push(url.endsWith('?repeat=1'));
          return ++seen.stop % 2 ? hang(options) : Promise.resolve(answer());
        };
        try {
          const began = performance.now(), stop = await sendCmd('/api/stop'), took = performance.now() - began;
          const afterStop = {...seen, marks:undefined}, quiet = messages.length;
          document.querySelector('.ot-nav [aria-label="Stop engine"]').onclick();
          await new Promise(done => setTimeout(done, 900));
          const bar = {...seen, marks:seen.marks}, barQuiet = messages.length;
          const start = await sendCmd('/api/start');
          return {ok:stop.ok, quick:took < 1200, afterStop, quiet, bar, barQuiet, start:start.ok, starts:seen.start};
        } finally { window.fetch = realFetch; window.alert = realAlert; }
      });
      assert.deepEqual(stuck, {ok:true, quick:true, afterStop:{stop:2, start:0, dropped:1, marks:undefined}, quiet:0,
        bar:{stop:4, start:0, dropped:2, marks:[false,true,false,true]}, barQuiet:0, start:false, starts:1});
      const pendingStart = await page.evaluate(async () => {
        const originalFetch = window.fetch;
        const originalAlert = window.alert;
        const telemetry = requestTelemetryNow;
        let release, attempts = 0, message = '';
        requestTelemetryNow = () => Promise.resolve(false);
        window.alert = text => { message = text; };
        window.fetch = (url, options) => {
          if (new URL(url,location.href).pathname !== '/api/start') return originalFetch(url, options);
          attempts++;
          if (!options.signal) throw Error('START request must have a deadline');
          return new Promise(resolve => { release = resolve; });
        };
        try {
          const pending = _doStart();
          applyData({mode:'STANDBY',stop_switch_active:false});
          const button = document.getElementById('btn-start');
          const locked = button.disabled && button.textContent === 'Starting...';
          await _doStart();
          applyData({mode:'STANDBY',stop_switch_active:true});
          release(new Response('{"ok":true}', {status:409}));
          await pending;
          const remainsLocked = button.disabled;
          return {locked, remainsLocked, attempts, message};
        } finally {
          window.fetch = originalFetch;
          window.alert = originalAlert;
          requestTelemetryNow = telemetry;
        }
      });
      assert.deepEqual(pendingStart,{locked:true,remainsLocked:true,attempts:1,message:'HTTP 409'});
      const changedECU = await page.evaluate(async () => {
        const previous = _dashboardSnapshotEcu;
        const alertBefore = window.alert;
        let message = '';
        window.alert = text => { message = text; };
        try {
          displayedStartEcu = previous;
          _dashboardSnapshotEcu = 'abcdef012345';
          await confirmStart();
          return message;
        } finally {
          _dashboardSnapshotEcu = previous;
          window.alert = alertBefore;
        }
      });
      assert.match(changedECU,/connected ECU changed/);
      assert.ok(unconfirmed.attempts >= 4 && unconfirmed.attempts <= 6, 'STOP is repeated until the deadline');
      assert.equal(unconfirmed.reply.ok,false);
      assert.match(unconfirmed.message,/STOP unconfirmed.*physical STOP/);
      assert.deepEqual(errors,[]);
      await page.close();
      console.log(`${bundle}: snapshots recover automatically, START stays locked with stale readings, and STOP paths remain available.`);
    }
  }finally{await browser.close();}
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
