// Checks a PCB profile (.otpcb.json) and wraps it for the board's profile partition.
// The rules are those of tools/pcb_profile.py. tools/test_installer_image.cjs compares the two.
const MAX_PAYLOAD = 24 * 1024;
const ID = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const BOARD_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const TARGET_IDS = { 'esp32': 1, 'esp32-s3': 2 };
const set = text => new Set(text.split(' '));
const ANALOG = set('analog_input i2c_adc_input');
const DIGITAL = set('digital_input i2c_digital_input i2c_adc_digital_input');
const OUTPUTS = set('digital_output relay_output pwm_output servo_output i2c_digital_output');
const SWITCHED = set('digital_output relay_output i2c_digital_output');
const SPARK = set('digital_output relay_output pwm_output i2c_digital_output');
const ADAPTERS = new Set([...ANALOG, ...DIGITAL, ...OUTPUTS, ...set('pcnt_input rc_pwm_input pwm_duty_input spi_thermocouple onewire_temperature i2c_load_cell')]);
const join = (...sets) => new Set(sets.flatMap(value => [...value]));

// purpose: [role, adapters]
const INPUTS = {};
for (const [role, purposes, adapters] of [
  ['speed', 'n1_speed n2_speed shaft_speed', join(ANALOG, set('pcnt_input'))],
  ['flow', 'fuel_flow general_flow oil_flow scavenge_flow', join(ANALOG, set('pcnt_input'))],
  ['current', 'general_current', ANALOG],
  ['pressure', 'oil_pressure fuel_pressure p1_pressure p2_pressure coolant_pressure general_pressure', ANALOG],
  ['flame', 'flame ab_flame', join(ANALOG, DIGITAL)],
  ['torque', 'torque general_torque', join(ANALOG, set('i2c_load_cell'))],
  ['thrust', 'thrust general_thrust', join(ANALOG, set('i2c_load_cell'))],
  ['voltage', 'battery_voltage general_voltage', ANALOG],
  ['temperature', 'tot tit', join(ANALOG, set('spi_thermocouple'))],
  ['temperature', 'oil_temperature coolant_temp intake_temperature general_temperature', join(ANALOG, set('spi_thermocouple onewire_temperature'))],
  ['operator', 'throttle', join(ANALOG, set('pcnt_input rc_pwm_input pwm_duty_input'))],
  ['operator', 'idle', join(ANALOG, DIGITAL, set('pcnt_input rc_pwm_input pwm_duty_input'))],
  ['operator', 'ab_command', join(ANALOG, set('rc_pwm_input pwm_duty_input'))],
  ['digital_switch', 'start_switch stop_switch digital_switch chip_detector diff_press_switch', DIGITAL],
  ...'inhibit_start estop fault low_oil_switch oil_zero_switch sequence_gate ab_arm ab_fire limp_mode'.split(' ').map(name => [name, name, DIGITAL]),
  ['fuel', 'main_fuel', set('pwm_output servo_output')],
  ['fuel_shutoff', 'fuel_shutoff', SWITCHED],
  ['starter', 'starter air_starter', OUTPUTS],
  ['starter_en', 'starter_enable', OUTPUTS],
  ...'oil_pump coolant_pump scavenge_pump cooling_fan fuel_pump ab_pump prop_pitch'.split(' ').map(name => [name, name, OUTPUTS]),
  ...'igniter ab_igniter glow_plug'.split(' ').map(name => [name, name, SPARK]),
  ['valve', 'valve pilot_fuel purge_valve drain_valve', OUTPUTS],
  ['valve', 'ab_valve', SWITCHED],
  ['prop_pitch', 'nozzle_actuator', set('pwm_output servo_output')],
  ['indicator', 'status_led fault_led', SWITCHED],
  ['indicator', 'warning_indicator', SPARK],
]) for (const purpose of purposes.split(' ')) INPUTS[purpose] = [role, adapters];
// A generic device may take the role of the purpose that stands for it.
const GENERIC = {
  speed: 'shaft_speed', pressure: 'coolant_pressure', temperature: 'coolant_temp', flame: 'flame', flow: 'oil_flow', torque: 'torque',
  thrust: 'thrust', voltage: 'battery_voltage', operator: 'idle', digital_switch: 'digital_switch', fault: 'fault', estop: 'estop',
  inhibit_start: 'inhibit_start', low_oil_switch: 'low_oil_switch', oil_zero_switch: 'oil_zero_switch', sequence_gate: 'sequence_gate',
  ab_arm: 'ab_arm', ab_fire: 'ab_fire', limp_mode: 'limp_mode', fuel: 'main_fuel', fuel_shutoff: 'fuel_shutoff', starter: 'starter',
  starter_en: 'starter_enable', oil_pump: 'oil_pump', coolant_pump: 'coolant_pump', scavenge_pump: 'scavenge_pump', cooling_fan: 'cooling_fan',
  valve: 'valve', igniter: 'igniter', ab_igniter: 'ab_igniter', glow_plug: 'glow_plug', fuel_pump: 'fuel_pump', ab_pump: 'ab_pump',
  prop_pitch: 'prop_pitch', indicator: 'warning_indicator',
};
const GENERIC_ADAPTERS = join(OUTPUTS, set('digital_input analog_input pcnt_input rc_pwm_input pwm_duty_input i2c_digital_input i2c_adc_input'));

