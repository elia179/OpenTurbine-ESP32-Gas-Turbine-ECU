// Moves a saved setup from the board's own LittleFS image into the image of a new release.
// littlefs itself runs as WebAssembly, see tools/littlefs_wasm.
const BLOCK = 4096;
const FREE_FOR_SETUP = 56 * 1024; // The firmware keeps 52 KiB free of logs to save a changed setup (EventLogSpace.h).
const NO_SPACE = -28;
// The dashboard files belong to the release. Everything else belongs to the person.
const DASHBOARD = /^\/(\.assets_complete.*|[^/]+\.(html|css|js)(\.gz)?(\.[a-z]+)?)$/;

export const isDashboardFile = path => DASHBOARD.test(path);

export async function openImage(module, bytes) {
  const { exports: fs } = await WebAssembly.instantiate(module);
  const memory = () => new Uint8Array(fs.memory.buffer);
  const check = (result, action) => {
    if (result < 0) throw Object.assign(new Error(`${action} (littlefs ${result})`), { code: result });
    return result;
  };
  const setPath = path => {
    const text = new TextEncoder().encode(path);
    if (text.length > 255) throw new Error('A file name is too long');
    memory().set(text, fs.path());
    memory()[fs.path() + text.length] = 0;
  };
  const call = (name, path, ...values) => { setPath(path); return check(fs[name](...values), `${name} ${path}`); };
  memory().set(bytes, fs.disk());
  check(fs.mount(bytes.length / BLOCK), 'mount');
  return {
    size: bytes.length,
    free: () => bytes.length - check(fs.used(), 'used') * BLOCK,
    read(path) {
      const size = call('read_file', path);
      return memory().slice(fs.data(), fs.data() + size);
    },
    write(path, data) {
      memory().set(data, fs.data());
      call('write_file', path, data.length);
    },
    remove: path => call('remove', path),
    makeDir: path => call('make_dir', path),
    time(path) {
      setPath(path);
      const size = fs.get_time();
      return size > 0 && size <= 8 ? memory().slice(fs.data(), fs.data() + size) : null;
    },
    setTime(path, value) {
      memory().set(value, fs.data());
      call('set_time', path, value.length);
    },
    // Every entry below a directory, parents first: { path, dir }.
    list(directory = '/') {
      const found = [];
      call('open_dir', directory);
      for (let kind; (kind = check(fs.next(), 'read directory'));) {
        const start = fs.name();
        const name = new TextDecoder().decode(memory().slice(start, memory().indexOf(0, start)));
        if (name !== '.' && name !== '..') found.push({ path: `${directory === '/' ? '' : directory}/${name}`, dir: kind === 2 });
      }
      check(fs.close_dir(), 'close directory');
      return found.flatMap(entry => (entry.dir ? [entry, ...this.list(entry.path)] : [entry]));
    },
    bytes() {
      check(fs.unmount(), 'unmount');
      return memory().slice(fs.disk(), fs.disk() + bytes.length);
    },
  };
}

// Returns the new image with every file of the old image that is not part of the dashboard.
// Run logs that no longer fit are left out, oldest first, and so are damaged ones. A setup that does not fit is an error.
export async function moveSetup(module, oldBytes, newBytes) {
  const from = await openImage(module, oldBytes);
  const to = await openImage(module, newBytes);
  const entries = from.list().filter(entry => !isDashboardFile(entry.path));
  const isLog = entry => entry.path.startsWith('/logs/');
  const number = path => Number(/(\d+)\.\w+$/.exec(path)?.[1] ?? Infinity);
  const files = entries.filter(entry => !entry.dir).sort((a, b) => isLog(a) - isLog(b) || number(b.path) - number(a.path));
  for (const { path } of entries.filter(entry => entry.dir)) to.makeDir(path);
  const kept = [];
  const left = [];
  for (const file of files) {
    const log = isLog(file);
    let data;
    try {
      data = from.read(file.path);
    } catch (error) {
      if (!log) throw error; // A damaged setup must stop. A damaged run log must not hold the setup back.
      left.push(file.path);
      continue;
    }
    if (log && to.free() - data.length < FREE_FOR_SETUP) { left.push(file.path); continue; }
    try {
      to.write(file.path, data);
      const time = from.time(file.path);
      if (time) to.setTime(file.path, time);
    } catch (error) {
      if (!log || error.code !== NO_SPACE) throw error;
      to.remove(file.path);
      left.push(file.path);
      continue;
    }
    kept.push(file.path);
  }
  const image = to.bytes();
  // Read the result again: the person's files must be there byte for byte, and the dashboard untouched.
  const check = await openImage(module, image);
  const release = await openImage(module, newBytes);
  const same = (a, b) => a.length === b.length && a.every((byte, index) => byte === b[index]);
  for (const path of kept) if (!same(check.read(path), from.read(path))) throw new Error(`${path} was not copied correctly`);
  for (const { path, dir } of release.list()) if (!dir && !same(check.read(path), release.read(path))) throw new Error(`${path} changed`);
  return { image, kept, left };
}

async function isWholeGzip(image, path) {
  try {
    await new Response(new Blob([image.read(path)]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    return true;
  } catch { return false; }
}

// The engine file of a board, or null when it has none.
// damaged: an update stopped halfway. The dashboard files carry their own checksums, so a half-written one shows.
export async function readSetup(module, bytes) {
  const image = await openImage(module, bytes);
  const files = image.list();
  let damaged = false;
  for (const { path } of files) if (isDashboardFile(path) && path.endsWith('.gz') && !await isWholeGzip(image, path)) damaged = true;
  if (!files.some(({ path }) => path === '/ecu_config.json')) return { files, damaged, raw: null, config: null };
  const raw = image.read('/ecu_config.json');
  let config = null;
  try { config = JSON.parse(new TextDecoder().decode(raw)); } catch { /* The board reports a damaged file itself. */ }
  return { files, damaged, raw, config };
}
