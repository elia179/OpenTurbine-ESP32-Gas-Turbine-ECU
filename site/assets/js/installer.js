// Installs or updates OpenTurbine over USB from the browser.
// "Start fresh" matches a clean install in the Windows Setup Tool. "Update" writes the firmware and the dashboard
// like an update over Wi-Fi: the PCB profile and the board's counters are not touched, and the setup is moved over.
import { moveSetup, readSetup } from './installer-image.js';
import { ProfileError, wrapProfile } from './installer-profile.js';

const root = document.querySelector('#installer');
const $ = name => root.querySelector(`[data-${name}]`);
const MB = 1024 * 1024;
const FLASH_NEEDED = { 'ESP32': 4 * MB, 'ESP32-S3': 8 * MB };
const BOARDS = {
  'ESP32': [{ target: 'esp32dev', name: 'Classic ESP32 board', text: 'You choose the pins and devices afterwards, on the Hardware page.' }],
  'ESP32-S3': [
    { target: 'esp32s3dev', name: 'ESP32-S3 board', tag: 'Most boards', text: 'You choose the pins and devices afterwards, on the Hardware page.' },
    { target: 'esp32s3n8r2', name: 'ESP32-S3 N8R2 board', text: 'Only for a module marked N8R2.' }],
};
const TARGET_NAMES = { esp32dev: 'Classic ESP32 board', esp32s3dev: 'ESP32-S3 board', esp32s3n8r2: 'ESP32-S3 N8R2 board' };
// USB chips on common ESP32 boards: Espressif, Silicon Labs, WCH, FTDI and Prolific.
const USB_VENDORS = [0x303a, 0x10c4, 0x1a86, 0x0403, 0x067b];
const PARTITIONS = 0x8000;
const BOOT_CHOICE = 0xe000;
const APP_START = 128 * 1024; // The version and the target are in the first part of every firmware image.
const CHUNK = 64 * 1024;
const SCREEN_STEPS = { start: 1, choose: 2, working: 3, done: 4 };

let library;
let littlefs;
let release; // The chosen version.
let versions = []; // Newest first.
let board = null; // The connected board: { port, loader, transport, chip, flash, mac, installed }.
let busy = false;
let changing = false; // The board has been erased or partly written.
let unfinished = null; // An update that stopped halfway: { mac, files, ... }. It holds the only complete copy of the setup.

class InstallError extends Error {
  constructor(title, text) { super(title); this.title = title; this.text = text; }
}

const log = line => { $('log').textContent += line + '\n'; $('log-box').hidden = false; };
const terminal = { clean() {}, writeLine: log, write: text => { if (text.trim()) log(text.trimEnd()); } };
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function show(name) {
  for (const screen of root.querySelectorAll('[data-screen]')) screen.hidden = screen.dataset.screen !== name;
  root.dataset.state = name;
  $('version').disabled = name !== 'start' && name !== 'choose';
  if (SCREEN_STEPS[name]) step(SCREEN_STEPS[name]);
  const heading = root.querySelector(`[data-screen="${name}"] h2[tabindex]`);
  if (heading) heading.focus({ preventScroll: true });
  if (root.getBoundingClientRect().top < 80) root.scrollIntoView({ block: 'start' });
}

function step(current) {
  root.querySelectorAll('[data-steps] li').forEach((item, index) => {
    item.classList.toggle('is-done', index + 1 < current || current === 4);
    if (index + 1 === current) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  });
}

// stages: the list beside the ring. The current one is set with working().
function plan(stages) {
  $('stages').replaceChildren(...stages.map(text => Object.assign(document.createElement('li'), { textContent: text })));
}

function working(title, text, percent, stage) {
  if ($('work-title').textContent !== title) $('status').textContent = title;
  $('work-title').textContent = title;
  $('work-text').textContent = text;
  const ring = $('ring');
  const known = percent !== undefined;
  ring.classList.toggle('is-waiting', !known);
  ring.style.setProperty('--progress', known ? percent : 25);
  if (known) ring.setAttribute('aria-valuenow', percent);
  else ring.removeAttribute('aria-valuenow');
  $('percent').textContent = known ? `${percent}%` : '';
  if (stage !== undefined) [...$('stages').children].forEach((item, index) => {
    item.className = index < stage ? 'is-done' : index === stage ? 'is-current' : '';
  });
}

