// Installs a published OpenTurbine package over USB from the browser.
// The steps and checks match a clean install in the Windows Setup Tool.
const root = document.querySelector('#installer');
const $ = name => root.querySelector(`[data-${name}]`);
const MB = 1024 * 1024;
const BOARDS = {
  'ESP32': [{ target: 'esp32dev', name: 'ESP32 development board', wifi: 'OpenTurbine', flash: 4 * MB,
    text: 'You choose the pins and connected devices in Hardware after the installation.' }],
  'ESP32-S3': [
    { target: 'esp32s3dev', name: 'ESP32-S3 development board', wifi: 'OpenTurbine', flash: 8 * MB,
      text: 'For most ESP32-S3 boards. You choose the pins and connected devices in Hardware after the installation.' },
    { target: 'esp32s3n8r2', name: 'ESP32-S3 N8R2 development board', wifi: 'OpenTurbine', flash: 8 * MB,
      text: 'Only for a module marked N8R2 (8 MB flash and 2 MB Quad PSRAM).' }],
};
// USB chips on common ESP32 boards: Espressif, Silicon Labs, WCH, FTDI and Prolific.
const USB_VENDORS = [0x303a, 0x10c4, 0x1a86, 0x0403, 0x067b];

let library;
let release;
let board = null; // The connected board: { port, loader, transport, chip, flash }.
let busy = false;
let erased = false;

class InstallError extends Error {
  constructor(title, text) { super(title); this.title = title; this.text = text; }
}

const log = line => { $('log').textContent += line + '\n'; $('log-box').hidden = false; };
const terminal = { clean() {}, writeLine: log, write: text => { if (text.trim()) log(text.trimEnd()); } };

function show(name) {
  for (const screen of root.querySelectorAll('[data-screen]')) screen.hidden = screen.dataset.screen !== name;
  const heading = root.querySelector(`[data-screen="${name}"] h2[tabindex]`);
  if (heading) heading.focus({ preventScroll: true });
}

function working(title, text, percent) {
  if ($('work-title').textContent !== title) $('status').textContent = title;
  $('work-title').textContent = title;
  $('work-text').textContent = text;
  if (percent === undefined) $('progress').removeAttribute('value');
  else $('progress').value = percent;
}

async function disconnect() {
  const old = board;
  board = null;
  if (old) await old.transport.disconnect().catch(() => {});
}

async function fail(error) {
  log(`Stopped: ${error.message || error}`);
  await disconnect();
  let { title, text } = error;
  if (!title && erased) {
    title = 'The installation did not finish';
    text = 'The board is erased and does not work yet, but it is not damaged. Use a short data cable directly to the computer, then try again with the same board.';
  } else if (!title && /open|access|denied|in use/i.test(String(error))) {
    title = 'The board could not be opened';
    text = 'Another program may be using it. Close serial monitors, the Arduino IDE and other OpenTurbine installer windows, reconnect the board and try again. Nothing was erased.';
  } else if (!title) {
    title = 'The board did not answer';
    text = 'Hold the BOOT button on the board, select Try again and keep holding it until the board is found. Check also that the cable is a data cable. Nothing was erased.';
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

async function connect(filters) {
  let port;
  try {
    port = await navigator.serial.requestPort(filters ? { filters } : {});
  } catch (error) {
    if (error.name === 'NotFoundError') return; // The person closed the list.
    throw error;
  }
  erased = false;
  $('log').textContent = '';
  show('working');
  working('Finding out which board this is', 'This takes a few seconds. Nothing is being erased.');
  const transport = new library.Transport(port);
  const loader = new library.ESPLoader({ transport, baudrate: 460800, terminal });
  board = { port, loader, transport };
  await loader.main();
  board.chip = loader.chip.CHIP_NAME;
  const choices = BOARDS[board.chip];
  if (!choices) throw new InstallError(`${board.chip} is not supported`, 'OpenTurbine runs on the Classic ESP32 and the ESP32-S3. Nothing was erased.');
  if (loader.secureDownloadMode) throw new InstallError('This board is locked', 'Its chip only accepts software from its maker. Nothing was erased.');
  const size = await loader.detectFlashSize();
  board.flash = size ? loader.flashSizeBytes(size) : 0;
  if (!(board.flash > 0)) throw new InstallError('The flash memory could not be read', 'Reconnect the board and try again. Nothing was erased.');
  const needed = choices[0].flash;
  if (board.flash < needed) throw new InstallError('This board has too little memory', `It has ${size} flash. OpenTurbine needs at least ${needed / MB} MB on this chip. Nothing was erased.`);
  $('found').textContent = `Found an ${board.chip} with ${size.replace('MB', ' MB')} flash.`;
  listBoards(choices);
  show('choose');
}

function listBoards(choices) {
  const options = choices.map(choice => ({ ...choice, profile: null }));
  for (const { target } of choices) {
    for (const profile of release.targets[target].profiles) {
      // A new PCB uses its profile ID as the Wi-Fi name.
      options.push({ target, profile, wifi: profile.id, name: `${profile.name}, revision ${profile.revision}`,
        text: 'Only for this official PCB revision. Its connections are set up for you.' });
    }
  }
  board.options = options;
  $('boards').replaceChildren(...options.map((option, index) => {
    const label = document.createElement('label');
    const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'board', value: index });
    const text = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = option.name;
    const detail = document.createElement('small');
    detail.textContent = option.text;
    text.append(name, detail);
    label.append(input, text);
    return label;
  }));
  // Choosing a wrong board is the one mistake the chip cannot reveal, so only a single choice is made in advance.
  if (options.length === 1) $('boards').querySelector('input').checked = true;
  $('confirm').checked = false;
  allowInstall();
}

