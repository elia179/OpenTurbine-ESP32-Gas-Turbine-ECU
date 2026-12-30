const { isBrowserNotice } = require('./save_controls_helper.cjs');
const assert = require('node:assert/strict');
const { chromium, firefox, webkit } = require('playwright');

const port = 8781;
const base = `http://127.0.0.1:${port}`;
const pages = ['/', '/hardware.html', '/controllers.html', '/safety.html', '/system.html', '/calibration.html', '/sequence.html', '/log.html', '/tools.html', '/config.html'];
const viewports = [
  { name: 'compact-phone', width: 320, height: 568 },
  { name: 'phone', width: 390, height: 844 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1366, height: 768 },
  { name: 'wide-desktop', width: 1920, height: 1080 },
];

async function openPage(page, route) {
  if (!page.url().startsWith(base + '/'))
    return page.goto(base + route, {waitUntil:'domcontentloaded'});
  // Follow the normal same-origin link path so the outgoing page can drain
  // telemetry. WebKit reports abruptly cancelled fetches as access errors.
  const [response] = await Promise.all([
    page.waitForNavigation({waitUntil:'domcontentloaded'}),
    page.evaluate(path => {
      const link = document.createElement('a');
      link.href = path;
      link.setAttribute('data-ot-warning-link', '');
      document.body.append(link);
      link.click();
    }, route),
  ]);
  return response;
}

(async () => {
  globalThis.OT_UI_SIM_PORT = port;
  await import('./ui_mock_server.mjs');
  await new Promise(resolve => setTimeout(resolve, 100));
  const results = [];
  for (const [name, browserType] of Object.entries({ chromium, firefox, webkit })) {
    let browser;
    let launchError;
    for (let attempt = 0; attempt < 3 && !browser; attempt++) {
      try {
        browser = await browserType.launch({ headless: true });
      } catch (error) {
        launchError = error;
        if (!/spawn UNKNOWN|EBUSY|EPERM/i.test(String(error.message)) || attempt === 2) break;
        await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
      }
    }
    if (!browser) {
      if (/Executable doesn't exist|browser.*not found|spawn UNKNOWN|EBUSY|EPERM/i.test(String(launchError?.message))) {
        console.warn(`${name}: browser process unavailable on this host; canonical CI installs and runs it`);
        continue;
      }
      throw launchError;
    }
    try {
      for (const viewport of viewports) {
        const page = await browser.newPage({ viewport });
        const errors = [];
        page.on('pageerror', error => { if (!isBrowserNotice(name, error.message, base)) errors.push(error.message); });
        page.on('console', message => {
          if (message.type() !== 'error') return;
          errors.push(message.text());
        });
        await page.addInitScript(() => {
          localStorage.setItem('ot_beta_notice_ack_v1', '1');
          localStorage.setItem('ot_theme_onboarded_v1', '1');
        });
        for (const route of pages) {
          const response = await openPage(page, route);
          assert.ok(response && response.ok(), `${name}/${viewport.name} failed ${route}`);
          await page.locator('html.ot-theme-ready nav.ot-nav').waitFor({timeout:12000});
          assert.ok(await page.locator('body').isVisible(), `${name}/${viewport.name} blank ${route}`);
          // window.innerWidth includes a non-overlay vertical scrollbar while
          // documentElement.clientWidth does not. Comparing the two document
          // widths therefore reports the Linux scrollbar (normally 15 px) as
          // horizontal overflow on tall pages such as Calibration.
          const metrics = await page.evaluate(() => ({
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
            innerWidth: window.innerWidth,
            offenders: [...document.querySelectorAll('body *')].map(element => {
              const rect = element.getBoundingClientRect();
              return `${element.tagName}${element.id ? `#${element.id}` : ''}.${String(element.className).replace(/\s+/g, '.')}:x=${Math.round(rect.x)},right=${Math.round(rect.right)},width=${Math.round(rect.width)}`;
            }).filter((description, index) => {
              const rect = document.querySelectorAll('body *')[index].getBoundingClientRect();
              return rect.left < -2 || rect.right > window.innerWidth + 2;
            }).slice(0, 12),
          }));
          assert.ok(metrics.overflow <= 2,
            `${name}/${viewport.name} horizontal overflow ${metrics.overflow}px on ${route}; ` +
            `scroll=${metrics.scrollWidth} client=${metrics.clientWidth} inner=${metrics.innerWidth}; ${metrics.offenders.join(', ')}`);
        }
        if(viewport.name==='tablet'){
          const fallback=await browser.newPage({viewport}),fallbackErrors=[];
          fallback.on('pageerror',error=>{if(!isBrowserNotice(name,error.message,base))fallbackErrors.push(error.message);});
          await fallback.route('**/theme.js*',route=>route.fulfill({status:503,body:''}));
          for(const route of ['/controllers.html','/system.html']){
            await openPage(fallback, route);
            await fallback.getByRole('button',{name:'Reload interface'}).waitFor({timeout:10000});
            assert.ok(await fallback.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth<=2),
              `${name}/tablet fallback navigation widens ${route} when theme assets are unavailable`);
            assert.ok(await fallback.evaluate(()=>{const nav=document.querySelector('nav');nav.scrollLeft=nav.scrollWidth;const link=nav.querySelector('.ot-nav-system');return !link||link.getBoundingClientRect().right<=window.innerWidth+2;}),
              `${name}/tablet fallback navigation cannot reach System on ${route}`);
          }
          assert.deepEqual(fallbackErrors,[],`${name}/tablet fallback JavaScript errors`);
          await fallback.close();
        }
        await openPage(page, '/');
        // Cards take their size from the first readings.
        await page.waitForFunction(() => typeof _lastData !== 'undefined' && _lastData?.mode && !_telemetryStale);
        await page.locator('#dashboard-card-edit-btn').click();
        await page.locator('#dashboard-arrange-btn').click();
        assert.ok(await page.locator('#dashboard-custom-section').isVisible(),
          `${name}/${viewport.name} custom dashboard did not open`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 2),
          `${name}/${viewport.name} custom dashboard overflows horizontally`);
        await page.locator('#dashboard-reset-btn').click();
        assert.ok(!(await page.locator('#dashboard-custom-section').isVisible()),
          `${name}/${viewport.name} dashboard reset did not restore groups`);
        assert.deepEqual(errors, [], `${name}/${viewport.name} console errors`);
        await page.close();
        results.push(`${name} ${viewport.name}`);
      }
    } finally {
      await browser.close();
    }
  }
  assert.ok(results.length > 0, 'no browser engine was available');
  console.log(`Cross-browser matrix passed: ${results.join(', ')}`);
  process.exit(0);
})().catch(error => {
  console.error(error);
  process.exit(1);
});
