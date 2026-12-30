#!/usr/bin/env node
// Checks the parts of the browser installer that work on bytes: keeping a setup and wrapping PCB profiles.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const load = name => import('data:text/javascript;base64,' + fs.readFileSync(path.join(root, 'site/assets/js', name)).toString('base64'));

(async () => {
  const { openImage, moveSetup, readSetup, isDashboardFile } = await load('installer-image.js');
  const module = await WebAssembly.compile(fs.readFileSync(path.join(root, 'site/assets/vendor/littlefs/littlefs-image.wasm')));
  const text = value => new TextEncoder().encode(value);
  const string = value => new TextDecoder().decode(value);
  const same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

  for (const [name, dashboard] of [['/index.html.gz', true], ['/app.js.gz.backup', true], ['/.assets_complete', true], ['/style.css', true],
    ['/ecu_config.json', false], ['/ecu_config.bak', false], ['/factory_config.json', false], ['/logs/session_1.csv', false], ['/logs/a.js', false]]) {
    assert.equal(isDashboardFile(name), dashboard, name);
  }

  // Both partition sizes: Classic ESP32 and ESP32-S3.
  for (const size of [0x90000, 0x1D0000]) {
    const empty = await blank(module, size);
    const old = await openImage(module, empty);
    const setup = text(JSON.stringify({ hardware: { profile_id: 'Test engine' }, settings: { note: 'ä'.repeat(9000) } }));
    old.write('/index.html.gz', text('old page'));
    old.write('/gone.html.gz', text('a page that the new release no longer has'));
    old.write('/.assets_complete', text('old marker'));
    old.write('/ecu_config.json', setup);
    old.setTime('/ecu_config.json', Uint8Array.of(1, 2, 3, 4));
    old.write('/factory_config.json', text('{}'));
    old.makeDir('/logs');
    old.write('/logs/events.json', text('event\n'));
    // More run logs than fit beside the new dashboard: the oldest are left out.
    const count = 6;
    const log = Math.floor(size * 0.1 / 4096) * 4096;
    for (let index = 1; index <= count; index++) old.write(`/logs/session_${index + 7}.csv`, new Uint8Array(log).fill(index));
    const oldBytes = old.bytes();

    const release = await openImage(module, empty);
    const page = new Uint8Array(Math.floor(size * 0.5)).map((_, index) => index * 31);
    release.write('/index.html.gz', page);
    release.write('/.assets_complete', text('new marker'));
    const releaseBytes = release.bytes();

    const { image, kept, left } = await moveSetup(module, oldBytes, releaseBytes);
    assert.equal(image.length, size);
    const result = await openImage(module, image);
    const paths = result.list().map(entry => entry.path).sort();
    assert.ok(!paths.includes('/gone.html.gz'), 'old pages are not kept');
    assert.ok(same(result.read('/index.html.gz'), page));
    assert.equal(string(result.read('/.assets_complete')), 'new marker');
    assert.ok(same(result.read('/ecu_config.json'), setup), 'the setup is identical');
    assert.deepEqual([...result.time('/ecu_config.json')], [1, 2, 3, 4]);
    assert.ok(kept.includes('/logs/events.json') && kept.includes('/factory_config.json'));
    assert.ok(left.length && left.includes('/logs/session_8.csv') && kept.includes('/logs/session_13.csv'), 'the newest run logs are kept');
    assert.equal(kept.filter(name => name.includes('session')).length + left.length, count);
    assert.ok(result.free() >= 52 * 1024, 'the board can still save a changed setup');
    const setupRead = await readSetup(module, oldBytes);
    assert.equal(setupRead.config.hardware.profile_id, 'Test engine');
    assert.equal((await readSetup(module, empty)).raw, null);
    // An update that stopped halfway shows in the dashboard files. The setup and whole run logs can still be moved.
    assert.equal(setupRead.damaged, true, 'a page that is not whole gzip data counts as damage');
    const whole = await openImage(module, empty);
    whole.write('/index.html.gz', new Uint8Array(require('node:zlib').gzipSync('page')));
    whole.write('/ecu_config.json', setup);
    whole.makeDir('/logs');
    whole.write('/logs/session_1.csv', new Uint8Array(30000).fill(9));
    const cut = whole.bytes();
    assert.equal((await readSetup(module, cut)).damaged, false);
    // Only the last block of a file lists where the others are. Without it the run log cannot be read.
    for (let at = 8192; at < cut.length; at += 4096) if (cut[at + 200] === 9 && cut[at + 4095] !== 9) cut.fill(255, at, at + 4096);
    const rescued = await moveSetup(module, cut, releaseBytes);
    assert.deepEqual(rescued.left, ['/logs/session_1.csv']);
    assert.ok(same((await openImage(module, rescued.image)).read('/ecu_config.json'), setup));
    // Neither input is changed.
    assert.ok(same((await openImage(module, oldBytes)).read('/index.html.gz'), text('old page')));

    // A setup that does not fit must stop, never lose something silently.
    const full = await openImage(module, empty);
    for (let index = 0; full.free() > 6 * 4096; index++) full.write(`/page${index}.html.gz`, new Uint8Array(8 * 1024).fill(7));
    await assert.rejects(moveSetup(module, oldBytes, full.bytes()), /littlefs -28/);
  }
  await assert.rejects(openImage(module, new Uint8Array(0x90000).fill(0xff)), /mount/);
  await assert.rejects(openImage(module, new Uint8Array(0x90000)), /mount/);

  // Our own profiles pass, and what tools/pcb_profile.py refuses is refused here too.
  const { checkProfile, wrapProfile, ProfileError } = await load('installer-profile.js');
  const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
  const pins = { 'esp32': read('pcb_profiles/targets/esp32.json'), 'esp32-s3': read('pcb_profiles/targets/esp32-s3.json') };
  const variants = JSON.parse(execFileSync('python3', [path.join(__dirname, 'pcb_profile_variants.py')], { cwd: root, maxBuffer: 1 << 29 }));
  let good = 0;
  for (const { profile, valid } of variants) {
    let accepted = true;
    try { checkProfile(profile, pins[profile.target?.chip] ?? pins['esp32-s3']); } catch (error) {
      if (!(error instanceof ProfileError)) throw error;
      accepted = false;
    }
    if (accepted) good += 1;
    assert.ok(valid || !accepted, `accepted a profile that tools/pcb_profile.py refuses: ${JSON.stringify(profile).slice(0, 2000)}`);
  }
  assert.ok(good > variants.length / 4 && good < variants.length, `${good} of ${variants.length} variants are valid`);
  for (const folder of ['official', 'examples', 'archive']) for (const name of fs.readdirSync(path.join(root, 'pcb_profiles', folder)).filter(file => file.endsWith('.otpcb.json'))) {
    const file = `pcb_profiles/${folder}/${name}`;
    const wrapped = wrapProfile(fs.readFileSync(path.join(root, file), 'utf8'), pins[read(file).target.chip], 65536);
    const expected = execFileSync('python3', ['-c', 'import json,sys;sys.path.insert(0,"tools");import pcb_profile as p;sys.stdout.buffer.write(p.build_container(json.load(open(sys.argv[1],encoding="utf-8"))))', file], { cwd: root });
    assert.ok(same(wrapped.data, expected), `${name} is wrapped like tools/pcb_profile.py does it`);
  }
  console.log('Installer image tests passed');
})().catch(error => { console.error(error); process.exit(1); });

async function blank(module, size) {
  const { exports } = await WebAssembly.instantiate(module);
  if (exports.format(size / 4096) !== 0) throw new Error('format');
  return new Uint8Array(exports.memory.buffer).slice(exports.disk(), exports.disk() + size);
}