const own = (object, key) => (Object.hasOwn(object, key) ? object[key] : undefined);
function compatible(adapter, purpose, role) {
  if (purpose === 'generic') {
    if (role === 'generic') return GENERIC_ADAPTERS.has(adapter);
    const stands = own(GENERIC, role);
    return Boolean(stands) && compatible(adapter, stands, role);
  }
  const rule = own(INPUTS, purpose);
  return Boolean(rule) && rule[0] === role && rule[1].has(adapter);
}

export class ProfileError extends Error {}
const need = (ok, message) => { if (!ok) throw new ProfileError(message); };
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string';
const isNumber = (value, low, high) => typeof value === 'number' && value >= low && value <= high;
function bytes(value) {
  need(!value.includes('\0') && value.isWellFormed?.() !== false, 'Text fields must be plain text');
  return new TextEncoder().encode(value).length;
}
const fits = (value, limit, required) => isText(value) && bytes(value) <= limit && (!required || value.length > 0);

// pins: the chip's pin list from pcb_profiles/targets. Returns the warnings to show before the installation.
export function checkProfile(profile, pins) {
  const warnings = [];
  need(isObject(profile) && profile.format === 'openturbine-pcb-profile', 'This is not an OpenTurbine PCB profile');
  const version = profile.format_version;
  need(isObject(version) && (version.major === 1 || version.major === 2) && Number.isInteger(version.minor) && version.minor >= 0 && version.minor <= 255,
    'The profile format version is not supported');
  need(version.major === 1 || version.minor === 0, 'The profile format version is not supported');
  const extended = version.major === 2 || version.minor >= 1;

  const board = profile.board;
  need(isObject(board), 'The profile has no board section');
  need(isText(board.id) && BOARD_ID.test(board.id), 'board.id must be a lowercase ID of at most 40 characters');
  for (const [key, limit] of [['name', 47], ['revision', 15]]) need(fits(board[key], limit, true), `board.${key} must be 1 to ${limit} bytes long`);
  for (const [key, limit] of [['manufacturer', 31], ['description', 95]]) need(fits(key in board ? board[key] : '', limit), `board.${key} must be at most ${limit} bytes long`);

  const target = profile.target;
  need(isObject(target) && isText(target.chip) && own(TARGET_IDS, target.chip), 'target.chip must be esp32 or esp32-s3');
  const s3 = target.chip === 'esp32-s3';
  need(target.chip === pins.chip, `This profile is for ${s3 ? 'an ESP32-S3' : 'a Classic ESP32'} board`);
  need(s3 || !extended, 'A Classic ESP32 supports format 1.0 profiles only');
  const valid = new Set(pins.gpio);
  const inputOnly = new Set(pins.input_only_gpio ?? []);
  const straps = new Set(pins.strapping_gpio ?? []);
  const reviewed = target.reviewed_strapping_gpio ?? [];
  need(Array.isArray(reviewed) && reviewed.every(pin => straps.has(pin)), 'target.reviewed_strapping_gpio must list boot-strapping GPIOs only');

  const { buses = [], devices = [], ports } = profile;
  need(Array.isArray(buses) && buses.length <= 8 && buses.every(isObject), 'The profile may have at most 8 buses');
  need(Array.isArray(devices) && devices.length <= 24 && devices.every(isObject), 'The profile may have at most 24 devices');
  need(Array.isArray(ports) && ports.length > 0 && ports.length <= 48 && ports.every(isObject), 'The profile must have 1 to 48 ports');

  const ids = new Set();
  const newId = (item, where) => {
    need(isText(item.id) && ID.test(item.id), `${where} has no valid ID`);
    need(!ids.has(item.id), `The ID ${item.id} is used twice`);
    ids.add(item.id);
    return item.id;
  };
  const owners = new Map();
  const checkPin = (pin, where, output) => {
    if (pin === -1) return;
    need(Number.isInteger(pin) && valid.has(pin), `${where}: GPIO ${pin} does not exist on this chip`);
    need(!output || !inputOnly.has(pin), `${where}: GPIO ${pin} can only be an input`);
    if (straps.has(pin) && !reviewed.includes(pin)) warnings.push(`${where} uses GPIO ${pin}, which the chip also reads while it starts.`);
  };
  const claimPin = (pin, owner, shared) => {
    if (pin === -1) return;
    need(!owners.has(pin) || (shared && owners.get(pin) === owner), `GPIO ${pin} is used by both ${owners.get(pin)} and ${owner}`);
    owners.set(pin, owner);
  };

  const busKinds = new Map();
  for (const bus of buses) {
    const id = newId(bus, 'A bus');
    const required = { i2c: ['sda', 'scl'], spi: ['sck', 'miso'], uart: ['tx'], onewire: ['data'] };
    need(isText(bus.kind) && own(required, bus.kind), `Bus ${id} has an unknown kind`);
    busKinds.set(id, bus.kind);
    need(isObject(bus.pins), `Bus ${id} has no pins`);
    const main = required[bus.kind].map(name => bus.pins[name]);
    need(main.every(pin => Number.isInteger(pin) && pin >= 0) && new Set(main).size === main.length, `Bus ${id} needs its own ${required[bus.kind].join(' and ')} pins`);
    for (const [name, pin] of Object.entries(bus.pins)) {
      checkPin(pin, `Bus ${id} ${name}`, ['sck', 'mosi', 'sda', 'scl', 'tx'].includes(name));
      claimPin(pin, `bus ${id} ${name}`);
    }
  }
  const fitted = new Map();
  for (const device of devices) {
    const id = newId(device, 'A device');
    fitted.set(id, device);
    need(isText(device.driver) && ID.test(device.driver), `Device ${id} has no valid driver`);
    if ('bus' in device) need(busKinds.has(device.bus), `Device ${id} names a bus that does not exist`);
    if ('address' in device) need(Number.isInteger(device.address) && device.address >= 0 && device.address <= 127, `Device ${id} has no valid address`);
    if ('select' in device) need(isObject(device.select), `Device ${id} has an invalid select`);
    if (device.select && 'gpio' in device.select) {
      checkPin(device.select.gpio, `Device ${id} select`, true);
      claimPin(device.select.gpio, `device ${id} select`);
    }
  }

  const fixed = profile.fixed_functions ?? {};
  need(isObject(fixed), 'fixed_functions must be an object');
  const channels = new Map();
  const claimChannel = (id, channel, owner) => {
    const device = fitted.get(id);
    need(device && Number.isInteger(channel) && channel >= 0 && channel < 8, `${owner} needs a fitted device and channel 0 to 7`);
    need(['tca9534', 'tca9554'].includes(device.driver) && device.address >= 0x20 && device.address <= 0x27, `${owner} needs a TCA9534 or TCA9554`);
    const key = `${id}:${channel}`;
    need(!channels.has(key) || channels.get(key) === owner, `${owner} shares device channel ${key} with ${channels.get(key)}`);
    channels.set(key, owner);
  };

  const power = fixed.power_stage ?? null;
  if (power !== null) {
    need(isObject(power) && version.major === 2 && s3, 'A protected power stage needs format 2.0 and an ESP32-S3');
    need(['drv8350s', 'drv8353s'].includes(power.driver) && power.spi_hz === 100000 && power.maximum_pwm_hz === 20000, 'The power-stage settings are not supported');
    const enable = isObject(fixed.output_enable) ? fixed.output_enable : {};
    need(enable.mode === 'health_heartbeat' && enable.frequency_hz === 100 && enable.active_high === true, 'The power stage needs the 100 Hz health signal');
    const control = fitted.get(power.control_device);
    need(control && control.driver === 'tca9534' && control.address === 0x21, 'The power stage needs its own TCA9534 at address 0x21');
    const wire = buses.find(bus => bus.id === control.bus);
    need(wire?.kind === 'i2c' && wire.frequency_hz === 100000, 'The power-stage control needs a 100 kHz I2C bus');
    const spi = buses.find(bus => bus.id === power.spi_bus);
    need(spi?.kind === 'spi' && spi.pins.mosi >= 0, 'The power-stage SPI bus is incomplete');
    const drive = power.inh_gpio;
    need(Array.isArray(drive) && drive.length === 6 && new Set(drive).size === 6, 'The power stage needs six different GPIOs');
    for (const pin of drive) {
      need(pin !== -1, 'The power stage needs six different GPIOs');
      checkPin(pin, 'Power stage', true);
      const modes = ports.flatMap(port => (Array.isArray(port.modes) ? port.modes : [])).filter(mode => mode?.endpoint?.gpio === pin);
      need(modes.length && modes.every(mode => ['relay_output', 'pwm_output'].includes(mode.adapter) && (mode.active_high ?? true) === true && mode.safe_demand === 0),
        `Power-stage GPIO ${pin} needs a named connector that is off at start`);
    }
    for (let channel = 0; channel < 8; channel++) claimChannel(power.control_device, channel, 'the power stage');
  } else {
    need(version.major === 1 && (fixed.output_enable?.mode ?? 'static') === 'static', 'Format 2.0 and the health signal need a protected power stage');
  }

  for (const key of ['status_led', 'fault_led', 'buzzer', 'output_enable']) {
    if (!(key in fixed)) continue;
    const item = fixed[key];
    need(isObject(item) && item.safe_demand === 0, `${key} needs safe_demand 0`);
    if (key === 'fault_led' || key === 'output_enable') need(extended && s3, `${key} needs profile format 1.1 and an ESP32-S3`);
    if (key === 'output_enable') need(typeof item.active_high === 'boolean', 'output_enable needs active_high');
    if ((key === 'status_led' || key === 'fault_led') && 'device' in item) {
      need(extended && s3, `${key} on a device needs profile format 1.1 and an ESP32-S3`);
      need((item.type ?? 'gpio') === 'gpio' && !('gpio' in item), `${key} needs exactly one plain output`);
      claimChannel(item.device, item.channel, key);
      continue;
    }
    need(Number.isInteger(item.gpio) && item.gpio >= 0, `${key} needs a GPIO`);
    if (key === 'status_led') need(['gpio', 'neopixel'].includes(item.type ?? 'gpio'), 'The status LED must be a plain LED or a NeoPixel');
    checkPin(item.gpio, key, true);
    claimPin(item.gpio, key);
  }
  if ('servo_output_enable' in fixed) {
    const item = fixed.servo_output_enable;
    need(isObject(item) && Number.isInteger(item.gpio) && typeof item.active_high === 'boolean' && item.safe_demand === 0,
      'servo_output_enable needs gpio, active_high and safe_demand 0');
    checkPin(item.gpio, 'servo_output_enable', true);
    claimPin(item.gpio, 'servo_output_enable');
  }
  if ('supply_voltage' in fixed) {
    const item = fixed.supply_voltage;
    need(isObject(item) && Number.isInteger(item.gpio) && isNumber(item.divider, 1, 100), 'supply_voltage needs gpio and a divider from 1 to 100');
    need(fits('label' in item ? item.label : '', 31), 'The supply_voltage label must be at most 31 bytes long');
    if (item.reference_mv) need(isNumber(item.reference_mv, 1000, 5500), 'supply_voltage reference_mv must be 1000 to 5500');
    checkPin(item.gpio, 'supply_voltage');
    claimPin(item.gpio, 'supply_voltage');
  }
  for (const key of ['cluster_serial', 'mavlink']) {
    if (key in fixed) need(isObject(fixed[key]) && busKinds.get(fixed[key].bus) === 'uart', `${key} needs a UART bus`);
  }

  for (const port of ports) {
    const id = newId(port, 'A port');
    need(fits(port.label, 31, true), `Port ${id} needs a label of 1 to 31 bytes`);
    need(fits('connector' in port ? port.connector : '', 23), `The connector name of port ${id} is longer than 23 bytes`);
    need(fits('description' in port ? port.description : '', 79), `The description of port ${id} is longer than 79 bytes`);
    need(Array.isArray(port.modes) && port.modes.length > 0 && port.modes.length <= 4 && port.modes.every(isObject), `Port ${id} needs 1 to 4 modes`);
    const modeIds = new Set();
    const levels = new Map();
    for (const mode of port.modes) {
      need(isText(mode.id) && ID.test(mode.id) && !modeIds.has(mode.id), `Port ${id} has an invalid or repeated mode ID`);
      modeIds.add(mode.id);
      const where = `Port ${id}, mode ${mode.id}`;
      const { adapter } = mode;
      need(isText(adapter) && ID.test(adapter), `${where} has no valid adapter`);
      if (!ADAPTERS.has(adapter)) warnings.push(`${where} uses ${adapter}, which this version does not support.`);
      need(['none', 'up', 'down'].includes(mode.pull ?? 'none'), `${where}: pull must be none, up or down`);
      if ('active_high' in mode) need(typeof mode.active_high === 'boolean', `${where}: active_high must be true or false`);
      if ('reference_mv' in mode) need(isNumber(mode.reference_mv, 1000, 5500), `${where}: reference_mv must be 1000 to 5500`);
      if ('default' in mode) {
        const preset = mode.default;
        need(isObject(preset) && isText(preset.id) && preset.id.length <= 19 && ID.test(preset.id) && fits(preset.name, 23, true) &&
          fits(preset.role, 17, true) && fits(preset.purpose, 19, true), `${where} has an incomplete default`);
        need(ADAPTERS.has(adapter) && compatible(adapter, preset.purpose, preset.role), `${where}: the default does not fit ${adapter}`);
      }
      const endpoint = 'endpoint' in mode ? mode.endpoint : {};
      need(isObject(endpoint), `${where} has an invalid endpoint`);
      const output = adapter.endsWith('_output');
      if ('device' in mode) need(fitted.has(mode.device), `${where} names a device that does not exist`);
      if ('channel' in mode) need(Number.isInteger(mode.channel) && mode.channel >= 0, `${where} has an invalid channel`);
      if (adapter.startsWith('i2c_')) need('device' in mode && !('gpio' in endpoint), `${where} needs one fitted I2C device`);
      if ('pull_control' in mode) {
        const control = mode.pull_control;
        need(extended && s3, 'pull_control needs profile format 1.1 and an ESP32-S3');
        need(isObject(control) && typeof control.active_high === 'boolean', `${where} has an invalid pull control`);
        need(['pcnt_input', 'rc_pwm_input', 'pwm_duty_input', 'digital_input'].includes(adapter), `${where}: pull control needs a digital input`);
        claimChannel(control.device, control.channel, `pull control of ${id}`);
      }
      if ('gpio' in endpoint) {
        checkPin(endpoint.gpio, where, output);
        claimPin(endpoint.gpio, `port ${id}`, true);
      }
      if ('device' in mode) {
        const key = `${mode.device}:${mode.channel ?? 0}`;
        need(!channels.has(key) || channels.get(key) === id, `Device channel ${key} is used by both ${channels.get(key)} and ${id}`);
        channels.set(key, id);
      }
      if (output) {
        need(isNumber(mode.safe_demand, 0, 1), `${where} needs a safe_demand from 0 to 1`);
        if (Number.isInteger(endpoint.gpio) && !adapter.startsWith('i2c_')) {
          const high = mode.active_high ?? true;
          const level = adapter === 'pwm_output' || adapter === 'servo_output' ? !high : (mode.safe_demand >= 0.5) === high;
          need(!levels.has(endpoint.gpio) || levels.get(endpoint.gpio) === level, `The modes of port ${id} disagree about GPIO ${endpoint.gpio} at start`);
          levels.set(endpoint.gpio, level);
        }
      }
    }
  }

  const headers = profile.gpio_headers ?? [];
  need(Array.isArray(headers) && headers.length <= 12 && headers.every(Number.isInteger) && new Set(headers).size === headers.length, 'gpio_headers must list at most 12 different GPIOs');
  for (const pin of headers) {
    checkPin(pin, 'GPIO header');
    need((owners.get(pin) ?? 'port ').startsWith('port '), `GPIO header ${pin} is already used on the PCB`);
    need(!power?.inh_gpio.includes(pin), `GPIO header ${pin} drives the power stage`);
  }
  const notes = profile.gpio_header_notes ?? {};
  need(isObject(notes) && Object.entries(notes).every(([key, value]) => headers.map(String).includes(key) && fits(value, 63)), 'gpio_header_notes must describe a listed GPIO in at most 63 bytes');
  return warnings;
}

const sorted = value => (Array.isArray(value) ? value.map(sorted)
  : isObject(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value);

function crc32(data) {
  let crc = -1;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

// text: the content of the .otpcb.json file. Returns the bytes for the profile partition.
export function wrapProfile(text, pins, partitionSize) {
  let profile;
  try { profile = JSON.parse(text); } catch { throw new ProfileError('This file is not valid JSON'); }
  const warnings = checkProfile(profile, pins);
  const payload = new TextEncoder().encode(JSON.stringify(sorted(profile)) + '\n');
  need(payload.length <= MAX_PAYLOAD && payload.length + 32 <= partitionSize, 'The profile is too large for the board');
  const data = new Uint8Array(32 + payload.length);
  const header = new DataView(data.buffer);
  data.set([0x4f, 0x54, 0x50, 0x42, 1, 1, profile.format_version.major, profile.format_version.minor, TARGET_IDS[profile.target.chip], 1]);
  header.setUint16(10, 32, true);
  header.setUint32(12, payload.length, true);
  header.setUint32(16, crc32(payload), true);
  data.set(payload, 32);
  return { profile, warnings, data };
}
