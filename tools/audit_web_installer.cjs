#!/usr/bin/env node
// Drives the browser installer on the built site with a simulated USB board.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const built = path.resolve(process.env.OT_BUILT_SITE || '_site');
const shots = process.env.OT_AUDIT_SHOTS;
const prefix = '/OpenTurbine-ESP32-Gas-Turbine-ECU';
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };

// A small package with the same layout as tools/prepare_web_installer.py writes.
const files = {};
function image(file, address, bytes, fill) {
  const data = Buffer.alloc(bytes, fill);
  files[file] = data;
  return { address, file, bytes, sha256: crypto.createHash('sha256').update(data).digest('hex') };
}
const target = (name, chip, offset, profiles = []) => ({ chip, profiles,
  images: [image(`${name}/bootloader.bin`, offset, 512, 1), image(`${name}/firmware.bin`, 0x10000, 4096, 2)] });
const release = { version: '9.8.7', targets: {
  esp32dev: target('esp32dev', 'ESP32', 0x1000),
  esp32s3dev: target('esp32s3dev', 'ESP32-S3', 0, [{ id: 'pcb-id-2', name: 'OpenTurbine PCB V2', revision: '2.0', image: image('esp32s3dev/v2.bin', 0x610000, 64, 3) }]),
  esp32s3n8r2: target('esp32s3n8r2', 'ESP32-S3', 0, [{ id: 'pcb-id-1', name: 'OpenTurbine PCB v1.0', revision: '1.0', image: image('esp32s3n8r2/v1.bin', 0x610000, 64, 4) }]),
} };

// Replaces the USB library. Every call is recorded in window.calls.
const library = `
export class Transport { constructor(port) { this.port = port; } async disconnect() { calls.push('disconnect'); } }
export class ESPLoader {
  constructor(options) { this.terminal = options.terminal; this.chip = { CHIP_NAME: board.chip }; }
  async main() { calls.push('main'); if (board.fail === 'main') throw new Error(board.message || 'Failed to connect with the device'); this.terminal.writeLine('Chip is ' + board.chip); }
  async detectFlashSize() { return board.size; }
  flashSizeBytes(size) { return parseInt(size) * 1048576; }
  async eraseFlash() { calls.push('erase'); if (board.fail === 'erase') throw new Error('Timeout'); }
  async writeFlash(options) {
    calls.push({ write: options.fileArray.map(file => [file.address, file.data.length, file.data[0]]), mode: options.flashMode, size: options.flashSize });
    options.reportProgress(0, 256, 512);
    if (board.hold) await new Promise(resolve => { board.release = resolve; });
    if (board.fail === 'write') throw new Error('MD5 of file does not match data in flash!');
  }
  async after(mode) { calls.push(mode); }
}`;

