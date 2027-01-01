#!/usr/bin/env node
// Drives the browser installer on the built site with a simulated USB board that has real flash contents.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const { chromium } = require('playwright');

const built = path.resolve(process.env.OT_BUILT_SITE || '_site');
const shots = process.env.OT_AUDIT_SHOTS;
const prefix = '/OpenTurbine-ESP32-Gas-Turbine-ECU';
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm' };

// A small package with the same layout as tools/prepare_web_installer.py writes.
const packageFiles = {};
let release;
const root = path.resolve(__dirname, '..');
const loadModule = name => import('data:text/javascript;base64,' + fs.readFileSync(path.join(root, 'site/assets/js', name)).toString('base64'));
const bytes = text => new TextEncoder().encode(text);
const same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
const LAYOUT = {
  'ESP32': { flash: 4, app: 0x10000, slot: 0x1A0000, profile: 0x350000, files: 0x360000, filesSize: 0x90000 },
  'ESP32-S3': { flash: 16, app: 0x10000, slot: 0x300000, profile: 0x610000, files: 0x620000, filesSize: 0x1D0000 },
};
let images; // openImage from the page's own module
let littlefs;

async function fileSystem(size, files) {
  const { exports } = await WebAssembly.instantiate(littlefs);
  assert.equal(exports.format(size / 4096), 0);
  const image = await images.openImage(littlefs, new Uint8Array(exports.memory.buffer).slice(exports.disk(), exports.disk() + size));
  for (const [name, data] of Object.entries(files)) {
    if (name.startsWith('/logs/') && !image.list().some(entry => entry.path === '/logs')) image.makeDir('/logs');
    image.write(name, typeof data === 'string' ? bytes(data) : data);
  }
  return image.bytes();
}
// A firmware image as the installer sees it: the version and the target are texts in its first part.
function firmware(target, version, size = 300000) {
  const data = Buffer.alloc(size);
  for (let index = 0; index < size; index++) data[index] = (index * 7919 + version.charCodeAt(0)) >>> 3;
  data.write(`\0limp_throttle_cap\0fw_version\0${version}\0uptime_s\0`, 70000, 'latin1');
  data.write(`\0${target}\0`, 74000, 'latin1');
  return data;
}
function bootChoice(...sequence) {
  const data = Buffer.alloc(8192, 0xff);
  sequence.forEach((number, index) => {
    if (!number) return;
    data.writeUInt32LE(number, index * 4096);
    let crc = 0;
    for (const byte of data.subarray(index * 4096, index * 4096 + 4)) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    data.writeUInt32LE(~crc >>> 0, index * 4096 + 28);
  });
  return data;
}
async function makePackage() {
  const add = (file, address, data) => {
    packageFiles[file] = Buffer.from(data);
    return { address, file, bytes: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') };
  };
  const pins = chip => JSON.parse(fs.readFileSync(path.join(root, `pcb_profiles/targets/${chip}.json`), 'utf8'));
  release = { version: '9.8.7', pins: { 'esp32': pins('esp32'), 'esp32-s3': pins('esp32-s3') }, targets: {} };
  for (const [name, chip, profiles] of [['esp32dev', 'ESP32', []], ['esp32s3dev', 'ESP32-S3', [['pcb-id-2', 'OpenTurbine PCB V2', '2.0', 3]]], ['esp32s3n8r2', 'ESP32-S3', [['pcb-id-1', 'OpenTurbine PCB v1.0', '1.0', 4]]]]) {
    const at = LAYOUT[chip];
    release.targets[name] = { chip, profile_partition: { address: at.profile, size: 65536 },
      images: [add(`${name}/bootloader.bin`, chip === 'ESP32' ? 0x1000 : 0, Buffer.alloc(512, 1)),
        add(`${name}/partitions.bin`, 0x8000, Buffer.alloc(3072, chip.length)),
        add(`${name}/boot_app0.bin`, 0xe000, bootChoice(1)),
        add(`${name}/firmware.bin`, at.app, firmware(name, '9.8.7')),
        add(`${name}/littlefs.bin`, at.files, await fileSystem(at.filesSize, { '/index.html.gz': 'new page', '/.assets_complete': 'new' }))],
      profiles: profiles.map(([id, title, revision, fill]) => ({ id, name: title, revision, image: add(`${name}/${id}.bin`, at.profile, Buffer.alloc(64, fill)) })) };
  }
}
const SETUP = JSON.stringify({ hardware: { profile_id: 'Bench turbine', wifi_password: 'secret-word' }, settings: { profile_id: 'Bench turbine', idle: 42 } });
// A board that has been updated over Wi-Fi once, so that its second firmware slot is active.
async function usedBoard(chip, target, version, { profile, files } = {}) {
  const at = LAYOUT[chip];
  const flash = Buffer.alloc(at.flash * 1048576, 0xff);
  packageFiles[`${target}/partitions.bin`].copy(flash, 0x8000);
  flash.write('counters', 0x9000);
  bootChoice(1, 2).copy(flash, 0xe000);
  firmware(target, '1.0.0').copy(flash, at.app);
  firmware(target, version).copy(flash, at.app + at.slot);
  if (profile) {
    const data = bytes(JSON.stringify({ board: profile }));
    flash.write('OTPB', at.profile);
    flash.writeUInt32LE(data.length, at.profile + 12);
    Buffer.from(data).copy(flash, at.profile + 32);
  }
  Buffer.from(files ?? await fileSystem(at.filesSize, { '/index.html.gz': zlib.gzipSync('old page'), '/old.html.gz': zlib.gzipSync('gone'), '/ecu_config.json': SETUP, '/logs/session_3.csv': 'run' })).copy(flash, at.files);
  return flash;
}

// Replaces the USB library with a board that has real flash contents. Every call is recorded in window.calls.
const library = `
const base64 = text => Uint8Array.from(atob(text), value => value.charCodeAt(0));
export class Transport { constructor(port) { this.port = port; } async disconnect() { calls.push('disconnect'); } }
export class ESPLoader {
  constructor(options) {
    this.terminal = options.terminal;
    this.chip = { CHIP_NAME: board.chip, async readMac() { return board.mac || 'aa:bb'; }, async getChipFeatures() { return ['Wi-Fi', board.psram || 'No PSRAM']; } };
  }
  async main() { calls.push('main'); if (board.fail === 'main') throw new Error(board.message || 'Failed to connect with the device'); this.terminal.writeLine('Chip is ' + board.chip); }
  async detectFlashSize() { return board.size; }
  flashSizeBytes(size) { return parseInt(size) * 1048576; }
  async readFlash(address, size, report) {
    if (this.reading) throw new Error('two reads at once');
    this.reading = true;
    const data = base64(await deviceRead(address, size));
    this.reading = false;
    report?.(data, size, size);
    return data;
  }
  async eraseFlash() { calls.push('erase'); if (board.fail === 'erase') throw new Error('Timeout'); await deviceErase(); }
  async writeFlash(options) {
    calls.push({ mode: options.flashMode, size: options.flashSize });
    for (let index = 0; index < options.fileArray.length; index++) {
      const { address, data } = options.fileArray[index];
      options.reportProgress(index, data.length / 2, data.length);
      percents.push(parseInt(document.querySelector('[data-percent]').textContent));
      if (board.hold === index) await new Promise(resolve => { board.release = resolve; });
      if (board.fail === 'write' && index === (board.failAt || 0)) throw new Error('MD5 of file does not match data in flash!');
      let text = '';
      for (const byte of data) text += String.fromCharCode(byte);
      await deviceWrite(address, btoa(text));
    }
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
  littlefs = await WebAssembly.compile(fs.readFileSync(path.join(built, 'assets/vendor/littlefs/littlefs-image.wasm')));
  images = await loadModule('installer-image.js');
  await makePackage();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}${prefix}/install/`;
  const browser = await chromium.launch({ headless: true, ...(process.env.OT_BROWSER_EXECUTABLE ? { executablePath: process.env.OT_BROWSER_EXECUTABLE } : {}) });
  const errors = [];
  const fetched = []; // The version of every downloaded image.

  // flash: the contents of the simulated board. It outlives a reconnect, like a real one.
  async function open(board, { serial = true, corrupt, flash = Buffer.alloc((parseInt(board.size) || 4) * 1048576, 0xff), viewport = { width: 1280, height: 900 }, colorScheme = 'dark', platform = 'Linux' } = {}) {
    const page = await (await browser.newContext({ viewport, colorScheme, acceptDownloads: true })).newPage();
    page.on('pageerror', error => errors.push(String(error)));
    await page.exposeFunction('deviceRead', (address, size) => flash.subarray(address, address + size).toString('base64'));
    await page.exposeFunction('deviceErase', () => { flash.fill(0xff); });
    await page.exposeFunction('deviceWrite', (address, data) => { Buffer.from(data, 'base64').copy(flash, address); });
    await page.addInitScript(({ board, serial, platform }) => {
      Object.defineProperty(Navigator.prototype, 'userAgentData', { configurable: true, get: () => ({ platform }) });
      Object.defineProperty(Navigator.prototype, 'platform', { configurable: true, get: () => platform });
      window.board = board;
      window.calls = [];
      window.percents = [];
      if (!serial) { delete Navigator.prototype.serial; return; }
      const port = new EventTarget();
      const api = Object.assign(new EventTarget(), { async requestPort(options) {
        calls.push(options.filters ? 'ask' : 'ask-any');
        if (window.board.none) throw new DOMException('No port selected by the user.', 'NotFoundError');
        return port;
      } });
      Object.defineProperty(Navigator.prototype, 'serial', { configurable: true, get: () => api });
    }, { board, serial, platform });
    await page.route('**/esptool-js-*.js', route => route.fulfill({ contentType: 'text/javascript', body: library }));
    await page.route('**/install/package/**', route => {
      const name = new URL(route.request().url()).pathname.split('/install/package/')[1];
      if (name === 'versions.json') return route.fulfill({ json: ['9.8.7', '9.7.0'] });
      const [version, ...rest] = name.split('/');
      const file = rest.join('/');
      if (file === 'package.json') return route.fulfill({ json: { ...release, version } });
      fetched.push(version);
      return route.fulfill({ body: file === corrupt ? Buffer.alloc(packageFiles[file].length, 9) : packageFiles[file] });
    });
    await page.goto(url);
    return page;
  }
  const screen = (page, name) => page.locator(`[data-screen="${name}"]`).waitFor({ state: 'visible', timeout: 15000 });
  const calls = page => page.evaluate(() => window.calls);
  const shot = async (page, name) => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} fits the window`);
    if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `installer-${name}.png`), fullPage: true }); }
  };
  const find = async page => { await page.locator('[data-connect]:enabled').click(); };
  const fresh = async page => { if (await page.locator('[data-ways]').isVisible()) await page.locator('[name="way"][value="fresh"]').check(); };
  const erase = async page => { await fresh(page); await page.locator('[data-confirm]').check(); await page.locator('[data-install]:enabled').click(); };
  const holds = (flash, entry) => same(flash.subarray(entry.address, entry.address + entry.bytes), packageFiles[entry.file]);
  const phone = { width: 390, height: 844 };

  try {
    // An empty Classic board: nothing is erased before the confirmation, and every image arrives at its own address.
    let flash = Buffer.alloc(4 * 1048576, 0x55);
    let page = await open({ chip: 'ESP32', size: '4MB', hold: 2 }, { flash });
    await page.locator('[data-connect]:enabled').waitFor();
    assert.ok(await page.locator('[data-connect]').evaluate(button => button.getBoundingClientRect().bottom < innerHeight), 'the first button is on the first screen');
    await shot(page, 'start');
    assert.deepEqual(await page.locator('[data-version] option').allInnerTexts(), ['9.8.7 (newest)', '9.7.0']);
    assert.equal(await page.locator('[data-version]').inputValue(), '9.8.7', 'the newest version is the default');
    await find(page); await screen(page, 'choose');
    assert.ok(await page.locator('[data-ways]').isHidden(), 'an empty board has nothing to keep');
    assert.equal(await page.locator('[data-boards] input').count(), 2, 'the board itself and an own PCB');
    assert.ok(await page.locator('[data-boards] input').first().isChecked(), 'the only known board is chosen');
    assert.ok(await page.locator('[data-install]').isDisabled(), 'erasing needs the confirmation');
    assert.ok(!(await calls(page)).includes('erase'));
    assert.match(await page.locator('[data-board-text]').innerText(), /not installed/);
    await shot(page, 'choose-classic');
    await erase(page);
    await page.waitForFunction(() => board.release);
    assert.match(await page.locator('[data-percent]').innerText(), /^\d+%$/);
    await shot(page, 'working');
    await page.evaluate(() => board.release()); await screen(page, 'done');
    for (const entry of release.targets.esp32dev.images) assert.ok(holds(flash, entry), entry.file);
    assert.equal(flash[0x9000], 0xff, 'a fresh installation erases the counters');
    assert.deepEqual((await calls(page)).slice(1), ['main', 'erase', { mode: 'keep', size: 'keep' }, 'hard_reset', 'disconnect']);
    const percents = await page.evaluate(() => window.percents);
    assert.deepEqual(percents, [...percents].sort((a, b) => a - b), 'the progress never goes back');
    assert.equal(await page.locator('[data-wifi-name]').innerText(), 'OpenTurbine');
    await page.close();

    // An S3 board must be chosen, and a PCB brings its own image and profile.
    flash = Buffer.alloc(16 * 1048576, 0xff);
    page = await open({ chip: 'ESP32-S3', size: '16MB' }, { flash });
    await find(page); await screen(page, 'choose');
    assert.equal(await page.locator('[data-boards] input').count(), 5);
    await page.locator('[data-confirm]').check();
    assert.ok(await page.locator('[data-install]').isDisabled(), 'an S3 board is never chosen for the person');
    await page.getByText('OpenTurbine PCB v1.0').click();
    await shot(page, 'choose-s3');
    await erase(page); await screen(page, 'done');
    for (const entry of [...release.targets.esp32s3n8r2.images, release.targets.esp32s3n8r2.profiles[0].image]) assert.ok(holds(flash, entry), entry.file);
    assert.equal(await page.locator('[data-wifi-name]').innerText(), 'pcb-id-1');
    await shot(page, 'done');
    await page.locator('[data-again]').click(); await screen(page, 'start');
    await page.close();

    // A person's own PCB profile is checked before it can be installed.
    const profile = fs.readFileSync(path.join(root, 'pcb_profiles/examples/esp32s3-example.otpcb.json'), 'utf8');
    flash = Buffer.alloc(16 * 1048576, 0xff);
    page = await open({ chip: 'ESP32-S3', size: '16MB' }, { flash, colorScheme: 'light' });
    await find(page); await screen(page, 'choose');
    await page.getByText('My own PCB').click();
    await page.locator('[data-confirm]').check();
    const give = text => page.locator('[data-own-file]').setInputFiles({ name: 'my.otpcb.json', mimeType: 'application/json', buffer: Buffer.from(text) });
    assert.ok(await page.locator('[data-install]').isDisabled(), 'an own PCB needs its file');
    for (const [text, message] of [['{', /not valid JSON/], ['{}', /not an OpenTurbine PCB profile/], [profile.replace('"esp32-s3"', '"esp32"'), /Classic ESP32/]]) {
      await give(text);
      await page.locator('[data-own-result].is-bad').waitFor();
      await page.waitForFunction(source => new RegExp(source).test(document.querySelector('[data-own-result]').textContent), message.source);
      assert.ok(await page.locator('[data-install]').isDisabled());
    }
    await give(profile);
    await page.locator('[data-own-result]:is(.is-good,.is-warning)').waitFor();
    await shot(page, 'own-pcb');
    await page.locator('[data-install]:enabled').click(); await screen(page, 'done');
    const board = JSON.parse(profile).board;
    const wrapped = execFileSync('python3', ['-c', 'import sys,json; sys.path.insert(0,"tools"); import pcb_profile as p; sys.stdout.buffer.write(p.canonical_payload(json.load(open(sys.argv[1],encoding="utf-8"))))', path.join(root, 'pcb_profiles/examples/esp32s3-example.otpcb.json')], { cwd: root });
    const at = LAYOUT['ESP32-S3'].profile;
    assert.equal(flash.toString('latin1', at, at + 4), 'OTPB');
    assert.deepEqual(JSON.parse(flash.toString('utf8', at + 32, at + 32 + flash.readUInt32LE(at + 12))), JSON.parse(wrapped.toString('utf8')));
    assert.equal(await page.locator('[data-wifi-name]').innerText(), board.id.slice(0, 32));
    await page.close();

    // A board with a setup: the update keeps it, saves a copy first, and does not touch the profile and the counters.
    for (const [chip, target, size, options] of [['ESP32', 'esp32dev', '4MB', {}], ['ESP32-S3', 'esp32s3n8r2', '16MB', { profile: { id: 'pcb-id-1', name: 'OpenTurbine PCB v1.0' } }]]) {
      const at = LAYOUT[chip];
      flash = await usedBoard(chip, target, '2.8.0', options);
      const before = Buffer.from(flash);
      page = await open({ chip, size }, { flash, ...(chip === 'ESP32' ? { viewport: phone } : {}) });
      await find(page); await screen(page, 'choose');
      assert.match(await page.locator('[data-board-text]').innerText(), /OpenTurbine 2\.8\.0.*Bench turbine/, 'the active firmware slot is read');
      assert.ok(await page.locator('[name="way"][value="update"]').isChecked(), 'keeping the setup is the default');
      assert.ok(await page.locator('[data-confirm]').isHidden());
      await shot(page, `update-${target}`);
      if (options.profile) {
        await fresh(page);
        assert.match(await page.locator('[data-boards] label:has(:checked)').innerText(), /PCB v1\.0/, 'the PCB is recognised');
        await page.locator('[name="way"][value="update"]').check();
      }
      const saving = page.waitForEvent('download');
      await page.locator('[data-update]').click();
      const copy = await saving;
      assert.match(copy.suggestedFilename(), /^OpenTurbine_Bench_turbine_.*\.json$/);
      assert.equal(fs.readFileSync(await copy.path(), 'utf8'), SETUP);
      await screen(page, 'done');
      assert.ok(!(await calls(page)).includes('erase'), 'an update never erases the board');
      assert.ok(same(flash.subarray(0, 0xe000), before.subarray(0, 0xe000)), 'start-up code and counters are unchanged');
      assert.ok(same(flash.subarray(at.profile, at.files), before.subarray(at.profile, at.files)), 'the PCB profile is unchanged');
      const written = release.targets[target].images;
      assert.ok(holds(flash, written.find(({ file }) => file.endsWith('firmware.bin'))) && holds(flash, written.find(({ file }) => file.endsWith('boot_app0.bin'))));
      const result = await images.openImage(littlefs, new Uint8Array(flash.subarray(at.files, at.files + at.filesSize)));
      assert.equal(Buffer.from(result.read('/ecu_config.json')).toString(), SETUP);
      assert.equal(Buffer.from(result.read('/logs/session_3.csv')).toString(), 'run');
      assert.equal(Buffer.from(result.read('/index.html.gz')).toString(), 'new page');
      assert.ok(!result.list().some(entry => entry.path === '/old.html.gz'));
      assert.match(await page.locator('[data-done-title]').innerText(), /updated/);
      assert.equal(await page.locator('[data-wifi-name]').innerText(), 'Bench turbine');
      await shot(page, `updated-${target}`);
      await page.close();
    }

    // An update that stops halfway keeps the setup in the page and finishes on the next try, wherever it stopped.
    for (const failAt of [0, 6, 9]) {
      const at = LAYOUT.ESP32;
      flash = await usedBoard('ESP32', 'esp32dev', '2.8.0');
      page = await open({ chip: 'ESP32', size: '4MB', fail: 'write', failAt }, { flash });
      await find(page); await screen(page, 'choose');
      await page.locator('[data-update]').click(); await screen(page, 'error');
      assert.match(await page.locator('[data-error-text]').innerText(), /setup is safe.*Downloads/);
      flash.fill(0, at.files, at.files + 8192); // The saved files on the board are now unreadable.
      await page.evaluate(() => { board.fail = ''; });
      await page.locator('[data-retry]').click(); await find(page); await screen(page, 'choose');
      assert.match(await page.locator('[data-update-title]').innerText(), /Finish the update/);
      await page.locator('[data-update]').click(); await screen(page, 'done');
      const result = await images.openImage(littlefs, new Uint8Array(flash.subarray(at.files, at.files + at.filesSize)));
      assert.equal(Buffer.from(result.read('/ecu_config.json')).toString(), SETUP);
      await page.close();
    }

    // A board whose last update stopped halfway is recognised, and repaired only when its setup is whole.
    for (const [setup, whole] of [[SETUP, true], [SETUP.slice(0, 20), false]]) {
      const files = await fileSystem(LAYOUT.ESP32.filesSize, { '/index.html.gz': zlib.gzipSync('half a page').subarray(0, 20), '/ecu_config.json': setup });
      page = await open({ chip: 'ESP32', size: '4MB' }, { flash: await usedBoard('ESP32', 'esp32dev', '9.8.7', { files }) });
      await find(page); await screen(page, 'choose');
      assert.match(await page.locator('[data-board-text]').innerText(), whole ? /did not finish, so the board may not work/ : /setup on the board is damaged/);
      assert.equal(await page.locator('[data-update]').isVisible(), whole);
      if (whole) {
        assert.match(await page.locator('[data-update-title]').innerText(), /Repair 9\.8\.7/);
        await shot(page, 'repair');
        await page.locator('[data-update]').click(); await screen(page, 'done');
        assert.equal(await page.locator('[data-done-title]').innerText(), 'OpenTurbine is repaired');
      }
      await page.close();
    }

    // What cannot be kept is never offered as an update.
    for (const [version, files, message] of [['99.0.0', undefined, /can only be installed fresh/], ['2.8.0', new Uint8Array(0x90000), /could not be read/]]) {
      page = await open({ chip: 'ESP32', size: '4MB' }, { flash: await usedBoard('ESP32', 'esp32dev', version, { files }) });
      await find(page); await screen(page, 'choose');
      assert.match(await page.locator('[data-board-text]').innerText(), message);
      assert.ok(await page.locator('[data-update]').isHidden());
      await page.close();
    }
    const other = Buffer.alloc(4 * 1048576, 0xff);
    other.write('\xaaP', 0x8000, 'latin1');
    page = await open({ chip: 'ESP32', size: '4MB' }, { flash: other });
    await find(page); await screen(page, 'choose');
    assert.match(await page.locator('[data-board-text]').innerText(), /cannot keep what is on it/);
    await page.close();
    page = await open({ chip: 'ESP32', size: '4MB' }, { flash: await usedBoard('ESP32', 'esp32dev', '9.8.7') });
    await find(page); await screen(page, 'choose');
    assert.match(await page.locator('[data-update-title]').innerText(), /Reinstall 9\.8\.7/);
    // Cancelling restarts the software that is still on the board.
    await page.locator('[data-cancel]').click(); await screen(page, 'start');
    assert.deepEqual((await calls(page)).slice(-2), ['hard_reset', 'disconnect']);
    await page.close();

    // An older version can be chosen. It never takes over the setup of a newer one, but a copy is saved before the erase.
    flash = await usedBoard('ESP32', 'esp32dev', '9.8.7');
    page = await open({ chip: 'ESP32', size: '4MB' }, { flash });
    await find(page); await screen(page, 'choose');
    await page.locator('[data-version]').selectOption('9.7.0');
    await page.getByText(/9\.7\.0 is an older version/).waitFor();
    assert.match(await page.locator('[data-board-text]').innerText(), /can only be installed fresh/);
    assert.ok(await page.locator('[data-update]').isHidden());
    assert.ok(await page.locator('[data-fresh-copy]').isVisible(), 'the saved copy is announced before the erase');
    await shot(page, 'older');
    fetched.length = 0;
    const saved = page.waitForEvent('download');
    await erase(page);
    assert.equal(fs.readFileSync(await (await saved).path(), 'utf8'), SETUP);
    await screen(page, 'done');
    assert.match(await page.locator('[data-done-text]').innerText(), /Version 9\.7\.0/);
    assert.ok(fetched.length === 5 && fetched.every(version => version === '9.7.0'), 'every file belongs to the chosen version');
    await page.close();
    // A board with an even older version can be updated to it.
    page = await open({ chip: 'ESP32', size: '4MB', fail: 'write', failAt: 6 }, { flash: await usedBoard('ESP32', 'esp32dev', '2.8.0'), viewport: phone });
    await page.locator('[data-connect]:enabled').waitFor();
    await page.locator('[data-version]').selectOption('9.7.0');
    await page.getByText(/9\.7\.0 is an older version/).waitFor();
    await find(page); await screen(page, 'choose');
    assert.match(await page.locator('[data-update-title]').innerText(), /Update to 9\.7\.0/);
    await page.locator('[data-update]').click(); await screen(page, 'error');
    // An interrupted update is only finished with the same version.
    await page.evaluate(() => { board.fail = ''; });
    await page.locator('[data-retry]').click();
    await page.locator('[data-version]').selectOption('9.8.7');
    await page.locator('[data-older]').waitFor({ state: 'hidden' });
    await find(page); await screen(page, 'choose');
    assert.match(await page.locator('[data-board-text]').innerText(), /Choose version 9\.7\.0/);
    await page.locator('[data-version]').selectOption('9.7.0');
    await page.getByText('Finish the update').waitFor();
    await shot(page, 'finish-phone');
    await page.locator('[data-update]').click(); await screen(page, 'done');
    await page.close();

    // Problems before a change say so. A failed write says what the board needs.
    const cases = [
      [{ chip: 'ESP32-C3', size: '4MB' }, {}, /ESP32-C3 is not supported/, /Nothing was changed/],
      [{ chip: 'ESP32-S3', size: '4MB' }, {}, /too little memory/, /at least 8 MB.*Nothing was changed/],
      [{ chip: 'ESP32', size: undefined }, {}, /could not be read/, /Nothing was changed/],
      [{ chip: 'ESP32', fail: 'main' }, {}, /did not answer/, /BOOT.*Nothing was changed/],
      [{ chip: 'ESP32', fail: 'main', message: 'Failed to open serial port.' }, {}, /could not be opened/, /Another program.*Nothing was changed/],
      [{ chip: 'ESP32', size: '4MB', install: true }, { corrupt: 'esp32dev/firmware.bin' }, /could not be downloaded/, /Nothing was changed/],
      [{ chip: 'ESP32', size: '4MB', install: true, fail: 'erase' }, {}, /did not finish/, /not damaged.*Try again/],
      [{ chip: 'ESP32', size: '4MB', install: true, fail: 'write' }, {}, /did not finish/, /not damaged.*Try again/],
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
      if (/Nothing was changed/.test(String(text))) assert.ok(!made.includes('erase'), `${title} must not erase`);
      if (board.fail === 'write') await shot(page, 'error');
      await page.locator('[data-retry]').click(); await screen(page, 'start');
      await page.close();
    }

    // Closing the browser's list is not an error, and a browser without serial access says what to use.
    page = await open({ chip: 'ESP32', none: true }, { viewport: phone });
    await page.locator('[data-connect]:enabled').waitFor();
    assert.ok(await page.locator('[data-connect-any]').isHidden(), 'help for a missing board stays closed until it is needed');
    await shot(page, 'start-phone');
    await find(page); await page.locator('[data-connect-any]').waitFor(); await screen(page, 'start');
    const drivers = target => target.locator('.installer-drivers a:visible').evaluateAll(links => links.map(link => [link.textContent, new URL(link.href).hostname, link.target]));
    await shot(page, 'missing-phone');
    await page.locator('[data-connect-any]').click();
    await page.waitForFunction(() => calls.includes('ask-any'));
    await page.close();
    page = await open({ chip: 'ESP32', none: true });
    await find(page); await page.locator('[data-connect-any]').waitFor();
    assert.equal((await drivers(page)).length, 0, 'Linux has the drivers already');
    await page.close();
    for (const [platform, names] of [['Windows', ['CP210x driver', 'CH340 driver', 'CH343 driver', 'FTDI driver']],
      ['macOS', ['CP210x driver', 'CH34x driver for Mac', 'FTDI driver']], ['', null]]) {
      page = await open({ chip: 'ESP32', none: true }, { platform });
      await find(page); await page.locator('[data-connect-any]').waitFor();
      const shown = await drivers(page);
      if (names) assert.deepEqual(shown.map(([name]) => name), names);
      else assert.equal(shown.length, 5, 'an unknown system gets every driver');
      for (const [name, host, target] of shown) assert.ok(/^(www\.silabs\.com|www\.wch-ic\.com|ftdichip\.com)$/.test(host) && target === '_blank', `${name} opens its maker's own page`);
      if (names) await shot(page, `missing-${platform}`);
      await page.close();
    }
    page = await open({}, { serial: false, viewport: phone, colorScheme: 'light' });
    await screen(page, 'unsupported');
    await shot(page, 'unsupported-phone');
    assert.deepEqual(errors, []);
    console.log('Browser installer audit passed');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(String(error.stack || error).replace(/base64,\S+/g, 'base64')); process.exit(1); });