async function disconnect() {
  const old = board;
  board = null;
  if (old) await old.transport.disconnect().catch(() => {});
}

async function fail(error) {
  log(`Stopped: ${error.message || error}`);
  const stopped = changing;
  changing = false;
  await disconnect();
  let { title, text } = error;
  if (!title && stopped && unfinished) {
    title = 'The update did not finish';
    text = `Your setup is safe${unfinished.saved ? ': a copy is in your Downloads folder, and' : ' because'} this page still has all of it. Keep this page open${unfinished.logs ? ', or your run logs are lost' : ''}. Use a short data cable directly to the computer, reconnect the board and select Try again.`;
  } else if (!title && stopped) {
    title = 'The installation did not finish';
    text = 'The board is empty and does not work yet, but it is not damaged. Use a short data cable directly to the computer, reconnect the board and select Try again.';
  } else if (!title && /open|access|denied|in use/i.test(String(error))) {
    title = 'The board could not be opened';
    text = 'Another program may be using it. Close serial monitors, the Arduino IDE and other installer windows, reconnect the board and try again. Nothing was changed on the board.';
  } else if (!title) {
    title = 'The board did not answer';
    text = 'Hold the BOOT button on the board, select Try again and keep holding it until the board is found. Check also that you chose the right port and that the cable is a data cable. Nothing was changed on the board.';
  }
  $('error-title').textContent = title;
  $('error-text').textContent = text;
  $('status').textContent = title;
  show('error');
}

async function run(task) {
  if (busy) return;
  busy = true;
  try { await task(); } catch (error) { await fail(error); } finally { busy = false; }
}

