const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const manager = read('src/hal/i2c/I2CDeviceManager.h');
const registry = read('src/system/ChannelRegistry.h');
const hardware = read('src/Hardware.h');
const main = read('src/main.cpp');
const web = read('src/system/web/WebServer.cpp');
const hwUi = read('data_src/hardware.html');
const calibration = read('data_src/calibration.html');
const logger = read('src/system/SessionLogger.cpp');
const rules = read('src/system/RulesEngine.h');
const cluster = read('src/system/TelemetryCatalog.cpp');
const mavlink = read('src/system/MavlinkService.cpp');
const pcnt = read('src/hal/sensors/PCNTRpmSensor.h');
const ds18 = read('src/hal/sensors/DS18B20TempSensor.h');

assert.match(pcnt, /max_glitch_ns\s*=\s*5000/);
assert.match(ds18, /_resolution\(10\)/);

assert.match(manager, /Tca9554=1,\s*Tla2528=2,\s*Nau7802=3/);
assert.match(manager, /index = 0; index < 17; \+\+index\) _scanAddress\(index\)/);
assert.match(manager, /if \(index < 8\) \{\s*const uint8_t address = 0x20 \+ index;\s*_record\(address, Tca9554, _readReg\(address, 0x03, status\)\)/);
assert.match(manager, /if \(index < 16\) \{\s*const uint8_t address = 0x10 \+ \(index - 8\);\s*_record\(address, Tla2528, _tlaReadReg\(address, 0x00, status\) && \(status & 0x80U\)\)/);
assert.match(manager, /_record\(0x2A, Nau7802, _readReg\(0x2A, 0x00, status\)\)/);
assert.match(manager, /_scanAddress\(_scanCursor\);\s*if \(\+\+_scanCursor >= 17\)/);
assert.match(manager, /_scanStep\(\)/);
assert.doesNotMatch(manager, /\bdelay\s*\(/);
assert.match(manager, /Wire\.setTimeOut\(5\)/);
assert.match(manager, /tick\(bool allowDiscovery/);
assert.match(manager, /TCA_HEARTBEAT_TICKS = 16/);
assert.match(manager, /_ensureTcaConfiguration\(c\.i2cAddress\)/);
assert.match(manager, /_tcaVerifiedTick\[index\][\s\S]*TCA_HEARTBEAT_TICKS/);
assert.match(manager, /direction != _tcaDirection\[index\].*polarity != 0/);
assert.match(manager, /latch != _tcaLatch\[index\]/);
assert.match(manager, /_parkAssignedRelayOutputs\(\);[\s\S]*_scan\(\)/);
assert.match(manager, /_writeReg\(address, 0x01, latch\) &&[\s\S]*_writeReg\(address, 0x03, direction\)/);
assert.match(manager, /if \(!ok\) \{[\s\S]*_markMissing\(address, Tca9554\)/);
assert.match(manager, /candidate\.driver >= ChannelRegistry::I2cDigital/);
assert.match(manager, /_serviceNauInit\(\)/);
assert.match(manager, /_nauPendingRegistryIndex/);
assert.match(manager, /raw > -8388352L && raw < 8388351L/);
assert.match(manager, /raw >= c\.minValue && raw <= c\.maxValue/);
assert.match(manager, /_valid\[registryIndex\]/);

assert.match(registry, /nauLoadCells > 2/);
assert.match(registry, /inputs\[i\]\.loadCellGain != nauGain/);
assert.match(registry, /c\.i2cAddress == 0x2A && c\.deviceChannel < 2/);

assert.match(hardware, /unavailableEngineI2cOutput/);
assert.match(hardware, /I2CDeviceManager::tick\(allowI2cDiscovery\)/);
assert.match(hardware, /driveBootSafeStates\(\)[\s\S]*I2CDeviceManager::begin/);
assert.match(hardware, /c\.driver == ChannelRegistry::I2cRelay\) continue/);
assert.match(main, /I2C_OUTPUT_LOST/);
assert.match(main, /START blocked: I2C output unavailable/);
assert.match(main, /Control command queue allocation failed/);
assert.match(web, /New I2C assignments can only use a device detected on the live bus/);

assert.match(hwUi, /Only devices responding on the live bus can be assigned/);
assert.match(hwUi, /NAU7802 I2C load cell/);
assert.match(hwUi, /NAU7802 I2C load cell.*not detected/s);
assert.doesNotMatch(hwUi, /Torque load cell \(NAU7802\)/);
assert.match(hwUi, /Remove device and assignments/);
assert.match(hwUi, /removeDisconnectedI2cDevice/);
assert.match(hwUi, /Native ESP GPIO is recommended/);
assert.match(calibration, /forceCalibrationMode/);
assert.match(calibration, /mode==='hx'\?'HX711':'NAU7802'/);
assert.match(calibration, /kind === 'thrust'.*\[1,9\]/);
assert.match(calibration, /known.*(force|load)/i);
assert.match(calibration, /state\.id\s*=\s*channel\.id/);
assert.match(calibration, /_capture:\{ecu_id:calibrationHardwareEcu,boot_count:boot\}/);
assert.match(web, /strcmp\(key, "hx711_zero"\)[\s\S]*?is<int32_t>\(\)/);
assert.match(web, /strcmp\(key, "hx711_scale"\)[\s\S]*?ChannelRegistry::hx711ScaleValid/);
assert.doesNotMatch(calibration, /kind === 'torque' \? 'torque_main' : 'thrust_main'/);

for (const [name, source, pattern] of [
  ['rules', rules, /case THRUST/],
  ['session logger', logger, /thrust_n/],
  ['named telemetry', cluster, /role,"thrust"\)\)return "N"/],
  ['MAVLink telemetry', mavlink, /TelemetryCatalog::sample/],
]) assert.match(source, pattern, `${name} is missing thrust integration`);

console.log('I2C/load-cell support audit passed.');