const server = http.createServer((req, res) => {
  let name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  if (!name.startsWith(prefix + '/')) { res.writeHead(404).end(); return; }
  name = name.slice(prefix.length);
  if (name.endsWith('/')) name += 'index.html';
  const file = path.resolve(built, '.' + name);
  if (!file.startsWith(built + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  assert.ok(fs.readFileSync(path.join(built, 'assets/vendor/esptool-js/esptool-js-0.8.1.js'), 'utf8').includes(' as ESPLoader'), 'the USB library is published');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}${prefix}/install/`;
  const browser = await chromium.launch({ headless: true, ...(process.env.OT_BROWSER_EXECUTABLE ? { executablePath: process.env.OT_BROWSER_EXECUTABLE } : {}) });
  const errors = [];

  async function open(board, { serial = true, corrupt, viewport = { width: 1280, height: 900 } } = {}) {
    const page = await (await browser.newContext({ viewport })).newPage();
    page.on('pageerror', error => errors.push(String(error)));
    await page.addInitScript(({ board, serial }) => {
      window.board = board;
      window.calls = [];
      if (!serial) { delete Navigator.prototype.serial; return; }
      const port = new EventTarget();
      const api = Object.assign(new EventTarget(), { async requestPort(options) {
        calls.push(options.filters ? 'ask' : 'ask-any');
        if (window.board.none) throw new DOMException('No port selected by the user.', 'NotFoundError');
        return port;
      } });
      Object.defineProperty(Navigator.prototype, 'serial', { configurable: true, get: () => api });
    }, { board, serial });
    await page.route('**/esptool-js-*.js', route => route.fulfill({ contentType: 'text/javascript', body: library }));
    await page.route('**/install/package/**', route => {
      const name = new URL(route.request().url()).pathname.split('/install/package/')[1];
      if (name === 'package.json') return route.fulfill({ json: release });
      return route.fulfill({ body: name === corrupt ? Buffer.alloc(files[name].length, 9) : files[name] });
    });
    await page.goto(url);
    return page;
  }
  const screen = (page, name) => page.locator(`[data-screen="${name}"]`).waitFor({ state: 'visible', timeout: 5000 });
  const calls = page => page.evaluate(() => window.calls);
  const shot = async (page, name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `installer-${name}.png`) }); } };
  const find = async page => { await page.locator('[data-connect]:enabled').click(); };
  const erase = async page => { await page.locator('[data-confirm]').check(); await page.locator('[data-install]:enabled').click(); };

  try {
    // A classic board: nothing is erased before the confirmation, and every image goes to its own address.
    let page = await open({ chip: 'ESP32', size: '4MB', hold: true });
    await page.locator('[data-connect]:enabled').waitFor();
    await shot(page, 'start');
    assert.match(await page.locator('[data-version]').innerText(), /9\.8\.7/);
    await find(page); await screen(page, 'choose');
    assert.equal(await page.locator('[data-boards] input').count(), 1, 'one possible board is already chosen');
    assert.ok(await page.locator('[data-install]').isDisabled(), 'erasing needs the confirmation');
    assert.ok(!(await calls(page)).includes('erase'));
    await erase(page);
    await page.waitForFunction(() => board.release);
    assert.match(await page.locator('[data-work-text]').innerText(), /% written/);
    await page.evaluate(() => board.release()); await screen(page, 'done');
    assert.deepEqual((await calls(page)).slice(1), ['main', 'erase', { write: [[0x1000, 512, 1], [0x10000, 4096, 2]], mode: 'keep', size: 'keep' }, 'hard_reset', 'disconnect']);
    await page.close();

    // An S3 board must be chosen, and a PCB brings its own image and profile.
    page = await open({ chip: 'ESP32-S3', size: '16MB' });
    await find(page); await screen(page, 'choose');
    assert.equal(await page.locator('[data-boards] input').count(), 4);
    await page.locator('[data-confirm]').check();
    assert.ok(await page.locator('[data-install]').isDisabled(), 'an S3 board is never chosen for the person');
    await page.getByText('OpenTurbine PCB v1.0').click();
    await shot(page, 'choose');
    await erase(page); await screen(page, 'done');
    assert.deepEqual((await calls(page)).find(call => call.write).write, [[0, 512, 1], [0x10000, 4096, 2], [0x610000, 64, 4]]);
    assert.equal(await page.locator('[data-wifi-name]').innerText(), 'pcb-id-1');
    await shot(page, 'done');
    await page.locator('[data-again]').click(); await screen(page, 'start');
    await page.close();

    // Cancelling restarts the software that is still on the board.
    page = await open({ chip: 'ESP32', size: '4MB' });
    await find(page); await screen(page, 'choose');
    await page.locator('[data-cancel]').click(); await screen(page, 'start');
    assert.deepEqual((await calls(page)).slice(-2), ['hard_reset', 'disconnect']);
    await page.close();

    // Problems before the erase say so. A failed write says what the board needs.
    const cases = [
      [{ chip: 'ESP32-C3', size: '4MB' }, {}, /ESP32-C3 is not supported/, /Nothing was erased/],
      [{ chip: 'ESP32-S3', size: '4MB' }, {}, /too little memory/, /at least 8 MB.*Nothing was erased/],
      [{ chip: 'ESP32', size: undefined }, {}, /could not be read/, /Nothing was erased/],
      [{ chip: 'ESP32', fail: 'main' }, {}, /did not answer/, /BOOT.*Nothing was erased/],
      [{ chip: 'ESP32', fail: 'main', message: 'Failed to open serial port.' }, {}, /could not be opened/, /Another program.*Nothing was erased/],
      [{ chip: 'ESP32', size: '4MB', install: true }, { corrupt: 'esp32dev/firmware.bin' }, /could not be downloaded/, /Nothing was erased/],
      [{ chip: 'ESP32', size: '4MB', install: true, fail: 'erase' }, {}, /did not finish/, /try again with the same board/],
      [{ chip: 'ESP32', size: '4MB', install: true, fail: 'write' }, {}, /did not finish/, /try again with the same board/],
    ];
    for (const [board, options, title, text] of cases) {
      page = await open(board, options);
      await find(page);
      if (board.install) { await screen(page, 'choose'); await erase(page); }
      await screen(page, 'error');
      assert.match(await page.locator('[data-error-title]').innerText(), title);
      assert.match(await page.locator('[data-error-text]').innerText(), text);
      const made = await calls(page);
      assert.equal(made.at(-1), 'disconnect', 'the port is free for another attempt');
      if (/Nothing was erased/.test(String(text))) assert.ok(!made.includes('erase'), `${title} must not erase`);
      await page.locator('[data-retry]').click(); await screen(page, 'start');
      await page.close();
    }

    // Closing the browser's list is not an error, and a browser without serial access says what to use.
    page = await open({ chip: 'ESP32', none: true });
    await find(page); await page.waitForFunction(() => calls.length); await screen(page, 'start');
    await page.close();
    page = await open({}, { serial: false, viewport: { width: 390, height: 844 } });
    await screen(page, 'unsupported');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page fits a phone');
    await shot(page, 'phone');
    assert.deepEqual(errors, []);
    console.log('Browser installer audit passed');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
