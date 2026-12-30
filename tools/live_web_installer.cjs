#!/usr/bin/env node
// Runs the browser installer against a real board without the browser's own port list.
// The page and the USB library are the published ones. Only navigator.serial is replaced: it is connected
// to the serial port through tools/serial_bridge.py (needs Python with pyserial).
//
// node tools/live_web_installer.cjs SITE_DIRECTORY PORT ACTION [options]
//   SITE_DIRECTORY  the built site, containing install/index.html
//   ACTION          look | update | fresh=TEXT_OF_THE_BOARD | own=PROFILE_FILE | interrupt=PERCENT (stops an update there, then finishes it)
//   --version X.Y.Z choose this version instead of the newest
//   --shots DIR     save a picture of every screen
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const [site, portName, action] = process.argv.slice(2);
if (!action) { console.error('Usage: live_web_installer.cjs SITE_DIRECTORY PORT ACTION [--shots DIR]'); process.exit(2); }
const [verb, value] = action.split(/=(.*)/s);
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
const version = process.argv.includes('--version') ? process.argv[process.argv.indexOf('--version') + 1] : null;
const prefix = '/OpenTurbine-ESP32-Gas-Turbine-ECU';
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm' };
const began = Date.now();
const say = text => console.log(`${((Date.now() - began) / 1000).toFixed(1).padStart(6)} s  ${text}`);

const server = http.createServer((req, res) => {
  let name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(prefix.length);
  if (name.endsWith('/')) name += 'index.html';
  const file = path.resolve(site, '.' + name);
  if (!file.startsWith(path.resolve(site) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  const bridge = spawn(process.env.PYTHON || 'python', [path.join(__dirname, 'serial_bridge.py'), portName], { stdio: ['pipe', 'pipe', 'inherit'] });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, ...(process.env.OT_BROWSER_EXECUTABLE ? { executablePath: process.env.OT_BROWSER_EXECUTABLE } : {}) });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark', acceptDownloads: true })).newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(String(error)));
  const waiting = [];
  let rest = '';
  bridge.stdout.setEncoding('latin1');
  bridge.stdout.on('data', text => {
    const lines = (rest + text).split('\n');
    rest = lines.pop();
    const data = [];
    for (const line of lines) {
      if (line.startsWith('d')) data.push(line.slice(1));
      else waiting.shift()?.(line.trim());
    }
    if (data.length) page.evaluate(parts => window.serialData(parts), data).catch(() => {});
  });
  await page.exposeFunction('serialDo', command => new Promise(resolve => { waiting.push(resolve); bridge.stdin.write(command + '\n'); }));
  await page.addInitScript(() => {
    let output;
    window.serialData = parts => { for (const part of parts) output?.enqueue(Uint8Array.from(atob(part), value => value.charCodeAt(0))); };
    const act = async command => { const answer = await serialDo(command); if (answer !== 'ok') throw new DOMException(answer, 'NetworkError'); };
    class Port extends EventTarget {
      getInfo() { return {}; }
      async open({ baudRate }) {
        await act(`o${baudRate}`);
        this.readable = new ReadableStream({ start(controller) { output = controller; }, cancel: () => { output = null; } });
        this.writable = new WritableStream({ write: data => { let text = ''; for (const byte of data) text += String.fromCharCode(byte); return act('w' + btoa(text)); } });
      }
      async setSignals({ dataTerminalReady: dtr, requestToSend: rts }) { await act(`s${dtr === undefined ? '-' : +dtr}${rts === undefined ? '-' : +rts}`); }
      async getSignals() { return {}; }
      async close() { output = null; this.readable = this.writable = null; await act('c'); }
    }
    const port = new Port();
    const api = Object.assign(new EventTarget(), { requestPort: async () => port, getPorts: async () => [port] });
    Object.defineProperty(Navigator.prototype, 'serial', { configurable: true, get: () => api });
  });
  let seen = '';
  const picture = async name => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }); } };
  // Waits for a screen and reports every new title on the way.
  const until = async (name, limit = 240) => {
    const end = Date.now() + limit * 1000;
    while (Date.now() < end) {
      const now = await page.evaluate(() => ({ state: document.querySelector('#installer').dataset.state, title: document.querySelector('[data-work-title]').textContent }));
      if (now.state === 'working' && now.title !== seen) { say(seen = now.title); await picture(now.title.replace(/\W+/g, '-')); }
      if (now.state === name) { await picture(name); return; }
      if (now.state === 'error' && name !== 'error') throw new Error(`${await page.locator('[data-error-title]').innerText()}: ${await page.locator('[data-error-text]').innerText()}\n${await page.locator('[data-log]').textContent()}`);
      await page.waitForTimeout(100);
    }
    throw new Error(`No ${name} screen within ${limit} s`);
  };
  const save = async download => {
    const file = path.join(shots || '.', download.suggestedFilename());
    await download.saveAs(file);
    say(`Saved the copy of the setup: ${file} (${fs.statSync(file).size} bytes)`);
  };
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}${prefix}/install/`);
    await page.locator('[data-connect]:enabled').waitFor();
    if (version) { await page.locator('[data-version]').selectOption(version); await page.waitForTimeout(500); }
    await page.locator('[data-connect]').click();
    await until('choose');
    say(`${await page.locator('[data-board-name]').innerText()} | ${await page.locator('[data-board-text]').innerText()}`);
    if (verb === 'look') {
      await page.locator('[data-cancel]').click();
      await until('start');
    } else if (verb === 'update' || verb === 'interrupt') {
      page.once('download', save);
      if (verb === 'interrupt') {
        await page.locator('[data-update]').click();
        await page.waitForFunction(limit => parseInt(document.querySelector('[data-percent]').textContent) >= limit && document.querySelector('[data-work-title]').textContent === 'Installing OpenTurbine', Number(value), { timeout: 240000 });
        say(`Closing the port at ${await page.locator('[data-percent]').innerText()}`);
        bridge.stdin.write('x\n');
        await until('error');
        say(await page.locator('[data-error-text]').innerText());
        await page.locator('[data-retry]').click();
        await page.locator('[data-connect]').click();
        await until('choose');
        assert.match(await page.locator('[data-update-title]').innerText(), /Finish the update/);
      }
      await page.locator('[data-update]').click();
      await until('done');
    } else {
      if (await page.locator('[data-ways]').isVisible()) await page.locator('[name="way"][value="fresh"]').check();
      const wanted = verb === 'own' ? 'My own PCB' : value;
      const names = await page.locator('[data-boards] strong').evaluateAll(all => all.map(item => item.firstChild.textContent.trim()));
      assert.ok(names.includes(wanted), `${wanted} is not one of: ${names.join(', ')}`);
      await page.locator('[data-boards] label').nth(names.indexOf(wanted)).click();
      if (verb === 'own') { await page.locator('[data-own-file]').setInputFiles(value); await page.waitForTimeout(500); say(await page.locator('[data-own-result]').innerText()); }
      page.once('download', save);
      await page.locator('[data-confirm]').check();
      await page.locator('[data-install]:enabled').click({ timeout: 5000 });
      await until('done');
    }
    if (verb !== 'look') say(`${await page.locator('[data-done-title]').innerText()} | ${await page.locator('[data-done-text]').innerText()} | Wi-Fi: ${await page.locator('[data-wifi-name]').innerText()}`);
    assert.deepEqual(problems, []);
    say('PASS');
  } finally {
    await browser.close();
    server.close();
    bridge.stdin.end();
  }
})().catch(error => { console.error(`FAIL ${error.stack || error}`); process.exitCode = 1; });