const hex = bytes => [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
const sha256 = async data => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
const image = (target, name) => release.targets[target].images.find(({ file }) => file.endsWith(`/${name}`));

async function download(entry) {
  const response = await fetch(`${root.dataset.package}${release.version}/${entry.file}`);
  if (!response.ok) throw new Error(`${entry.file}: ${response.status}`);
  const data = new Uint8Array(await response.arrayBuffer());
  if (data.length !== entry.bytes || await sha256(data) !== entry.sha256) throw new Error(`${entry.file} does not match its checksum`);
  if (entry.address + data.length > board.flash) throw new Error(`${entry.file} does not fit on this board`);
  log(`Checked ${entry.file} (${data.length} bytes)`);
  return { address: entry.address, data };
}

async function downloadAll(entries) {
  try {
    return await Promise.all(entries.map(download));
  } catch (error) {
    log(String(error));
    throw new InstallError('The files could not be downloaded', 'Check the internet connection, reload this page and try again. Nothing was changed on the board.');
  }
}

// ---- Connect -------------------------------------------------------------

async function connect(filters) {
  let port;
  try {
    port = await navigator.serial.requestPort(filters ? { filters } : {});
  } catch (error) {
    if (error.name === 'NotFoundError') { // The person closed the list, often because the board is not in it.
      $('missing').open = true;
      $('missing').scrollIntoView({ block: 'nearest' });
      $('status').textContent = 'No board was chosen. Help for a missing board is open below the button.';
      return;
    }
    throw error;
  }
  changing = false;
  $('log').textContent = '';
  plan(['Find the board', 'Read what is on it']);
  show('working');
  step(1);
  working('Finding your board', 'This takes a few seconds. Nothing is changed.', undefined, 0);
  const transport = new library.Transport(port);
  const loader = new library.ESPLoader({ transport, baudrate: 460800, terminal });
  board = { port, loader, transport };
  await loader.main();
  board.chip = loader.chip.CHIP_NAME;
  const needed = FLASH_NEEDED[board.chip];
  if (!needed) throw new InstallError(`${board.chip} is not supported`, 'OpenTurbine runs on the Classic ESP32 and the ESP32-S3. Nothing was changed on the board.');
  if (loader.secureDownloadMode) throw new InstallError('This board is locked', 'Its chip only accepts software from its maker. Nothing was changed on the board.');
  const size = await loader.detectFlashSize();
  board.flash = size ? loader.flashSizeBytes(size) : 0;
  if (!(board.flash > 0)) throw new InstallError('The flash memory could not be read', 'Reconnect the board and try again. Nothing was changed on the board.');
  if (board.flash < needed) throw new InstallError('This board has too little memory', `It has ${size} flash. OpenTurbine needs at least ${needed / MB} MB on this chip. Nothing was changed on the board.`);
  board.size = size.replace('MB', ' MB');
  board.mac = await loader.chip.readMac(loader);
  board.small = (await loader.chip.getChipFeatures(loader)).includes('Embedded PSRAM 2MB');
  if (unfinished?.mac !== board.mac) await readInstalled();
  offer();
  show('choose');
}

const text = bytes => new TextDecoder('latin1').decode(bytes);

// Finds out whether the board already runs OpenTurbine and reads its setup. Reading changes nothing.
async function readInstalled() {
  const { loader } = board;
  const targets = BOARDS[board.chip].map(({ target }) => target);
  const layout = image(targets[0], 'partitions.bin');
  const table = await loader.readFlash(PARTITIONS, layout.bytes);
  if (await sha256(table) !== layout.sha256) {
    log('This board does not have the partition layout of this version');
    board.other = table[0] === 0xaa && table[1] === 0x50;
    return;
  }
  // The newer valid entry selects the firmware slot, as in the board's own start-up code.
  const app = image(targets[0], 'firmware.bin').address;
  const files = image(targets[0], 'littlefs.bin');
  const { address: profileAddress } = release.targets[targets[0]].profile_partition;
  const slotBytes = (profileAddress - app) / 2;
  const sequence = [];
  for (const offset of [0, 0x1000]) {
    const data = await loader.readFlash(BOOT_CHOICE + offset, 32);
    const view = new DataView(data.buffer, data.byteOffset);
    const number = view.getUint32(0, true);
    sequence.push(number !== 0xffffffff && view.getUint32(28, true) === bootCrc(number) ? number : 0);
  }
  const active = Math.max(...sequence) > 0 ? (Math.max(...sequence) - 1) % 2 : 0;
  const start = text(await loader.readFlash(app + active * slotBytes, APP_START));
  const version = /\0fw_version\0(\d+\.\d+\.\d+)[^\0]*\0/.exec(start)?.[1];
  const target = targets.find(name => start.includes(`\0${name}\0`));
  if (!version || !target) { log('No OpenTurbine firmware was recognised'); board.other = true; return; }
  const installed = { version, target, profile: await readProfile(profileAddress), config: null, raw: null };
  log(`Found OpenTurbine ${version} (${target}) in slot ${active}`);
  board.installed = installed;
  const title = `Reading the setup of OpenTurbine ${version}`;
  working(title, 'Nothing is changed. Keep the USB cable connected.', 0, 1);
  const began = performance.now();
  const data = await loader.readFlash(files.address, files.bytes, (packet, done, total) => {
    // A fast connection reads about 40 KB per second. Some computers only manage the slowest one, about 10 KB per second.
    if (done >= 65536 && done < total) board.slow = done / (performance.now() - began) < 20;
    working(title, `Nothing is changed. Keep the USB cable connected.${board.slow ? SLOW : ''}`, Math.floor(100 * done / total), 1);
  });
  try {
    const setup = await readSetup(littlefs, data);
    Object.assign(installed, { data, damaged: setup.damaged, raw: setup.raw, config: setup.config, logs: setup.files.filter(({ path }) => /^\/logs\/session_/.test(path)).length });
  } catch (error) {
    log(`The saved files could not be read: ${error.message || error}`);
  }
}

function bootCrc(number) {
  let crc = 0;
  for (let index = 0; index < 4; index++) {
    crc ^= (number >>> (8 * index)) & 0xff;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

async function readProfile(address) {
  const header = await board.loader.readFlash(address, 32);
  const size = new DataView(header.buffer, header.byteOffset).getUint32(12, true);
  if (text(header.slice(0, 4)) !== 'OTPB' || size > CHUNK - 32) return null;
  try {
    return JSON.parse(new TextDecoder().decode(await board.loader.readFlash(address + 32, size))).board;
  } catch { return null; }
}

// ---- Choose --------------------------------------------------------------

const older = (a, b) => {
  const [x, y] = [a, b].map(version => version.split('.').map(Number));
  const index = x.findIndex((part, at) => part !== y[at]);
  return index >= 0 && x[index] < y[index];
};
// The board names its Wi-Fi after the engine, and Wi-Fi names have at most 32 bytes.
const wifiName = profile => new TextDecoder().decode(new TextEncoder().encode(profile || 'OpenTurbine').slice(0, 32)).replace(/\uFFFD$/, '');
const engineName = config => (typeof config?.hardware?.profile_id === 'string' ? config.hardware.profile_id : '');

function offer() {
  const { installed } = board;
  // An interrupted update can only be finished with the version that it was started with.
  const resume = unfinished?.mac === board.mac && unfinished.version === release.version;
  const setup = installed?.config ? engineName(installed.config) : '';
  $('board-name').textContent = `${board.chip === 'ESP32' ? 'Classic ESP32' : board.chip} with ${board.size} flash`;
  const pcb = installed?.profile?.name;
  const other = unfinished?.mac === board.mac && !resume;
  $('board-text').textContent = other ? `Its update to ${unfinished.version} was interrupted. Choose version ${unfinished.version} to finish it and keep your setup.`
    : resume ? 'Its update was interrupted. Your setup is still in this page.'
    : installed ? [`Runs OpenTurbine ${installed.version}`, pcb, setup && `Engine: ${setup}`].filter(Boolean).join(' · ')
      : board.other ? 'Has other software, or an OpenTurbine too old for this page to update. This page cannot keep what is on it.'
        : 'OpenTurbine is not installed on this board yet.';
  let update = resume;
  let title = 'Finish the update';
  let detail = 'Writes everything again and puts your setup back.';
  if (!resume && installed) {
    if (installed.damaged) $('board-text').textContent += '. The last update did not finish';
    if (older(release.version, installed.version)) {
      $('board-text').textContent += `. Version ${release.version} is older and may not understand this setup, so it can only be installed fresh.`;
    } else if (!installed.data) {
      $('board-text').textContent += '. Its saved files could not be read, so this page cannot keep them. If an update was interrupted, start fresh and restore the copy in your Downloads folder. Otherwise try a download from its System page first.';
    } else if (installed.damaged && !installed.config) {
      $('board-text').textContent += ' and the setup on the board is damaged. Start fresh, then restore the copy in your Downloads folder on the System page.';
    } else {
      update = true;
      const again = installed.version === release.version;
      title = again ? `Reinstall ${release.version} and keep my setup` : `Update to ${release.version} and keep my setup`;
      if (installed.damaged) {
        $('board-text').textContent += ', so the board may not work. Your setup is still on it.';
        title = again ? `Repair ${release.version} and keep my setup` : title;
      }
      detail = 'Keeps your hardware, settings, calibration, sequence, Wi-Fi password and PCB profile.';
    }
  }
  $('update-title').textContent = title;
  $('update-text').textContent = detail;
  $('update-copy').hidden = resume || !installed?.raw;
  $('update-card').hidden = !update;
  $('fresh-text').textContent = installed || unfinished?.mac === board.mac || board.other ? 'Erases everything on the board and installs a new, empty OpenTurbine.' : 'Installs OpenTurbine on this board.';
  $('fresh-copy').hidden = !installed?.raw;
  $('ways').hidden = !update;
  $('choose-title').textContent = update ? 'What would you like to do?' : 'Which board is this?';
  listBoards();
  way(update ? 'update' : 'fresh');
}

function way(name) {
  root.querySelector(`[name="way"][value="${name}"]`).checked = true;
  $('fresh').hidden = name !== 'fresh';
  $('install').hidden = name !== 'fresh';
  $('update').hidden = name !== 'update';
  allowInstall();
}

function listBoards() {
  const options = BOARDS[board.chip].map(choice => ({ ...choice, profile: null, wifi: 'OpenTurbine',
    tag: choice.target === 'esp32s3n8r2' && board.small ? 'May match your module' : choice.tag }));
  for (const { target } of BOARDS[board.chip]) {
    for (const profile of release.targets[target].profiles) {
      // A new PCB uses its profile ID as the Wi-Fi name.
      options.push({ target, profile, wifi: profile.id, name: profile.name,
        text: `Revision ${profile.revision}. Its connections are set up for you.` });
    }
  }
  options.push({ own: true, name: 'My own PCB', text: 'Use a profile file that ends in .otpcb.json.' });
  board.options = options;
  $('boards').replaceChildren(...options.map((option, index) => {
    const label = document.createElement('label');
    label.className = 'installer-option';
    const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'board', value: index });
    const words = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = option.name;
    if (option.tag) name.append(Object.assign(document.createElement('em'), { textContent: option.tag }));
    const detail = document.createElement('small');
    detail.textContent = option.text;
    words.append(name, detail);
    label.append(input, words);
    return label;
  }));
  // The chip cannot reveal which PCB it is on. Only what the board itself says is chosen in advance.
  const same = options.findIndex(option => option.profile && option.profile.id === board.installed?.profile?.id);
  const only = options.filter(option => !option.own).length === 1 ? 0 : -1;
  const first = same >= 0 ? same : board.installed?.profile ? -1 : only;
  if (first >= 0) $('boards').querySelectorAll('input')[first].checked = true;
  $('confirm').checked = false;
  $('own-file').value = '';
  $('own-result').textContent = '';
  $('own-result').className = '';
}

const chosen = () => board?.options?.[$('boards').querySelector('input:checked')?.value];
function allowInstall() {
  const choice = chosen();
  $('own').hidden = !choice?.own;
  $('install').disabled = !(choice && (!choice.own || choice.data) && $('confirm').checked);
}

async function readOwnProfile() {
  const choice = chosen();
  const [file] = $('own-file').files;
  if (!choice?.own) return;
  Object.assign(choice, { data: null, target: null });
  $('own-result').textContent = '';
  if (file) {
    try {
      if (file.size > MB) throw new ProfileError('This file is too large for a PCB profile');
      const chip = board.chip.toLowerCase();
      const target = BOARDS[board.chip][0].target;
      const { profile, warnings, data } = wrapProfile(await file.text(), release.pins[chip], release.targets[target].profile_partition.size);
      if (chosen() !== choice) return;
      // An official profile stays with the only image it may be installed with.
      const official = board.options.find(option => option.profile?.id === profile.board.id);
      Object.assign(choice, { data, target: official?.target ?? target, wifi: wifiName(profile.board.id), title: profile.board.name });
      $('own-result').textContent = `${profile.board.name}, revision ${profile.board.revision}, is ready.${warnings.length ? ` Please check: ${warnings.join(' ')}` : ''}`;
      $('own-result').className = warnings.length ? 'is-warning' : 'is-good';
    } catch (error) {
      if (!(error instanceof ProfileError)) throw error;
      $('own-result').textContent = `This profile cannot be used. ${error.message}.`;
      $('own-result').className = 'is-bad';
    }
  }
  allowInstall();
}

// ---- Install and update --------------------------------------------------

const KEEP = 'Keep the USB cable connected and this page open.';
const SLOW = ' This connection is slow, so it takes a few minutes. Another USB port or a shorter cable can help.';

const packedSize = async data => (await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()).byteLength;

// Writes the files. The board confirms the checksum of every part.
async function write(files, stage) {
  // Small parts keep the progress even: the file system is mostly empty and is sent much faster than the firmware.
  const parts = files.flatMap(({ address, data }) => Array.from({ length: Math.ceil(data.length / CHUNK) }, (_, index) =>
    ({ address: address + index * CHUNK, data: data.slice(index * CHUNK, (index + 1) * CHUNK) })));
  const weights = [];
  for (const part of parts) weights.push(await packedSize(part.data) + CHUNK / 16);
  const total = weights.reduce((sum, weight) => sum + weight);
  let before = 0;
  let current = 0;
  await board.loader.writeFlash({
    fileArray: parts, flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep', eraseAll: false, compress: true,
    reportProgress(index, written, size) {
      while (current < index) before += weights[current++];
      const percent = Math.min(99, Math.floor(100 * (before + weights[index] * Math.min(1, written / size)) / total));
      working('Installing OpenTurbine', board.slow ? KEEP + SLOW : KEEP, percent, stage);
    },
  });
}

async function finish(title, words, wifi, locked, updated) {
  working('Starting the board', 'Everything was written and checked.', 100, $('stages').children.length - 1);
  // The board is complete at this point. A missed restart only needs its RESET button.
  await board.loader.after('hard_reset').catch(error => log(`Restart: ${error.message || error}`));
  await disconnect();
  changing = false;
  unfinished = null;
  $('done-title').textContent = title;
  $('done-text').textContent = words;
  $('wifi-name').textContent = wifi;
  $('wifi-lock').textContent = locked ? 'Your Wi-Fi password has not changed.' : 'There is no password yet.';
  for (const item of root.querySelectorAll('[data-only]')) item.hidden = (item.dataset.only === 'update') !== updated;
  $('status').textContent = title;
  show('done');
}

async function install() {
  const choice = chosen();
  if ($('install').disabled) return;
  const target = release.targets[choice.target];
  const entries = [...target.images];
  if (choice.profile) entries.push(choice.profile.image);
  plan(['Check the files', 'Erase the board', 'Write and check', 'Start the board']);
  show('working');
  working('Preparing', 'Nothing is erased until every file is ready.', undefined, 0);
  const files = await downloadAll(entries);
  if (choice.own) files.push({ address: target.profile_partition.address, data: choice.data });
  if (board.installed?.raw) saveCopy(board.installed);
  working('Erasing the board', KEEP, undefined, 1);
  changing = true;
  unfinished = null;
  await board.loader.eraseFlash();
  await write(files, 2);
  await finish('OpenTurbine is installed', `Version ${release.version} is on your ${choice.title ?? choice.name}, and the board has confirmed every file.`, choice.wifi, false, false);
}

function saveCopy({ raw, config }) {
  const name = engineName(config).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  const time = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: `OpenTurbine_${name && !/^openturbine$/i.test(name) ? `${name}_` : ''}${time}.json` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  log(`Saved a copy of the setup: ${link.download}`);
}

async function update() {
  const { installed } = board;
  let job = unfinished?.mac === board.mac && unfinished.version === release.version ? unfinished : null;
  if (!job && !installed?.data) return;
  plan(['Check the files', 'Copy your setup', 'Write and check', 'Start the board']);
  show('working');
  working('Preparing', 'Nothing is changed until every file is ready.', undefined, 0);
  if (!job) {
    const names = ['firmware.bin', 'littlefs.bin', 'boot_app0.bin'];
    const [firmware, files, boot] = await downloadAll(names.map(name => image(installed.target, name)));
    working('Copying your setup', 'Nothing is changed until every file is ready.', undefined, 1);
    let moved;
    try {
      moved = await moveSetup(littlefs, installed.data, files.data);
    } catch (error) {
      log(String(error.message || error));
      throw new InstallError('Your setup could not be moved', 'This page cannot keep the setup of this board. Update it from its own System page instead. Nothing was changed on the board.');
    }
    if (installed.raw) saveCopy(installed);
    if (moved.left.length) log(`Left out, no space or damaged: ${moved.left.join(', ')}`);
    // The start-up choice is written last, so an interruption while the first file is written can leave the old version running.
    job = { mac: board.mac, version: release.version, saved: Boolean(installed.raw), config: installed.config, from: installed.version, left: moved.left.length, logs: installed.logs,
      repair: installed.damaged && installed.version === release.version,
      files: [firmware, { address: files.address, data: moved.image }, boot] };
  }
  unfinished = job;
  changing = true;
  await write(job.files, 2);
  const lost = job.left ? ` ${plural(job.left, 'old or damaged run log')} could not be kept.` : '';
  await finish(job.repair ? 'OpenTurbine is repaired' : job.from === release.version ? 'OpenTurbine is reinstalled' : 'OpenTurbine is updated',
    `Version ${release.version} is on the board with your setup, and the board has confirmed every file.${lost}`,
    wifiName(engineName(job.config)), Boolean(job.config?.hardware?.wifi_password), true);
}

// ---- Page ----------------------------------------------------------------

async function useVersion(version) {
  const response = await fetch(`${root.dataset.package}${version}/package.json`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`${version}/package.json: ${response.status}`);
  release = await response.json();
}

async function changeVersion() {
  const before = release.version;
  try {
    await useVersion($('version').value);
  } catch (error) {
    log(String(error));
    $('version').value = before;
    $('older').textContent = 'This version could not be loaded. Check the internet connection and choose it again.';
    $('older').hidden = false;
    return;
  }
  const old = release.version !== versions[0];
  $('older').textContent = old ? `${release.version} is an older version. It does not have the fixes and features of ${versions[0]}.` : '';
  $('older').hidden = !old;
  if (board) offer();
}

// Shows the driver help for this computer only. An unknown system gets all of it.
function showDrivers() {
  const system = /win|mac|linux|cros|chrome ?os/i.exec(navigator.userAgentData?.platform || navigator.platform || '')?.[0].toLowerCase();
  if (!system) return;
  const name = { win: 'windows', mac: 'mac' }[system] ?? 'linux';
  for (const item of root.querySelectorAll('[data-os]')) item.hidden = !item.dataset.os.split(' ').includes(name);
}

async function start() {
  showDrivers();
  if (!('serial' in navigator)) { show('unsupported'); return; }
  try {
    const [module, response, image] = await Promise.all([import(root.dataset.library),
      fetch(root.dataset.package + 'versions.json', { cache: 'no-store' }), fetch(root.dataset.littlefs)]);
    if (!response.ok || !image.ok) throw new Error(`versions.json: ${response.status}, littlefs: ${image.status}`);
    library = module;
    versions = await response.json();
    await useVersion(versions[0]);
    littlefs = await WebAssembly.compile(await image.arrayBuffer());
  } catch (error) {
    log(String(error));
    $('error-title').textContent = 'The installer could not be loaded';
    $('error-text').textContent = 'Check the internet connection and try again.';
    show('error');
    return;
  }
  $('version').replaceChildren(...versions.map((version, index) => new Option(index ? version : `${version} (newest)`, version)));
  $('version-box').hidden = false;
  $('connect').disabled = $('connect-any').disabled = false;
  show('start');
}

$('connect').addEventListener('click', () => run(() => connect(USB_VENDORS.map(usbVendorId => ({ usbVendorId })))));
$('connect-any').addEventListener('click', () => run(() => connect()));
$('version').addEventListener('change', () => run(changeVersion));
$('ways').addEventListener('change', event => way(event.target.value));
$('boards').addEventListener('change', allowInstall);
$('confirm').addEventListener('change', allowInstall);
$('own-file').addEventListener('change', () => run(readOwnProfile));
$('install').addEventListener('click', () => run(install));
$('update').addEventListener('click', () => run(update));
$('cancel').addEventListener('click', () => run(async () => {
  // Nothing was changed: start the software that is on the board again.
  await board?.loader.after('hard_reset').catch(() => {});
  await disconnect();
  show('start');
}));
$('retry').addEventListener('click', () => (release ? show('start') : start()));
$('again').addEventListener('click', () => show('start'));
navigator.serial?.addEventListener('disconnect', event => {
  if (board?.port !== event.target || busy) return; // A running step reports the loss itself.
  fail(new InstallError('The board was disconnected', 'Connect it again and select Try again. Nothing was changed on the board.'));
});
window.addEventListener('beforeunload', event => { if (busy || unfinished) event.preventDefault(); });
start();