const chosen = () => board?.options?.[$('boards').querySelector('input:checked')?.value];
function allowInstall() { $('install').disabled = !(chosen() && $('confirm').checked); }

async function download(image) {
  const response = await fetch(root.dataset.package + image.file);
  if (!response.ok) throw new Error(`${image.file}: ${response.status}`);
  const data = new Uint8Array(await response.arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  const sha256 = [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
  if (data.length !== image.bytes || sha256 !== image.sha256) throw new Error(`${image.file} does not match its checksum`);
  if (image.address + data.length > board.flash) throw new Error(`${image.file} does not fit on this board`);
  log(`Checked ${image.file} (${data.length} bytes)`);
  return { address: image.address, data };
}

async function install() {
  const choice = chosen();
  if (!choice || !$('confirm').checked) return;
  const { loader } = board;
  const images = [...release.targets[choice.target].images];
  if (choice.profile) images.push(choice.profile.image);
  show('working');
  working('Downloading and checking the files', 'Nothing is erased until every file is ready.');
  let files;
  try {
    files = await Promise.all(images.map(download));
  } catch (error) {
    log(String(error));
    throw new InstallError('The files could not be downloaded', 'Check the internet connection, reload this page and try again. Nothing was erased.');
  }
  const total = files.reduce((sum, file) => sum + file.data.length, 0);
  const keep = 'Keep the USB cable connected and this page open.';
  working('Erasing the board', `This can take a minute. ${keep}`);
  erased = true;
  await loader.eraseFlash();
  await loader.writeFlash({
    fileArray: files, flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep', eraseAll: false, compress: true,
    reportProgress(index, written, size) {
      const before = files.slice(0, index).reduce((sum, file) => sum + file.data.length, 0);
      const percent = Math.floor(100 * (before + files[index].data.length * written / size) / total);
      working('Writing OpenTurbine', `${percent}% written. ${keep}`, percent);
    },
  });
  working('Restarting the board', 'Everything was written and checked.', 100);
  // The board is complete at this point. A missed restart only needs its RESET button.
  await loader.after('hard_reset').catch(error => log(`Restart: ${error.message || error}`));
  await disconnect();
  erased = false;
  $('done-text').textContent = `OpenTurbine ${release.version} was written to ${choice.name} and checked.`;
  $('wifi-name').textContent = choice.wifi;
  $('status').textContent = 'OpenTurbine is installed';
  show('done');
}

async function start() {
  if (!('serial' in navigator)) { show('unsupported'); return; }
  try {
    const [module, response] = await Promise.all([import(root.dataset.library),
      fetch(root.dataset.package + 'package.json', { cache: 'no-store' })]);
    if (!response.ok) throw new Error(`package.json: ${response.status}`);
    library = module;
    release = await response.json();
  } catch (error) {
    log(String(error));
    $('error-title').textContent = 'The installer could not be loaded';
    $('error-text').textContent = 'Check the internet connection and try again.';
    show('error');
    return;
  }
  $('version').textContent = `Installs OpenTurbine ${release.version}`;
  $('version').hidden = false;
  $('connect').disabled = $('connect-any').disabled = false;
  show('start');
}

$('connect').addEventListener('click', () => run(() => connect(USB_VENDORS.map(usbVendorId => ({ usbVendorId })))));
$('connect-any').addEventListener('click', () => run(() => connect()));
$('boards').addEventListener('change', allowInstall);
$('confirm').addEventListener('change', allowInstall);
$('install').addEventListener('click', () => run(install));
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
  fail(new InstallError('The board was disconnected', 'Connect it again. Nothing was erased.'));
});
window.addEventListener('beforeunload', event => { if (busy) event.preventDefault(); });
start();
