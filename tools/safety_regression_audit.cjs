'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
// Keep structural source assertions independent of the contributor's checkout
// newline mode (Git may materialize CRLF on Windows).
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
const checks = [];

function expect(label, condition) {
  if (!condition) throw new Error(`Safety regression audit failed: ${label}`);
  checks.push(label);
}

const configSerialize = read('src/system/ConfigSerialize.cpp');
expect('full engine-file staging defers topology cleanup until the uploaded hardware is applied',
  configSerialize.includes('if (resolveRuleHandles) sanitizeForHardware();'));
const configHeader = read('src/system/Config.h');
expect('factory control defaults match the reviewed clean-board profile',
  configSerialize.includes('throttleRampUpMs = 1000; throttleRampDownMs = 2000;') &&
  configSerialize.includes('limpMaxThrottlePct = 75.0f; igniterOnStart = false;') &&
  configSerialize.includes('controllerSchema = 1;') &&
  configSerialize.includes('strlcpy(fuel.sourceId, "operator_throttle"') &&
  configSerialize.includes('strlcpy(fuel.targetId, "main_fuel"'));
const hardwareConfigCpp = read('src/system/HardwareConfig.cpp');
expect('built-in registry IDs only resolve installed cards with the matching configured purpose',
  hardwareConfigCpp.includes('if (c && c->installed && (!purpose || !strcmp(c->purpose, purpose))) return c;'));
expect('first boot initializes the complete settings profile before unified save',
  hardwareConfigCpp.includes('Config::resetToCompiledDefaults();') &&
  configHeader.includes('static void resetToCompiledDefaults();') &&
  configSerialize.includes('void Config::resetToCompiledDefaults()'));
expect('validated runtime restore carries its matching engine identity into the atomic save',
  configSerialize.includes('strlcpy(profileId, id, sizeof(profileId));'));
const configCpp = read('src/system/Config.cpp') + configSerialize;
expect('saved hardware removal disarms pressure and torque flags while preserving limits',
  ['disarmUnavailable(HardwareConfig::hasP1, p1TripEnabled);',
   'disarmUnavailable(HardwareConfig::hasP2, p2TripEnabled);',
   'disarmUnavailable(HardwareConfig::hasTorque, torqueTripEnabled);'].every(call => configCpp.includes(call)));
const configHtml = read('data_src/config.html');
const configRuntime = read('data_src/pages/config-runtime.js');
const hardware = read('src/Hardware.h');
const hwConfig = read('src/system/HardwareConfig.cpp') +
  read('src/system/HardwareConfigSerialize.cpp');
const main = read('src/main.cpp');
const nothrowNew = read('src/platform/esp32/NothrowNew.cpp');
const web = read('src/system/web/WebServer.cpp');
const engineFileStream = web.slice(web.indexOf('static AsyncWebServerResponse* _beginEngineFileRead('),
  web.indexOf('static bool _copyLittleFsFile('));
expect('Classic Settings and backups reject a generation change without holding a flash handle between chunks',
  web.includes('_beginEngineFileRead(req, sectionOffset, sectionLen, version)') &&
  web.includes('_beginEngineFileRead(req, 0, fileSize, version)') &&
  engineFileStream.indexOf('ConfigFileTransaction::readVersion() != version') < engineFileStream.indexOf('LittleFS.open(') &&
  engineFileStream.indexOf('ConfigFileTransaction::readVersion() != version || count != wanted') > engineFileStream.indexOf('source.read(') &&
  engineFileStream.includes('client->setRxTimeout(1)'));
const webApp = read('data_src/app.js');
const outputActivity = read('src/system/OutputActivity.h');
const configGate = read('src/system/ConfigApplyGate.h');
const pcnt = read('src/hal/sensors/PCNTRpmSensor.h');
const analog = read('src/hal/sensors/AnalogSensor.h');
const safety = read('src/engine/SafetyMonitor.h');
const rulesEngine = read('src/system/RulesEngine.h');
const engineData = read('src/engine/EngineData.h');
const engineDataCpp = read('src/engine/EngineData.cpp');
const sessionLogger = read('src/system/SessionLogger.cpp');
const clusterSerial = read('src/system/TelemetryCatalog.cpp');
const flightRecorder = read('src/system/FlightRecorder.cpp');
const governor = read('src/engine/controllers/PowerTurbineGovernor.h');
const feedback = read('src/system/FeedbackRequirements.h');
const channelRegistry = read('src/system/ChannelRegistry.h');
const piecewiseCalibration = read('src/hal/sensors/PiecewiseCalibration.h');
const adcThreshold = read('src/hal/AdcThreshold.h');
const i2cManager = read('src/hal/i2c/I2CDeviceManager.h');
const relayDemand = read('src/hal/actuators/RelayDemand.h');
const relayActuator = read('src/hal/actuators/RelayActuator.h');
const servoActuator = read('src/hal/actuators/ServoActuator.h');
const pcbProfileManager = read('src/system/pcb/PcbProfileManager.cpp');
const lossRecheck = read('src/hal/i2c/LossRecheck.h');
const ntc = read('src/hal/sensors/NTCSensor.h');
const sequenceHtml = read('data_src/sequence.html');
const sequenceRules = read('data_src/pages/sequence-editor.js');
const sequenceState = read('data_src/pages/sequence-state.js');
const sequenceActions = read('data_src/pages/sequence-actions.js');
const sequenceIgnition = read('src/engine/sequencer/SequenceIgnition.h');
const abIgnite = read('src/engine/sequencer/blocks/ABIgnite.h');
const hardwareHtml = read('data_src/hardware.html');
const hardwareCatalog = read('data_src/pages/hardware-registry-catalog.js');
const hardwareSave = read('data_src/pages/hardware-save.js');
const hardwareState = read('data_src/pages/hardware-state.js');
const hardwareRegistryView = read('data_src/pages/hardware-registry-view.js');
const hardwareRegistryActions = read('data_src/pages/hardware-registry-actions.js');
const configRender = read('data_src/pages/config-render.js');
const registryFaultSafeEditor = hardwareHtml.match(
  /function registryFaultSafeEditor[\s\S]*?function registryPwmTimingEditor/
)?.[0] || '';
const customControllerRenderer = configRender.match(
  /function renderSimpleControls[\s\S]*?\/\/ ── Render form/
)?.[0] || '';
const calibrationHtml = read('data_src/calibration.html');
const sequenceEngine = read('src/engine/sequencer/SequenceEngine.h');
const toolsHtml = read('data_src/tools.html');
const logHtml = read('data_src/log.html');
const capabilities = read('src/system/HardwareCapabilities.h');
const cooldown = read('src/engine/sequencer/blocks/CooldownSpin.h');
const finalStop = read('src/engine/sequencer/blocks/FinalStop.h');
const starterSpin = read('src/engine/sequencer/blocks/StarterSpin.h');
const pulsedStarter = read('src/engine/sequencer/PulsedStarterAssist.h');
const throttleSlew = read('src/engine/controllers/ThrottleSlew.h');
const dynamicIdle = read('src/engine/controllers/DynamicIdle.h');
const tempConfirm = read('src/engine/sequencer/blocks/TempConfirm.h');
const abFlameConfirm = read('src/engine/sequencer/blocks/ABFlameConfirm.h');
const abStabilize = read('src/engine/sequencer/blocks/ABStabilize.h');
const version = read('src/system/version.h');
const changelog = read('CHANGELOG.md');
const phase2Hil = read('dev/bench/campaign/phase2_safety_hil.py');
const commandQueue = read('src/system/CommandQueue.h');
const platformio = read('platformio.ini');
const buildPatches = read('tools/pio_s3_dynconfig.py');
const setupMain = read('tools/setup_tool/main.go');

const commandEnumBody = commandQueue.match(
  /enum class OTCommand[^{]*\{([\s\S]*?)\};/
)?.[1] || '';
const commandNames = [...commandEnumBody.matchAll(
  /^\s*([A-Z][A-Z0-9_]*)\s*,/gm
)].map(match => match[1]);
const commandHandlerBody = main.slice(
  main.indexOf('static void handleCommand'),
  main.indexOf('static constexpr unsigned long SWITCH_DEBOUNCE_MS')
);
expect('every queued command has an explicit core handler',
  commandNames.length > 0 &&
  commandNames.every(name => commandHandlerBody.includes(`case OTCommand::${name}`)));

expect('repository PlatformIO launcher avoids the broken global shim',
  fs.existsSync(path.join(root, 'tools/pio.cmd')));
expect('priority-ten AsyncTCP work is pinned away from the engine-control core',
  platformio.includes('-DCONFIG_ASYNC_TCP_RUNNING_CORE=0'));
expect('nothrow allocation returns null instead of aborting a heap-starved network task',
  nothrowNew.includes('operator new(std::size_t size, const std::nothrow_t&) noexcept') &&
  nothrowNew.includes('operator new[](std::size_t size, const std::nothrow_t&) noexcept') &&
  (nothrowNew.match(/std::malloc\(size \? size : 1\)/g) || []).length === 2);
expect('settings candidates release the merged JSON tree before opening LittleFS',
  configSerialize.includes('serializeJson(doc, scratch, scratchLen)') &&
  configSerialize.indexOf('serializeJson(doc, scratch, scratchLen)') <
    configSerialize.indexOf('doc.clear();') &&
  configSerialize.indexOf('doc.clear();') <
    configSerialize.indexOf('_saveSettingsJson(persistedCandidate, required, false, stageForRuntime)'));
expect('full engine restore atomically writes the uploaded runtime hardware instead of recopying the old file',
  web.includes('Config::save(true)') &&
  configCpp.includes('if (!writeRuntimeHardware && hadSourceConfig && ok)') &&
  configCpp.includes('if (hadSourceConfig && !writeRuntimeHardware)'));
expect('PCNT failures are recoverable',
  !pcnt.includes('ESP_ERROR_CHECK') && pcnt.includes('feedback disabled without reboot'));
expect('analog filters use four samples', analog.includes('RollingAvg<4> _avg'));
expect('native, registry, I2C, and PCB-profile relays share nonzero and polarity semantics',
  relayDemand.includes('return demand > 0.0f') &&
  relayActuator.includes('RelayDemand::requested(value)') &&
  hardware.includes('RelayDemand::physicalLevel(demand, c.inverted)') &&
  i2cManager.includes('RelayDemand::physicalLevel(demand, c.inverted)') &&
  pcbProfileManager.includes('RelayDemand::physicalLevel(first.safeDemand, !first.activeHigh)'));
expect('relay propeller pitch remains an explicit midpoint two-position command',
  hardware.includes('RelayDemand::binary(RelayDemand::midpoint(demand))') &&
  hardware.includes('RelayDemand::binary(RelayDemand::midpoint(ed.propPitchDemand))'));
expect('oil-pressure mapping is explicit',
  !hwConfig.includes('"oil_pressure_main", "pressure"'));
expect('legacy oil loop binds explicit oil-pressure purpose',
  hwConfig.includes('strcmp(candidate.purpose, "oil_pressure")') &&
  hwConfig.includes('if (matches != 1) pressure = nullptr') &&
  !hwConfig.includes('strcmp(candidate.role, "pressure")'));
expect('battery mapping is explicit',
  !hwConfig.includes('"battery_voltage", "voltage"'));
expect('all operational N2 paths follow the fitted sensor rather than the retired master flag',
  hwConfig.includes('case 6:  return HardwareConfig::hasN2Rpm;') &&
  rulesEngine.includes('case N2_RPM:          return HardwareConfig::hasN2Rpm && ed.n2Healthy;') &&
  web.includes('doc["has_n2"]                = HardwareConfig::hasN2Rpm;') &&
  !flightRecorder.includes('hasTwoShaft &&'));
expect('OTA and START share the canonical output-demand scan',
  (web.match(/OutputActivity::anyPhysicalDemand/g) || []).length >= 2 &&
  web.includes('OutputActivity::anyPhysicalDemand(false)') &&
  web.includes('OutputActivity::anyPhysicalDemand(true)'));
expect('configuration writes and START share an atomic gate',
  web.includes('ConfigApplyGate::tryBeginWebWrite') &&
  web.includes('Config::persistJsonCandidateReleasing') &&
  web.includes('ConfigApplyGate::publishCandidate') &&
  main.includes('ConfigApplyGate::tryBeginStartTransition') &&
  main.includes('ConfigApplyGate::tryBeginCoreApply') &&
  main.includes('ConfigApplyGate::takeCandidate'));
expect('config PATCH acknowledgement follows the exact ECU-core generation',
  configGate.includes('completeCoreApply') && configGate.includes('_completedGeneration') &&
  web.includes('_awaitConfigApply') && main.includes('ConfigApplyGate::completeCoreApply'));
expect('STOP cancels every temporary output in standby and fault',
  main.includes('else if (standbyLike)') &&
  main.includes('cancelTemporaryOutputOwners();') &&
  main.includes('STOP: temporary outputs cancelled'));
expect('tool output preflight reports active or unavailable STOP input',
  web.includes('const bool energizing = _mayEnergizeOutput(pkt);') &&
  web.includes('energizing && ed.stopSwitchActive') &&
  web.includes('energizing && ed.stopSwitchConfigured && !ed.stopSwitchHealthy') &&
  webApp.includes('out.stop_switch_configured = bit(frame.h, 0)') &&
  webApp.includes('out.stop_switch_healthy = bit(frame.h, 1)'));
expect('live governor tuning cannot transfer between fuel and pitch authority',
  web.includes('_runtimeGovernorAuthorityPreserved') &&
  web.includes('Pitch Gain cannot cross zero while running'));
expect('registry oil pressure takes precedence over the legacy ADC adapter',
  hardware.indexOf('if (oilPressAnalog >= 0)') < hardware.indexOf('g_sensorOilPress.update()') &&
  hardware.includes('ed.oilPressureRaw = ed.registryInputRaw[oilPressAnalog]'));
expect('physical calibration and bounded command curves share the local and I2C calibration helpers',
  piecewiseCalibration.includes('MAX_POINTS = 6') &&
  piecewiseCalibration.includes('raw[i] <= raw[i - 1]') &&
  piecewiseCalibration.includes('direction != stepDirection') &&
  channelRegistry.includes('calibration_points') &&
  hardware.includes('PiecewiseCalibration::apply(rawCounts') &&
  i2cManager.includes('PiecewiseCalibration::apply((float)raw'));
expect('calibration telemetry follows the selected registry input',
  hardware.includes('ed.fuelPressRaw = ed.registryInputRaw[fuelPressAnalog]') &&
  hardware.includes('ed.p1Raw = ed.registryInputRaw[p1Analog]') &&
  hardware.includes('ed.p2Raw = ed.registryInputRaw[p2Analog]') &&
  hardware.includes('ed.fuelFlowRaw = ed.registryInputRaw[fuelFlowAnalog]') &&
  hardware.includes('ed.battVoltageRaw = ed.registryInputRaw[battAnalog]') &&
  web.includes('doc["p1_raw"]                = ed.p1Raw'));
expect('starting and ignition I2C loss is noncritical after pre-start readiness',
  hardware.includes('i2cOutputRequiresRunningFault') &&
  hardware.includes('strcmp(p, "starter")') && hardware.includes('strcmp(p, "igniter")') &&
  main.includes('unavailableRunningCriticalI2cOutput()') &&
  main.includes('unavailableEngineI2cOutput()'));
expect('binary oil pumps use the same enum and endpoint semantics outside RUNNING',
  hardware.includes('g_blkCooldownSpin.oilPumpBinary = hw.hasOilPump && hw.oilPumpType == 2') &&
  main.includes('ChannelRegistry::driverIsOnOffOutput(selected->driver)') &&
  main.includes('loopPct = 100.0f') && main.includes('loopPct = 0.0f') &&
  main.includes('RulesEngine::applyActuatorDemand((uint8_t)selectedActuator'));
expect('TLA threshold switches and torque use valid firmware contracts',
  channelRegistry.includes('oneOf(Digital, Analog, I2cDigital, I2cAnalog)') &&
  channelRegistry.includes('oneOf(Analog, I2cAnalog, I2cLoadCell)') &&
  hwConfig.includes('torque->driver == ChannelRegistry::I2cAnalog') &&
  hardwareCatalog.includes("value:'torque'") && hardwareCatalog.includes('drivers:[1,2,9,10]'));
expect('native ADC and TLA ADC switches share threshold, hysteresis and polarity semantics',
  hardware.includes('g_registryAnalogSwitchState') &&
  hardware.includes('AdcThreshold::update((uint16_t)raw, c.digitalThresholdRaw') &&
  hardware.includes('AdcThreshold::logicalValue(state, c.activeHigh)') &&
  channelRegistry.includes('isSwitchCondition(c)') &&
  hardwareCatalog.includes("drivers:[0,1,8,9]") &&
  calibrationHtml.includes('Capture inactive') && calibrationHtml.includes('Capture active'));
expect('immutable registry routing is classified once instead of rescanned in control loops',
  hardware.includes('struct RegistryInputPlan') &&
  hardware.includes('buildRegistryInputPlan();') &&
  hardware.includes('struct RegistryOutputPlan') &&
  hardware.includes('g_registryOutputMeta[i] = kind | flags') &&
  hardware.includes('const int8_t registryThrottle = g_registryInputPlan.throttle') &&
  !hardware.includes('const int8_t registryThrottle = registryPurposeInputIndex'));
expect('telemetry snapshots avoid long interrupt-disabled copies and publish at a bounded display rate',
  engineData.includes('publishSnapshot(uint32_t nowMs, bool force = false)') &&
  engineDataCpp.includes('SNAPSHOT_PERIOD_MS = 50') &&
  engineDataCpp.includes('__atomic_fetch_add(&g_snapshotSequence, 1U, __ATOMIC_ACQ_REL)') &&
  engineDataCpp.includes('if (before == after) return after >> 1') &&
  !engineDataCpp.includes('portENTER_CRITICAL'));
expect('auxiliary output-current ADC acquisition is bounded without slowing protection evaluation',
  hardware.includes('nowMs - g_registryOutputCurrentLastMs >= 10UL') &&
  hardware.includes('c.currentPin >= 0 && sampleAuxCurrent') &&
  safety.includes('ed.registryOutputCurrentAmps[i] > c.currentMaxAmps'));
expect('ADC threshold conditions are transport-neutral and preserve odd total deadbands',
  adcThreshold.includes('const int upperBand = hysteresis - lowerBand') &&
  hardware.includes('AdcThreshold::update') && i2cManager.includes('AdcThreshold::update') &&
  !hardware.includes('I2CThreshold::'));
expect('flame threshold advisories follow active polarity and include the zero-count extreme',
  calibrationHtml.includes('function flameThresholdAdvisory(thr, activeHigh = true)') &&
  calibrationHtml.includes("if (thr < 100) return activeHigh") &&
  calibrationHtml.includes('very high for active-below detection'));
expect('I2C device addresses match the supported chip families',
  channelRegistry.includes('c.i2cAddress >= 0x20 && c.i2cAddress <= 0x27') &&
  channelRegistry.includes('c.i2cAddress >= 0x10 && c.i2cAddress <= 0x17') &&
  channelRegistry.includes('c.i2cAddress == 0x2A') &&
  hardwareRegistryView.includes('Choose a compatible detected I2C device'));
expect('successful I2C input and output transactions fully reset the 500 ms loss window',
  i2cManager.includes('_writeTcaLevel(c.i2cAddress, c.deviceChannel, RelayDemand::physicalLevel(demand, c.inverted))') &&
  /if \(ok\) \{\s*latch = nextLatch;[^}]*_record\(address, Tca9554, true\)/.test(i2cManager) &&
  i2cManager.includes('_record(c.i2cAddress, _typeForDriver(c.driver), true)') &&
  !i2cManager.includes('if (d) { d->present = true; d->lastSeenMs = _sampleMs[i]; }'));
expect('relay-style igniters expose and retain only simple on-off behavior',
  hwConfig.includes('if (!igniterPwm) igniterCoil = false') &&
  channelRegistry.includes('c.driver == Relay || c.driver == I2cRelay') &&
  hardwareCatalog.includes('const mode = simpleOnly ? 0 : Number(c.ignition_mode || 0)') &&
  hardwareCatalog.includes("simpleOnly ? '' : `<option value=\"1\"") &&
  hardwareSave.includes('c.ignition_mode = 0') &&
  hardwareSave.includes('Simple on/off (relay capability)'));
expect('wet-glow pilot fuel remains a dedicated nested GPIO independent of registry Pilot Fuel',
  !hwConfig.includes('The registry card is the sole wet-glow fuel endpoint') &&
  hwConfig.includes('const bool glowFitted = enabled(glow) || glowOutput;') &&
  hwConfig.includes('if (wetGlow && !addPin(glow["fuel_pin"] | -1))') &&
  hardwareSave.includes("requirePin(cfg.actuators.glow_plug, 'fuel_pin', 'Wet Glow Fuel')"));
expect('native pre-start safety inputs use their asserted physical level',
  main.includes('START blocked by DI ch%d') &&
  main.includes('channel.activeModes & (1u << (int)SysMode::STARTUP)') &&
  main.includes('digitalRead(channel.pin)'));
expect('a failed fitted throttle input cannot fall back to an engine-owned AB request',
  main.includes('} else if (hw.hasThrottleInput) {') &&
  main.includes('fallback is intentional only when no') &&
  main.includes('physical operator-throttle source is fitted'));
expect('START readiness is consumer-aware on both command paths',
  feedback.includes('requiredStartFailureMask') &&
  main.includes('FeedbackRequirements::requiredStartFailureMask') &&
  web.includes('FeedbackRequirements::eligibleStartOverride'));
expect('only one failed input can be overridden and reduced power stays latched',
  feedback.includes('if (failed & (failed - 1UL)) return NONE;') &&
  feedback.includes('bypassUnhealthyStartupCheck') &&
  !feedback.includes('startupConsumes(failed)') &&
  web.includes('packet.iParam = req->arg("feedback").toInt()') &&
  main.includes('!overrideSensor || overrideSensor != (uint32_t)pkt.iParam') &&
  main.includes('ed.limpOverrideSensor = limited ? overrideSensor') &&
  main.includes('ed.automaticLimpLatched = limited') &&
  !engineData.includes('limpFailureMask') &&
  !safety.includes('limpFailureMask') &&
  !safety.includes('_trigger("MULTIPLE_SENSOR_FAILURE")') &&
  web.includes('Afterburner is disabled while reduced-power mode is active'));
expect('reduced-power startup bypasses only its unavailable feedback while retaining timed actuator behavior',
  !tempConfirm.includes('bypassUnhealthyStartupCheck') &&
  !read('src/engine/sequencer/blocks/FlameConfirm.h').includes('bypassUnhealthyStartupCheck') &&
  tempConfirm.includes('startupWaitTimeout(') &&
  starterSpin.includes('timed crank completed without N1 feedback') &&
  read('src/engine/sequencer/blocks/Spool.h').includes('timed spool completed without N1 feedback') &&
  !read('src/engine/sequencer/blocks/SafetyHold.h').includes('bypassUnhealthyStartupCheck') &&
  read('src/engine/sequencer/blocks/OilPrime.h').includes('[REDUCED POWER]'));
expect('automatic limp cannot be cleared by manual controls during a run',
  engineData.includes('manualLimpRequested') &&
  engineData.includes('automaticLimpLatched') &&
  main.includes('ed.limpMode = ed.manualLimpRequested || ed.automaticLimpLatched') &&
  safety.includes('ed.automaticLimpLatched = true'));
expect('an unavailable registry reduced-power switch cannot silently remove its active fuel cap',
  main.includes('manualLimpInputUnavailable |= !healthy') &&
  main.includes('else if (!manualLimpInputUnavailable) ed.manualLimpRequested = false') &&
  !main.includes('registryPrevious[ChannelRegistry::MAX_INPUT_CHANNELS]'));
expect('bound RC throttle and idle inputs each have only the failsafe-aware interrupt owner',
  hardware.includes('registryInputBoundTo(c, "operator_throttle")') &&
  hardware.includes('registryInputBoundTo(c, "operator_idle")') &&
  hardware.includes('registryPurposeInputIndex("idle", "operator_idle")') &&
  channelRegistry.includes('!strcmp(b.key, "operator_idle")') &&
  hwConfig.includes('addDefaultBinding("operator_idle", "operator_idle"'));
expect('registry validation rejects ambiguous duplicate binding keys',
  channelRegistry.includes('if (!strcmp(bindings[i].key, bindings[j].key))') &&
  channelRegistry.includes('"Binding %s is assigned more than once"'));
expect('pulse fuel-flow cards expose only calibration consumed by the PCNT path',
  hardwareCatalog.includes("Number(c.driver) === 2 && purpose === 'fuel_flow'") &&
  hardwareCatalog.includes('No separate hidden flow range is applied'));
expect('AB flame health loss clears the polarity-aware hysteresis latch',
  hardware.includes('filter.reset();g_registryAnalogSwitchState[i]=!c.activeHigh;continue;') &&
  hardware.includes('ed.abFlameOn=ed.abFlameHealthy && ed.abFlameValue>=.5f;'));
expect('canonical AB flame threshold is authoritative across calibration, telemetry, and runtime',
  !hwConfig.includes('abFlameThreshold') &&
  !hardware.includes('g_sensorAbFlame') &&
  calibrationHtml.includes("registryCalibrationPatch('ab_flame', {") &&
  calibrationHtml.includes('digital_threshold_raw: thr, digital_hysteresis_raw: hysteresis') &&
  web.includes('doc["ab_flame_raw"]          = ed.abFlameRaw') &&
  web.includes('ChannelRegistry::isAdcThresholdCondition(input)') &&
  hardwareCatalog.includes("['flame','ab_flame'].includes(purpose)") &&
  hardwareCatalog.includes('Open flame calibration'));
expect('digital AB flame calibration hides the irrelevant analog threshold workflow',
  calibrationHtml.includes("![0,8].includes(Number(registryAbFlame.driver))") &&
  calibrationHtml.includes('Digital AB flame input uses its direct On/Off state'));
expect('limp and governor feedback failure command coarse pitch',
  hardware.includes('ed.limpMode && hw.hasPropPitch') &&
  governor.includes('_pitchCurrent + maxStep'));
expect('transient feedback faults freeze fuel before latching reduced power',
  throttleSlew.includes('FeedbackRequirements::n1ForProtectionOrControl() && !ed.n1Healthy') &&
  safety.includes('FEEDBACK_LOSS_CONFIRM_MS = 500') &&
  safety.includes('_confirmed(feedbackBlind') &&
  !governor.includes('ed.limpMode = true'));
expect('current-trip feedback loss follows canonical demand for every physical output',
  safety.includes('#include "../system/OutputActivity.h"') &&
  safety.includes('OutputActivity::hasPhysicalEndpoint(c)') &&
  safety.includes('OutputActivity::logicalDemand(c, i, ed)') &&
  !safety.includes('!reg.ownsCoreOutput(c) && RelayDemand::requested(ed.registryOutputDemand[i])') &&
  !safety.includes('HardwareConfig::hasOilPumpCurrentSensor && HardwareConfig::oilPumpCurrentMaxAmps'));
expect('fuel response protection follows fitted main-fuel hardware',
  hardware.includes('if (hw.hasThrottle)') &&
  main.includes('HardwareConfig::hasThrottle') &&
  feedback.includes('HardwareConfig::hasThrottle') &&
  !hwConfig.includes('throttle_slew') &&
  !hardware.includes('hasThrottleSlew') &&
  !main.includes('hasThrottleSlew'));
expect('fault shutdown commands coarse pitch',
  main.includes('ed.propPitchDemand = 1.0f') &&
  hardware.includes('if (HardwareConfig::hasPropPitch) ed.propPitchDemand = 1.0f'));
expect('surge detection consumes only fresh shaft samples',
  safety.includes('ed.n1SampleSeq != _lastSurgeN1SampleSeq'));
expect('pressure and torque hard trips require healthy feedback',
  safety.includes('HardwareConfig::hasP1 && ed.p1Healthy') &&
  safety.includes('HardwareConfig::hasP2 && ed.p2Healthy') &&
  safety.includes('HardwareConfig::hasTorque && ed.torqueHealthy'));
expect('startup temperature confirmation counts only new sensor samples',
  tempConfirm.includes('sampleSeq != _lastSampleSeq') &&
  tempConfirm.includes('_lastSampleSeq = sampleSeq'));
expect('pressure idle discards stale rate history when feedback is lost',
  dynamicIdle.includes('if (!installed || !healthy)') &&
  dynamicIdle.includes('_feedbackSeenSeq = _feedbackLastMs = 0'));
expect('secondary oil loops honor the configured feedback-loss delay',
  hardware.includes('g_registryOilLoopFailArmed') &&
  hardware.includes('Config::oilFailsafeDelayMs'));
expect('cooldown pressure control is loop-rate independent',
  cooldown.includes('dt * 400.0f'));
expect('generic overcurrent protection is timed',
  safety.includes('_registryOvercurrentSinceMs') && safety.includes('OUTPUT_OVERCURRENT'));
expect('oil-flow faults warn by default and require explicit shutdown opt-in',
  configCpp.includes('shutdownOnOilUnderflow = false') &&
  safety.includes('Config::shutdownOnOilUnderflow') &&
  safety.includes('_trigger("OIL_FLOW_LOW")') &&
  configHtml.includes('Shutdown on Confirmed Low Oil Flow'));
expect('main and scavenge pumps have independent flow feedback purposes',
  channelRegistry.includes('"oil_flow"') &&
  channelRegistry.includes('"scavenge_flow"') &&
  channelRegistry.includes('hasFlowMonitor') &&
  safety.includes('c.minimumFlow'));
expect('repeatable general typed sensors remain first-class registry inputs',
  ['general_temperature','general_pressure','general_flow','general_current',
   'general_voltage','general_torque','general_thrust'].every(purpose =>
    channelRegistry.includes(`"${purpose}"`)) &&
  hardwareHtml.includes('General temperature') &&
  hardwareHtml.includes('General pressure') &&
  hardwareHtml.includes('General flow') &&
  hardwareHtml.includes('General current'));
expect('independent direct HX711 inputs support both torque and thrust',
  hardwareCatalog.includes("'torque','general_torque','thrust','general_thrust'") &&
  hardwareCatalog.includes("? 'N' : 'Nm'") &&
  channelRegistry.includes('!strcmp(c.role, "torque") || !strcmp(c.role, "thrust")') &&
  channelRegistry.includes('At most two direct HX711 load-cell inputs are supported') &&
  hardware.includes('MAX_REGISTRY_HX711 = 2') &&
  hardware.includes('g_registryHx711Slot'));
expect('glow output owns sequence behavior and exposes its compound wet-glow hardware',
  main.includes('const float demand = on ? 1.0f : 0.0f') &&
  hardware.includes('simpleIgnitionPhysicalDemand(output, glowDemand, millis()') &&
  hardware.includes('WetGlowControl::fuelDemand(ed.glowTestSelection,') &&
  hardware.includes('WetGlowControl::sequenceFuelDemand(mode,') &&
  read('src/hal/actuators/WetGlowControl.h').includes('uint32_t(now - since) >= delayMs') &&
  hardwareCatalog.includes('Glow-plug type and ignition behavior') &&
  hardwareCatalog.includes('Wet-glow pilot fuel') &&
  hardwareCatalog.includes('Pilot-fuel GPIO') &&
  !configHtml.includes('Shared preheat profile used by Glow Preheat sequence blocks'));
expect('windmilling oil protection is explicit opt-in and cannot drive a pump while disabled',
  configCpp.includes('standbyOilEnabled   = false') &&
  main.includes('!Config::standbyOilEnabled || !selectedUsable') &&
  configHtml.includes('Enable Windmilling Oil Protection'));
const standbyOil = main.slice(main.indexOf('static void checkStandbyOilFeed() {'),
  main.indexOf('// ── General-purpose DI channel polling'));
expect('standby pressure regulation can reduce a registry oil-pump command',
  standbyOil.includes('pressure > ed.oilTargetBar + deadband) loopPct = 0.0f') &&
  standbyOil.includes('demandPct = max(demandPct, _manualOilPct)') &&
  !standbyOil.includes('ed.registryOutputDemand[selectedIndex]'));
expect('untrusted hardware cannot receive windmilling or queued web-tool demands',
  standbyOil.includes('const bool trustedConfiguration = Config::profileMatch && !ed.configLocked;') &&
  standbyOil.indexOf('if (!trustedConfiguration)') < standbyOil.indexOf('const char* selectedId') &&
  standbyOil.includes('if (trustedConfiguration && _standbyOilActuator == RulesEngine::OIL_PUMP)') &&
  standbyOil.includes('RulesEngine::applyProtectedActuatorDemand((uint8_t)_standbyOilActuator, 0.0f)') &&
  main.includes('RulesEngine::releaseOwnedTargets(Config::profileMatch && !EngineData::instance().configLocked);') &&
  web.includes('if (energizing && (!Config::profileMatch || ed.configLocked || ed.configStorageFault))') &&
  web.includes('Cannot energize tools until the ECU configuration is repaired.'));
expect('scavenge flow remains observable during shutdown without retriggering shutdown',
  safety.includes('m == SysMode::SHUTDOWN) _checkOilFlow') &&
  safety.includes('(mode == SysMode::STARTUP || mode == SysMode::RUNNING)'));
expect('electric drain valve is available to sequences and dynamic output rules',
  channelRegistry.includes('"drain_valve"') &&
  main.includes('"DrainValveOpen"') &&
  main.includes('"DrainValveClose"') &&
  hardwareHtml.includes('Electric drain valve') &&
  sequenceHtml.includes('DrainValveOpen'));
expect('all safety dwell confirmations reset across inactive and bypassed monitoring',
  (safety.match(/_resetDwellConfirmations\(/g) || []).length >= 4 &&
  safety.includes('memset(_registryOvercurrentSinceMs'));
expect('general safety scan is capped at 250 ms in firmware and UI',
  configCpp.includes('validInt(sf["check_interval_ms"], 10, 250)') &&
  configHtml.includes("path:['safety','check_interval_ms']") && configHtml.includes('max:250'));
expect('temperature safety defaults separate pre-start, startup, and flameout behavior',
  configCpp.includes('flameoutEgtBelowC          = 300.0f') &&
  configCpp.includes('flameoutEgtFallRateCPerSec = 50.0f') &&
  configCpp.includes('preStartEgtLimitC           = 150.0f') &&
  configCpp.includes('startupEgtLimitC            = 0.0f') &&
  configCpp.includes('standbyOilRpmLimit  = 1000.0f') &&
  configCpp.includes('prevHotStart') &&
  configCpp.includes('autofill:pre_start_egt_limit_c'));
expect('gradual limiters share the physical fuel floor but tune each feedback response independently',
  throttleSlew.includes('(unrestrictedTarget - floor) * over * sourceStrength') &&
  throttleSlew.includes('n1LookaheadMs') && throttleSlew.includes('egtLookaheadMs') &&
  !throttleSlew.includes('float authority') &&
  configHtml.includes('N1 Fuel-Limiting Mode') && configHtml.includes('Temperature Fuel-Limiting Mode') &&
  configHtml.includes('Simple — measured value') && configHtml.includes('Predictive — measured value and rate of change') &&
  !configHtml.includes('N1 Reduction Method'));
expect('afterburner EGT confirmation enforces its configured rise window',
  abFlameConfirm.includes('totRiseWindowMs > 0') &&
  abFlameConfirm.includes('fuelElapsed >= static_cast<uint32_t>(totRiseWindowMs)') &&
  abFlameConfirm.includes('withinRiseWindow && rise >= totRiseDegC') &&
  abFlameConfirm.includes('EGT DID NOT RISE IN AB WINDOW'));
expect('afterburner fuel starts the confirmation deadline at the actuator boundary',
  main.includes('AB FUEL CONFIRMATION TIMEOUT - RELEASE CONTROL TO RETRY') &&
  main.includes('OutputActivity::logicalDemand(channel, i, ed)') &&
  main.indexOf('checkABLightupFuel();') < main.lastIndexOf('Hardware::updateActuators(') &&
  abFlameConfirm.includes('static_cast<int32_t>(sampleMs - ed.abFirstFuelMs) <= 0') &&
  abFlameConfirm.includes('sampleMs - _firstOnSampleMs >= 100U'));
expect('running afterburner flame loss has an AB-only configurable delay',
  configCpp.includes('abFlameLossDelayMs         = 1000') &&
  main.includes('Config::abFlameLossDelayMs') &&
  main.includes('if (ed.mode != SysMode::RUNNING || ed.abMode != ABMode::Running)') &&
  main.includes('shutting down afterburner only') &&
  configHtml.includes('Running Flame-Loss Delay'));
expect('custom afterburner ignition requires explicit confirmation',
  main.includes('Add the afterburner flame check, then choose sensor, EGT rise or timed under Afterburner.') &&
  main.includes('[AB] Ignition sequence rejected: %s'));
expect('afterburner checks confirmed feedback through every remaining light-up card',
  main.includes('checkABLightupFeedback();\n    g_abSequencer.tick();') &&
  main.includes('faultABLightup(g_abSequencer.currentBlockName(), reason)') &&
  main.includes('AB FLAME LOST DURING LIGHT-UP') &&
  main.includes('EGT INPUT LOST DURING AB LIGHT-UP') &&
  !abStabilize.includes('abMode ='));
expect('automatic afterburner requires a healthy release after an asserted or missing trigger',
  main.includes('requestThreshold <= 0.0f ? requestValue > 0.0f :') &&
  main.includes('if (!requestValid) _abReleaseRequired = true;') &&
  main.includes('else if (!rawRequest && !requestAsserted) _abReleaseRequired = false;') &&
  main.includes('const bool triggerRisingEdge = eligibleRequest && !_abReleaseRequired;') &&
  main.indexOf('if (requestAsserted) _abReleaseRequired = true;') < main.indexOf('case ABMode::Off:'));
expect('pre-start temperature is checked before STARTUP and startup has its own hard limit',
  main.includes('START blocked: selected EGT above pre-start limit') &&
  main.indexOf('START blocked: selected EGT above pre-start limit') < main.indexOf('ed.mode = SysMode::STARTUP') &&
  safety.includes('m==SysMode::STARTUP && Config::startupEgtGuardEnabled') && safety.includes('!startupGuard && HardwareConfig::safetyOvertemp') && safety.includes('STARTUP_TEMP_DWELL') &&
  !safety.includes('TOT_RISE'));
expect('EGT flameout requires low-and-falling or independently rapid cooling',
  safety.includes('egt <= flameoutEgtBelowC && ed.totRiseRate < 0.0f') &&
  safety.includes('ed.totRiseRate <= -flameoutEgtFallRateCPerSec'));
expect('automatic relight has explicit nonzero firing and recovery speeds',
  /validNumberFields\(rl, 1\.0f, 1000000000\.0f, \{\s*"min_rpm", "confirm_rpm"\s*\}/.test(configCpp) &&
  main.includes('const float minimumRelightRpm = Config::effectiveRelightMinRpm()') &&
  main.includes('ed.n1Rpm >= minimumRelightRpm') &&
  main.includes('if (airflowValid && relightConfirmed(ed, relightLimitMs))') &&
  safety.includes('ed.n1Rpm >= Config::effectiveRelightMinRpm()') &&
  configCpp.includes('return fmaxf(relightMinRpm, minRpm)') &&
  !main.includes('Config::minRpm * 1.05f'));
expect('event log routes preserve specific downloads and reject malformed display records',
  web.indexOf('_server.on("/api/log/raw"') < web.indexOf('_server.on("/api/log",') &&
  web.indexOf('_server.on("/api/log/csv"') < web.indexOf('_server.on("/api/log",') &&
  read('src/system/RecentEventLog.h').includes("line[n-1]==','") &&
  read('src/system/RecentEventLog.h').includes("line[n-1]=='}'") &&
  (web.match(/RecentEventLog::seekTail\(f,/g) || []).length === 2 &&
  (web.match(/if \(!_gateLogRead\(req\)\) return;/g) || []).length === 3 &&
  web.includes('Another log view or download is in progress; retry shortly'));
expect('PCB ADC switch availability uses the supported analogue device driver',
  web.includes('!strcmp(adapter, "i2c_adc_input") || !strcmp(adapter, "i2c_adc_digital_input")) driver = ChannelRegistry::I2cAnalog'));
expect('updater readiness excludes pending restart and configuration application',
  web.includes('!_hwRebootPending && !ConfigApplyGate::busy()'));
expect('empty raw event logs use an opened file without compressed fallback',
  web.includes('File log = LittleFS.open(FlightRecorder::PATH, "r")') &&
  web.includes('log, String(FlightRecorder::PATH), "application/x-ndjson"') &&
  web.includes('Event log could not be opened; retry the download'));
expect('windmilling oil setup warns when it cannot activate or command oil',
  configHtml.includes('windmilling oil protection can never activate') &&
  configHtml.includes('both zero; this protection would command no oil'));
expect('dedicated temperature interfaces ignore irrelevant analog range fields',
  channelRegistry.includes('c.temperatureInterface != 0') &&
  channelRegistry.includes('return temperatureInterfaceValid(c)'));
expect('low-temperature interfaces cannot masquerade as turbine-gas feedback',
  channelRegistry.includes('const bool lowTemperaturePurpose') &&
  channelRegistry.includes('if (!lowTemperaturePurpose || turbineGasPurpose) return false') &&
  hardwareHtml.includes('NTC and DS18B20 interfaces require a low-range or general temperature purpose'));
expect('ignition has On/Off commands and a device-owned ramp without a Pre-Heat block',
  sequenceHtml.includes("IgniterOn:['igniter','ab_igniter','glow_plug']") &&
  !sequenceHtml.includes('PreHeat: {') &&
  !main.includes('"PreHeat"') &&
  channelRegistry.includes('"ignition_on_demand"') &&
  channelRegistry.includes('"ignition_ramp_ms"') &&
  hardware.includes('simpleIgnitionPhysicalDemand(output, glowDemand, millis()') &&
  hardware.includes('ed.igniterOn ? 1.0f : 0.0f, millis()') &&
  hardware.includes('ed.igniter2On ? 1.0f : 0.0f, millis()') &&
  hardware.includes('WetGlowControl::sequenceFuelDemand(mode,') &&
  hardware.includes('if (!output || ChannelRegistry::driverIsOnOffOutput(output->driver)) return 1.0f'));
expect('every forced STANDBY transition stops an active main sequence before all-off',
  main.includes('if (g_sequencer.isRunning()) g_sequencer.stopSequence();') &&
  main.indexOf('if (g_sequencer.isRunning()) g_sequencer.stopSequence();') < main.indexOf('ResetRecovery::markSafe();'));
expect('Pulsed Starter Assist is startup-owned and the RUNNING aid is gone',
  starterSpin.includes('PulsedStarterAssist') && pulsedStarter.includes('millisWrap()') &&
  pulsedStarter.includes('Phase::Cancelled') && !main.includes('checkStarterAssist') &&
  !main.includes('STARTER_LOW_RPM_SUPPORT') && !web.includes('STARTER_LOW_RPM_SUPPORT'));

for (const key of [
  'low_oil_confirm_ms', 'oil_temp_confirm_ms',
  'fuel_press_confirm_ms', 'batt_low_confirm_ms'
]) {
  expect(`${key} round-trips through firmware and is editable`,
    configCpp.includes(`CONFIG_FIELD(`) &&
    configCpp.includes(`"${key}"`) &&
    configCpp.includes('readConfigFields(sf, SAFETY_U32_FIELDS)') &&
    configCpp.includes('writeConfigFields(sf, SAFETY_U32_FIELDS)') &&
    configHtml.includes(key));
}

expect('physical STOP remains mandatory while START is optional',
  hwConfig.includes('if (!registryStop && stopPin < 0 && !PcbProfileManager::active()) return false') &&
  (hwConfig.match(/assign the required Stop switch to a PCB connection in Hardware/g) || []).length === 2 &&
  hwConfig.includes('(startPin >= 0 && !gpioAllowed(startPin))'));
expect('standby control-rule masks survive validation and both load paths',
  configCpp.includes('validInt(rule["mode_mask"], !scheduled ? 1 : 0, 15)') &&
  (configCpp.match(/modeMask &= 0x0F/g) || []).length === 2 &&
  !configCpp.includes('r.modeMask &= 0x0E') &&
  !configCpp.includes('rules[i].modeMask &= 0x0E'));
expect('full restore publishes its reboot guard before releasing maintenance ownership',
  (() => {
    const route = web.slice(web.indexOf('POST /api/ecu_config'), web.indexOf('// 404'));
    const reply = route.lastIndexOf(String.raw`sendJsonReply(req, 200, "{\"ok\":true,\"reboot\":true}")`);
    const guard = route.lastIndexOf('_scheduleRestart("engine config restore")');
    const release = route.lastIndexOf('_finishConfigUpload()');
    return reply >= 0 && reply < guard && guard < release;
  })());
expect('full restore can retry a busy gate before accepting any upload data',
  (() => {
    const start = web.indexOf('// POST /api/ecu_config');
    const admission = web.slice(start, web.indexOf('_openConfigUpload(req, total, true)', start));
    return !admission.includes('ConfigApplyGate::busy()') &&
      admission.includes('if (SessionLogger::hasPendingWrites() || !_beginIdleMaintenanceWriteWindow())') &&
      admission.includes('retry the restore shortly') && admission.includes('retryable');
  })());
expect('Classic full restore streams the exact validated settings and borrows fixed web workspaces safely',
  web.includes('static constexpr const char* SETTINGS_STAGE = "/config_apply.tmp"') &&
  web.includes('locateUnifiedSection(upload, HardwareConfig::SECTION') &&
  web.slice(web.indexOf('stagedHardware.seek(hardwareOffset)'), web.indexOf('Config::saveStagedJsonCandidate(uploadedSettingsLen, true)')).includes('LittleFS.remove(CONFIG_UPLOAD_PATH);') &&
  web.includes('heap_caps_free(g_webRxStorage)') &&
  web.includes('heap_caps_free(g_webTxStorage)') &&
  web.includes('Config::saveStagedJsonCandidate(uploadedSettingsLen, true)') &&
  configCpp.includes('bool Config::saveStagedJsonCandidate(size_t settingsLen'));
expect('registry import enforces the browser purpose-role-driver contract',
  channelRegistry.includes('purposeRoleDriverValid(c.direction, c.purpose, c.role, c.driver)') &&
  channelRegistry.includes('if (!strcmp(purpose, "main_fuel")) return output("fuel", false, true, true, false)') &&
  channelRegistry.includes('!strcmp(purpose, "ab_flame")'));
expect('repeatable safety switches retain independent pins and aggregate any-active with all-channel health',
  channelRegistry.includes('!strcmp(purpose, "ab_flame")') &&
  channelRegistry.includes('!strcmp(purpose, "ab_command")') &&
  channelRegistry.includes('if (!strcmp(purpose, "start_switch") || !strcmp(purpose, "stop_switch")') &&
  main.includes('healthy = healthy && channelHealthy;') &&
  main.includes('active = active || (channelHealthy && ed.registryInputValue[i] >= 0.5f);') &&
  !read('data_src/pages/hardware-registry-view.js').includes("'start_switch','stop_switch','low_oil_switch','oil_zero_switch'") &&
  hwConfig.includes('(!registryStop && !addPin(stopPin))') &&
  !hwConfig.includes('if (canonicalControl) continue;') &&
  hwConfig.includes('if (!addPin(ch.pin)) return false'));
expect('local digital flame detectors use GPIO rather than ADC-only validation',
  hwConfig.includes('localDigital ? gpioAllowed : adcGpioAllowed') &&
  channelRegistry.includes('!strcmp(purpose, "flame") || !strcmp(purpose, "ab_flame")'));
expect('canonical main and afterburner digital flame adapters use logical values rather than ADC thresholds',
  hardware.includes('ed.flameDetected=ed.flameHealthy && ed.registryInputValue[flameRegistry]>=.5f;') &&
  hardware.includes('c.driver == ChannelRegistry::I2cDigital') &&
  hardware.includes('ed.abFlameOn=ed.abFlameHealthy && ed.abFlameValue>=.5f;') &&
  hardware.includes('const int8_t flameRegistry = inputPlan.flame') &&
  !hardware.includes('g_sensorFlame'));
expect('registry-backed AB command remains available to control rules without a local GPIO pin',
  rulesEngine.includes('_registryInputPurposePresent("ab_command")') &&
  hwConfig.includes('case 24: return HardwareConfig::hasAfterburner &&') &&
  hwConfig.includes('registryHasAddressablePurpose(registry, ChannelRegistry::Input, "ab_command")') &&
  sequenceRules.includes("registryInputPurpose('ab_command')"));
expect('canonical AB and command-switch rule sources are shown once rather than as custom duplicates',
  ['ab_command','start_switch','stop_switch'].every(purpose => sequenceRules.includes(`sourceFor('${purpose}')`)) &&
  sequenceRules.includes('list.some(sensor => !sensor.virtual && sensor.source === c.id)'));
expect('all AB rule, condition, settings, and telemetry paths recognize the registry command',
  configCpp.includes('HardwareConfig::isSensorConfigured(r.sensor)') &&
  configCpp.includes('HardwareConfig::isSensorConfigured(r.targetSensor)') &&
  main.includes('HardwareConfig::isSensorConfigured(def->sensor)') &&
  hwConfig.includes('!HardwareConfig::isSensorConfigured(def.sensor)') &&
  hwConfig.includes('registryHasAddressablePurpose(registry, ChannelRegistry::Input, "start_switch")') &&
  hwConfig.includes('registryHasAddressablePurpose(registry, ChannelRegistry::Input, "stop_switch")') &&
  sequenceRules.includes("registryInputPurpose('ab_command')") &&
  clusterSerial.includes('reg.inputs[i].installed') && clusterSerial.includes('ed.registryInputHealthy[i]'));
expect('shared RC signal-loss telemetry includes registry RC and PWM-duty inputs',
  web.includes('HardwareConfig::hasThrottleInput && HardwareConfig::throttleInputRcPwm') &&
  web.includes('HardwareConfig::hasAfterburner && HardwareConfig::abInputRcPwm') &&
  web.includes('input.driver == ChannelRegistry::RcPwm') &&
  web.includes('input.driver == ChannelRegistry::PwmDuty') &&
  web.includes('doc["rc_pwm_active"]         = rcPwmActive') &&
  read('data_src/pages/config-runtime.js').includes('[3, 7].includes(Number(input.driver))'));
expect('dedicated AB pump command does not require using the same input as the fire trigger',
  read('data_src/pages/config-runtime.js').includes("hasAB && (hasRegistryInput('ab_command')") &&
  read('data_src/pages/config-runtime.js').includes('abTriggerSource === 3 || savedAbPumpSource === 2') &&
  read('src/hal/RCInput.h').includes('_registryAbCommandPresent()') &&
  hardware.includes('if (hw.hasAfterburner && hw.abInputPin >= 0 && !hw.abInputRcPwm &&'));
expect('canonical registry AB command has one GPIO sampler and cannot be overwritten by the legacy adapter',
  hardware.includes('registryPurposeInputIndex("ab_command") < 0') &&
  hardware.includes('abCommandRegistry < 0 &&') &&
  read('src/hal/RCInput.h').includes('!_registryAbCommandPresent()'));
expect('canonical analog inputs do not initialize unused legacy ADC owners',
  hardware.includes('hw.hasBattVoltage && hw.battVoltPin >= 0 && !battRegistryAnalog') &&
  hardware.includes('hw.hasTorque && hw.torquePin >= 0 && !torqueRegistryAnalog') &&
  hardware.includes('else if (!fuelFlowRegistryAnalog)') &&
  hardware.includes('hw.hasFuelPress && !fuelPressRegistryAnalog') &&
  !hardware.includes('g_sensorAbFlame'));
expect('core output-current telemetry mirrors the exact sample used by protection logic',
  hardware.includes('bool mirroredCoreCurrent = false') &&
  hardware.includes('ed.registryOutputCurrentAmps[i] = ed.glowCurrentAmps') &&
  hardware.includes('ed.registryOutputCurrentAmps[i] = ed.igniterCurrentAmps') &&
  hardware.includes('ed.registryOutputCurrentAmps[i] = ed.igniter2CurrentAmps') &&
  hardware.includes('ed.registryOutputCurrentAmps[i] = ed.oilPumpCurrentAmps') &&
  hardware.includes('c.currentPin >= 0 && sampleAuxCurrent'));
expect('NTC divider orientation reaches the resistance calculation',
  ntc.includes('_cal.fixedPullup') && hardware.includes('hw.ntcFixedPullup'));
expect('sequencer uses turbine startup terminology',
  sequenceHtml.includes("label:'Spin Up Starter'") && !sequenceHtml.includes("label:'Crank Engine'"));
expect('ordinary Set Starter cards persist and execute a bounded per-command transition',
  sequenceRules.includes('Speed change time') &&
  sequenceRules.includes('row.transition_ms') &&
  hwConfig.includes('item["transition_ms"] = uint16_t(a.transitionMs)') &&
  hwConfig.includes('transition.as<long>() < 0') &&
  hwConfig.includes('transition.as<unsigned long>() > 60000UL') &&
  sequenceEngine.includes('a.actuator == RulesEngine::STARTER && ramp > 0') &&
  sequenceEngine.includes('ControlVariables::handle(a.rampSource),a.transitionMs/1000.f,0,60') &&
  sequenceEngine.includes('_starterTransitionDurationMs = ramp;') &&
  sequenceEngine.includes('_starterTransitionFrom +') &&
  sequenceEngine.includes('_cancelStarterTransition();'));
expect('50 Hz servo ramps coalesce frame writes without delaying logical off',
  servoActuator.includes('FRAME_INTERVAL_MS = 20') &&
  servoActuator.includes('if (commandOff || wasOff)') &&
  servoActuator.includes('writePulseNow(us)') &&
  servoActuator.includes('millis() - _lastWriteMs < FRAME_INTERVAL_MS') &&
  hardware.includes('millis() - g_registryOutputLastWriteMs[outputIndex] < 20UL') &&
  hardware.includes('writeRegistryOutput(output, 0.0f, true)'));
expect('loop rate reports sustained throughput while worst period remains separate',
  main.includes('(float)loopWindowCycles * 1000.0f / (float)windowElapsedMs') &&
  main.includes('edp.loopPeriodMaxMs = (float)loopWindowMaxPeriodUs / 1000.0f') &&
  !main.includes('edp.loopHz = 1000000.0f / (float)periodUs'));
expect('sequence save drains its local status request before claiming Classic maintenance memory',
  sequenceHtml.includes('OTWaitForPageTelemetryIdle') &&
  sequenceHtml.includes('Live sequence status did not become idle'));
expect('hardware dependency warnings use the same turbine block names',
  hardwareHtml.includes("StarterSpin:'Spin Up Starter'") && !hardwareHtml.includes("StarterSpin:'Crank Engine'"));
expect('underspeed has an independent switch and retains its reference',
  configCpp.includes('if (!isfinite(minRpm) || minRpm < 0.0f)') &&
  configHtml.includes("key:'sf_us_en'") && configCpp.includes('underspeed_enabled'));
expect('N1 feedback-loss limp is independent of the optional underspeed limit',
  safety.includes('if (HardwareConfig::hasN1Rpm && m == SysMode::RUNNING)') &&
  safety.includes('if (Config::underspeedEnabled && minRpm > 0.0f && ed.n1Healthy && ed.n1Rpm < minRpm)') &&
  safety.includes('LIMP: N1 feedback lost'));
expect('empty session-log selection does not write timestamp-only run files',
  sessionLogger.includes('if (Config::sessionLogMask == 0 && _registryCaptureCount == 0)') &&
  sessionLogger.includes('_startPending = false;'));
expect('named sensor session logging resolves stable selected IDs and skips invalid samples',
  configSerialize.includes('sl["registry_inputs"].as<JsonArrayConst>()') &&
  configSerialize.includes('sl["registry_inputs"].to<JsonArray>()') &&
  sessionLogger.includes('_configuredRegistrySources()') &&
  sessionLogger.includes('Config::sessionRegistryInputIds[selected]') &&
  sessionLogger.includes('ed.registryInputHealthy[index] ? ed.registryInputValue[index] : NAN') &&
  sessionLogger.includes('ed.registryOutputCurrentHealthy[index] ? ed.registryOutputCurrentAmps[index] : NAN'));
expect('logging UI offers each fitted named sensor independently',
  logHtml.includes('data-registry-log-id') &&
  web.includes('const char* unit = ChannelRegistry::sessionLogUnitSuffix(channel);') &&
  logHtml.includes('session_log.registry_inputs') &&
  !logHtml.includes('data-bit="general_inputs"'));
expect('built-in current CSV fields remain empty when the measurement is unhealthy',
  ['glow','igniter','igniter2','oilPump'].every(key =>
    sessionLogger.includes(`ed.${key}CurrentHealthy ? ed.${key}CurrentAmps : NAN`) &&
    sessionLogger.includes(`APPEND_FINITE_FIELD(",%.2f", row.${key}CurrentAmps)`)));
expect('pin validation claims the dedicated current adapter pin and skips the owning registry mirror',
  hardwareConfigCpp.includes('dedicatedCurrentFitted(adapter, item) &&\n            !addPin(jsonPin(item, "current_pin"))') &&
  hardwareConfigCpp.includes('if (coreOwner) for (const auto& adapter : currentAdapters)') &&
  hardwareConfigCpp.includes('if (!mirroredCurrent && (!adcGpioAllowed(ch.currentPin) || !addPin(ch.currentPin)))'));
const backgroundStorage = web.slice(web.indexOf('void WebServer::tick()'), web.indexOf('// Successful OTA uses'));
expect('flash persistence claims the START gate, then rechecks mode and physical outputs',
  /ConfigApplyGate::tryBeginBackgroundStorage\(\)[\s\S]*_isStandbyLike\(EngineData::instance\(\).mode\)[\s\S]*!_outputsActiveForOta\(\)[\s\S]*_beginStorageWriteWindow\(\)/.test(backgroundStorage) &&
  ['FlightRecorder::runEviction()', 'SessionLogger::drainQueue()', 'Config::flushPendingSave()',
   'Config::flushPendingRuntimeStats()'].every(write =>
    backgroundStorage.indexOf(write) > backgroundStorage.indexOf('_beginStorageWriteWindow()') &&
    backgroundStorage.indexOf(write) < backgroundStorage.indexOf('ConfigApplyGate::release()')) &&
  backgroundStorage.includes('if (workspace.ownsBackgroundWorkspace()) Config::flushPendingSave();'));
expect('flash-backed asset responses lease LittleFS against concurrent writes',
  web.includes('class LeasedAssetResponse final : public AsyncAbstractResponse') &&
  web.includes('++s_activeAssetResponses') &&
  web.includes('if (s_activeAssetResponses) --s_activeAssetResponses') &&
  web.includes('new (std::nothrow) LeasedAssetResponse(path, contentType)') &&
  web.includes('File file = LittleFS.open(path, "r");') &&
  web.includes('_source = _openAsset(_path);') &&
  web.includes('~LeasedAssetResponse() override { _releaseSource(); }') &&
  web.includes('if (_source.position() == _contentLength) _releaseSource();') &&
  web.includes('bool _sourceValid() const override { return _valid; }') &&
  web.includes('_releaseAssetResponseLease();') &&
  web.includes('s_storageWriteActive = true') &&
  backgroundStorage.includes('_endStorageWriteWindow();'));
expect('config UI PATCH sends only recap-listed changed fields',
  configHtml.includes('const changedKeys = new Set(_buildChanges().map(change => change.key))') &&
  configHtml.includes('if (!changedKeys.has(field.key)) return') &&
  !configHtml.includes('let payload = cfg'));
expect('config UI does not race a full settings reread after minimal PATCH',
  configHtml.includes('Developer-Mode live tuning is deliberately kept') &&
  !configHtml.includes('cfg = await fetchAppliedConfig()'));
const pioHook = fs.readFileSync(path.join(root, 'tools', 'pio_s3_dynconfig.py'), 'utf8');
expect('Tools polls compact live telemetry after loading its configuration and hardware documents',
  toolsHtml.includes("fetchJsonWithTimeout('/api/telemetry', 3000)") &&
  !toolsHtml.includes("fetchJsonWithTimeout('/api/data', 3000)"));
expect('System polls the bounded loop diagnostics endpoint instead of the full dashboard snapshot',
  /async function pollSystemTelemetry\(\)\s*\{[\s\S]{0,800}fetch\('\/api\/loop_diagnostics'/.test(configRuntime) &&
  !/async function pollSystemTelemetry\(\)\s*\{[\s\S]{0,800}fetch\('\/api\/data'/.test(configRuntime) &&
  web.includes('\\"loop_counter\\":%lu'));
expect('Classic and S3 browser telemetry use one compact persistent HTTP transport',
  webApp.includes("fetch('/api/telemetry'") &&
  webApp.includes('const LIVE_TELEMETRY_PERIOD_MS = 333;') &&
  !webApp.includes('new WebSocket(') &&
  !webApp.includes("info?.target !== 'esp32dev'"));
expect('runtime configuration heap pressure fails without rebooting the ECU',
  main.includes('Config apply abandoned without reboot') &&
  !main.includes('rebooting safely into persisted settings'));
expect('mirrored outputs use an explicit stable source and retain independent electrical protection',
  hardware.includes('if (c.mirrorOf[0])') &&
  hardware.includes('OutputActivity::logicalDemand(*source, sourceIndex, ed)') &&
  channelRegistry.includes('char mirrorOf[20]') &&
  channelRegistry.includes('currentTripDelayMs'));
expect('one canonical output activity lookup follows applied fuel and qualified starter demand',
  outputActivity.includes('ed.mainFuelAppliedDemand') &&
  outputActivity.includes('ed.effectiveStarterDemand') &&
  hardware.includes('OutputActivity::logicalDemand(c, i, ed)') &&
  !hardware.includes('auto sourceDemand ='));
expect('bleed valve has one built-in owner across native and I2C output paths',
  channelRegistry.includes('!strcmp(purpose, "bleed_valve")') &&
  outputActivity.includes('return constrain(ed.bleedValveDemand, 0.0f, 1.0f)') &&
  hardware.includes('case REG_OUTPUT_BLEED_VALVE: if (coreOwner)'));
expect('HTTP TIME_WAIT diagnostics never mutate live lwIP PCB state',
  web.includes('if (pcb->local_port == 80) ++count;') &&
  web.includes('s_httpTimeWaitPcbs = count') &&
  !web.includes('tcp_abort(oldest)') &&
  !web.includes('MIN_REAP_AGE_TICKS'));
expect('HTTP completion leaves advertised close ownership with the peer',
  pioHook.includes('Let the HTTP peer retire completed') &&
  pioHook.includes('a short page tour exhausts Classic. Waiting') &&
  pioHook.includes('for the peer FIN moves TIME_WAIT') &&
  pioHook.includes('if (!_response->_finished())') &&
  !pioHook.includes('AsyncTCP retains the PCB and retries'));
expect('AsyncTCP retries graceful close instead of aborting queued response bytes',
  pioHook.includes('patch_asynctcp_graceful_close') &&
  pioHook.includes('_bind_tcp_callbacks(pcb, msg->close)') &&
  pioHook.includes('retry on a later ACK instead of truncating via abort()'));
expect('cold browser asset streams use one MSS each to bound Classic peak heap',
  pioHook.includes('patch_async_webserver_stream_buffer') &&
  pioHook.includes('#define ASYNC_RESPONCE_BUFF_SIZE CONFIG_LWIP_TCP_MSS') &&
  pioHook.includes('lowers first-page memory pressure'));
expect('fixed-length streams drain their final pending chunk before graceful close',
  pioHook.includes('patch_async_webserver_final_stream_flush') &&
  pioHook.includes('Do not enter RESPONSE_END here') &&
  pioHook.includes('next ACK drains'));
expect('page streaming keeps two segments in flight, or one while the engine is active or heap is short',
  pioHook.includes('patch_async_webserver_paced_streaming(env)') &&
  pioHook.includes('size_t const unacked = _in_flight + payloadlen;') &&
  pioHook.includes('unacked >= 2 * ASYNC_RESPONCE_BUFF_SIZE') &&
  pioHook.includes('(unacked >= ASYNC_RESPONCE_BUFF_SIZE && openTurbinePacePages())') &&
  web.includes('if (!_isStandbyLike(EngineData::instance().mode)) return true;') &&
  web.includes('return freeHeap < 16384 || (freeHeap < 24576 && _activeAssetResponses() > 2);'));
expect('a Classic short of network memory frees it without allocating',
  (() => { const r = web.slice(web.indexOf('static void _closeQuietestHttpConnection('), web.indexOf('void WebServer::tick() {'));
    return r.includes('LOCK_TCPIP_CORE();') && r.includes('UNLOCK_TCPIP_CORE();') && r.includes('tcp_abort(quietest);') &&
      r.includes('_maintenanceUploadInProgress() || ConfigApplyGate::busy()') && r.includes('_lendIdleWebRx();') &&
      !/malloc|new |String/.test(r); })() &&
  web.includes('_rescueNetworkMemory(millis());') &&
  web.includes('if (s_openAssetFiles == 0) return true;') && web.includes('if (!_assetTurnAvailable()) return RESPONSE_TRY_AGAIN;') &&
  pioHook.includes('A poll without new data must not count as a transmission'));
expect('a connection that ends while memory is short always releases its request',
  pioHook.includes('patch_asynctcp_keep_final_events(env)') &&
  pioHook.includes('client->_reserved_error') &&
  pioHook.includes('patch_async_webserver_finished_timeout(env)') &&
  pioHook.includes('CONFIG_LWIP_TCP_SND_BUF_DEFAULT - lwip_space') &&
  web.includes('minimumData = 10240, minimumDataBlock = 3072;'));
expect('a large current hardware section never blocks replacing it',
  !web.includes('Current hardware section is too large to stage safely') &&
  web.includes('const bool restored = rollbackReady && HardwareConfig::fromJson('));
expect('counting used flash never holds the START gate',
  web.indexOf('LittleFS.usedBytes()') > web.indexOf('Config::flushPendingRuntimeStats();') &&
  !web.slice(web.indexOf('ConfigApplyGate::tryBeginBackgroundStorage()'), web.indexOf('LittleFS.usedBytes()')).includes('refreshFsStats') &&
  /ConfigApplyGate::release\(\);\n    \}\n    \/\/ Counting used blocks/.test(web));
expect('HTTP accept rejects low-memory requests without throwing through firmware',
  pioHook.includes('new (std::nothrow) AsyncWebServerRequest') &&
  pioHook.includes('#include <new>') &&
  pioHook.includes('if (heap_caps_get_free_size(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL) < 3072 ||') &&
  pioHook.includes('heap_caps_get_largest_free_block(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL) < 768) {') &&
  pioHook.includes('minimumHeap = 3072, minimumBlock = 768;'));
expect('top-level HTTP response allocation fails closed instead of terminating on fragmented heap',
  pioHook.includes('patch_async_webserver_responses') &&
  pioHook.includes('new (std::nothrow) AsyncBasicResponse'));
expect('HTTP requests retain only headers needed after parsing on the Classic heap',
  pioHook.includes('patch_async_webserver_header_retention') &&
  pioHook.includes('const bool retainHeader') &&
  !pioHook.slice(pioHook.indexOf('retain_needed ='), pioHook.indexOf('# The replacement itself')).includes('Sec-WebSocket-Key') &&
  pioHook.includes('If-None-Match') && pioHook.includes('Last-Event-ID'));
expect('protocol-owned HTTP response headers do not allocate STL nodes at send time',
  pioHook.includes('patch_async_webserver_default_response_headers') &&
  pioHook.includes('appendDefault(T_Connection, T_close)') &&
  pioHook.includes('char contentLength[24]') &&
  pioHook.includes('without allocating std::list nodes'));
expect('Classic rejects unrelated HTTP work while an atomic config apply owns its candidate buffer',
  web.includes('request->method() == HTTP_GET &&') &&
  web.includes('(_configReadBusy() || _maintenanceUploadInProgress() ||') &&
  web.includes('AsyncBasicResponse builds several throwing STL header nodes'));
expect('normal and reduced-power START check the requested ECU before dispatch',
  ['start', 'start-limited'].every((route, index) => {
    const handler = web.slice(web.indexOf('_server.on("/api/' + route + '",'));
    return /^.*\n\s*if \(_rejectWrongConfigEcu\(req, 0\)\) return;\n\s*_handleStartRequest\(req, (?:false|true)\);/.test(handler) &&
      handler.slice(0,200).includes('_handleStartRequest(req, ' + Boolean(index) + ');');
  }));
const sessionDeletion = web.slice(web.indexOf('_server.on("/api/session/all"'));
expect('log deletion checks the original ECU before clearing either type of log',
  web.includes('pkt.cmd == OTCommand::CLEAR_LOG && _rejectWrongConfigEcu(req, 0)') &&
  sessionDeletion.indexOf('_rejectWrongConfigEcu(req, 0)') >= 0 &&
  sessionDeletion.indexOf('_rejectWrongConfigEcu(req, 0)') < sessionDeletion.indexOf('_removeAllSessionFiles()'));
const firmwareUpload = web.slice(web.indexOf('_server.on("/api/firmware_chunk"'),
                                 web.indexOf('_server.on("/api/web_asset_chunk"'));
expect('OTA releases live browser telemetry before streaming flash data',
  firmwareUpload.includes('_releaseLiveTelemetryWorkspace();') &&
  firmwareUpload.indexOf('_releaseLiveTelemetryWorkspace();') < firmwareUpload.indexOf('Update.begin('));
expect('only an admitted firmware chunk can write or abort and reboot requires a committed update',
  firmwareUpload.includes('if (_otaUploadOwner == req) _abortFirmwareUpload();') &&
  firmwareUpload.indexOf('if (_otaUploadOwner != req) return;') < firmwareUpload.indexOf('Update.write(data, len)') &&
  firmwareUpload.includes('(!_otaPendingRestart || offset != _otaFinalChunkOffset') &&
  firmwareUpload.indexOf('Update.end(true)') < firmwareUpload.indexOf('_otaPendingRestart = true;'));
expect('bounded OTA safely acknowledges a completely committed retry without writing it twice',
  web.includes('const bool replayed = _otaInProgress && offset < _otaChunkReceived') &&
  web.includes('&& !replayed') && web.includes('"replayed\\\":true'));
expect('bounded web-asset uploads safely acknowledge committed chunk retries',
  web.includes('static size_t        _assetChunkReceived') &&
  web.includes('const bool replayed = asset >= 0') &&
  web.includes('_assetChunkReceived += len') &&
  web.includes('if (fileFinal && !replayed)') &&
  web.includes('Keep the completed generation state until the scheduled'));
expect('browser web-asset upload retries transport interruptions at the same offset',
  configRuntime.includes('const sendNext = (index, offset = 0, attempt = 0)') &&
  configRuntime.includes('sendNext(index, offset, attempt + 1)') &&
  configRuntime.includes('xhr.ontimeout = retryTransport'));
const firmwareUploader = configRuntime.slice(configRuntime.indexOf('async function startSystemOTA'),configRuntime.indexOf('function startSystemWebAssetsUpdate'));
expect('browser firmware upload does not retry authoritative ECU rejections',
  /catch \(caught\)[\s\S]*?continue;[\s\S]*?finally \{clearTimeout\(timeout\);\}[\s\S]*?if \(!response\.ok \|\| result\?\.ok === false\)/.test(firmwareUploader));
expect('browser firmware upload bounds response bodies and requires boolean success',
  firmwareUploader.includes('setTimeout(()=>controller.abort(),20000)') &&
  firmwareUploader.includes('result=await response.json()') &&
  firmwareUploader.includes('if (result?.ok !== true || (final && result.reboot !== true))'));
const setupUpload = fs.readFileSync(path.join(root, 'tools/setup_tool/upload_transport.go'), 'utf8');
expect('Setup Tool bounded uploads retry only ambiguous transport failures',
  setupUpload.includes('func postRawChunkWithRetry') &&
  setupUpload.includes('postRawChunkWithRetry(client, u, payload[offset:end], ecu,') &&
  setupUpload.includes('authoritative safety/configuration'));
expect('maintenance transactions release disposable compact telemetry state',
  web.includes('static void _releaseLiveTelemetryWorkspace()') &&
  web.includes('s_restTelemetryDoc.clear();') &&
  web.includes('s_restTelemetryDoc.shrinkToFit();'));
expect('config PATCH releases its large temporary JSON tree before allocating the response',
  /ConfigApplyGate::publishCandidate\([\s\S]{0,700}current\.clear\(\);[\s\S]{0,200}current\.shrinkToFit\(\);[\s\S]{0,200}_sendApplyAcknowledgement\(req, generation, activePatch\)/.test(web));
expect('Developer live tuning avoids flash and defers persistence until outputs are safe',
  web.includes('Live tuning must never program or read flash while the ECU') &&
  web.includes('activePatch ? ConfigApplyGate::DeveloperTuning : ConfigApplyGate::FullSettings') &&
  web.includes('persist\\\":\\\"deferred_until_safe') &&
  main.includes('Config::applyJsonLivePatch(candidate)') &&
  main.includes('if (!standbyPatch && !livePatchCandidate && hasCandidate && !retryForHeap)') &&
  main.includes('if (livePatchCandidate) Config::requestSave();') &&
  configCpp.includes('bool Config::applyJsonLivePatch(const JsonDocument& patch)'));
expect('settings saves retire disposable live telemetry before constructing full validation trees',
  (web.match(/_releaseLiveTelemetryWorkspace\(\);/g) || []).length >= 4 &&
  web.includes('handoff live instead of rebooting into the persisted file'));
expect('live telemetry has no dead WebSocket transport or client ownership state',
  !web.includes('AsyncWebSocket') &&
  !web.includes('s_activeWsClient') &&
  !web.includes('_sendTelemetryFrame') &&
  !web.includes('_ws.cleanupClients') &&
  !web.includes('ws_clients') &&
  !read('data_src/ui_dialog.js').includes('waitForServerTelemetryClose') &&
  !read('data_src/pages/config-validation-save.js').includes('ws_clients'));
expect('Classic live telemetry is a bounded complete REST document',
  web.includes('static constexpr size_t COMPACT_TELEMETRY_MAX = 1400;') &&
  web.includes('static size_t _buildCompactTelemetry(') &&
  web.includes('measured > COMPACT_TELEMETRY_MAX') &&
  web.includes('_sendOwnedJson(req, g_webTxBuf, n)'));
expect('compact telemetry carries reboot identity so clients discard stale snapshots',
  /_buildCompactTelemetry[\s\S]*?doc\["bc"\] = ed\.bootCount;/.test(web) &&
  /_buildCompactTelemetry[\s\S]*?doc\["rr"\] = ed\.resetReason;/.test(web) &&
  webApp.includes('boot_count:frame.bc') && webApp.includes('reset_reason:frame.rr'));
expect('full engine restore resolves custom controllers against uploaded hardware',
  web.includes('Config::resolveRuleHandlesForHardware()') &&
  configCpp.includes('bool Config::resolveRuleHandlesForHardware()') &&
  configSerialize.includes('_fromDoc(doc.as<JsonVariantConst>(), validateHardwareDependencies)'));
expect('OTA success uses delayed guarded restart so its HTTP response can leave first',
  web.includes('_scheduleRestart("firmware OTA", 3000)') &&
  !web.includes('if (_otaPendingRestart) {\n        _restartCleanly("firmware OTA")'));
expect('active session logging buffers a bounded newest tail in RAM',
  sessionLogger.includes('SESSION_QUEUE_BYTES = 64 * sizeof(SessionCapture::Row<ChannelRegistry::MAX_INPUT_CHANNELS>)') &&
  sessionLogger.includes('_rowRing.push(reinterpret_cast<const char*>(packed), bytes, true, overwritten)') &&
  sessionLogger.includes('_acceptRows = true;') &&
  sessionLogger.includes('if (!_acceptRows || !_rowStorage) return;') &&
  sessionLogger.includes('(_acceptRows || _startPending || _endPending || _open) ? "" : _currentPath'));
expect('compact telemetry keeps live session-recorder state current',
  web.includes('doc["lg"] = SessionLogger::droppedRows();') &&
  web.includes('doc["lq"] = SessionLogger::queuedRows();') &&
  web.includes('setFlag(f2,29, SessionLogger::healthy())') &&
  web.includes('setFlag(f2,30, SessionLogger::captureActive())') &&
  web.includes('doc["session_log_path"] = SessionLogger::currentPath();'));
expect('session logger reports an unavailable queue instead of pretending to record',
  sessionLogger.includes('SessionMemory::allocateInternal(SESSION_QUEUE_BYTES, _allocatedBytes') &&
  sessionLogger.includes('heap_caps_malloc(bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT)') &&
  /if \(!_rowStorage\) \{[\s\S]{0,180}_healthy = false;[\s\S]{0,100}_errorCode = 1;/.test(sessionLogger));
expect('flight recorder overflow preserves newest fault and shutdown evidence',
  flightRecorder.includes('s_drainActive') &&
  flightRecorder.includes('s_ring.push(eventJson, length, !s_drainActive, overwritten)') &&
  flightRecorder.includes('s_droppedEvents = s_droppedEvents + overwritten'));
expect('sequencer runs configured exit actions only on success or accepted timeout',
  sequenceEngine.includes('case BlockResult::Complete:') &&
  sequenceEngine.includes('case BlockResult::TimeoutContinue:') &&
  (sequenceEngine.match(/_applyActions\(_exitActions, _idx\)/g) || []).length === 3);
expect('session-log listing cannot perform an unbounded directory walk',
  web.includes('checked < 4096 && millis() - started < 500'));
expect('session archives stay hidden and unavailable until the file is closed',
  sessionLogger.indexOf('_writingSession.store(static_cast<int>(run));') < sessionLogger.indexOf('_file = LittleFS.open(_currentPath, "w");') &&
  /_file\.flush\(\);\s*_file\.close\(\);\s*_open = false;\s*_writingSession\.store\(0\);/.test(sessionLogger) &&
  web.includes('run > 0 && !SessionLogger::isWritingSession(run)') &&
  web.includes('if (SessionLogger::isWritingSession(run))'));
expect('valid slow igniter PWM cycles have sufficient LEDC timer resolution',
  hardware.includes('g_actIgniterLedc.begin(hw.igniterPin, freq, 14)') &&
  hardware.includes('g_actIgniter2Ledc.begin(hw.igniter2Pin, freq, 14)') &&
  hwConfig.includes('intRange(actuators["igniter"], "dwell_ms", 1, 200)') &&
  hwConfig.includes('intRange(actuators["igniter2"], "rest_ms", 1, 200)'));
expect('reduced-power caps total main fuel after the afterburner offset',
  hardware.includes('Config::effectiveMainFuelDemand(ed)') &&
  configCpp.includes('base + allowedOffset') &&
  configCpp.indexOf('if (ed.limpMode &&', configCpp.indexOf('base + allowedOffset')) >
    configCpp.indexOf('base + allowedOffset'));
expect('startup feedback follows actual block consumers',
  feedback.includes('startupHas("FlameConfirm")') &&
  !feedback.includes('startupHas("StarterSpin") || startupHas("Spool") ||\n               startupHas("SafetyHold")'));
expect('startup validation warns when rotor spooling is entirely external',
  main.includes('No starter action: add one unless external/manual spooling is intentional.') &&
  main.includes('strcmp(nm, "AirstarterOn") == 0') &&
  main.includes('enter.actuator == RulesEngine::STARTER') &&
  main.includes('enter.actuator == RulesEngine::AIRSTARTER'));
expect('per-card timed delays are edited and summarized in seconds while stored as milliseconds',
  sequenceState.includes("p.unitType === 'duration_ms_as_s'") &&
  sequenceRules.includes('timedDelayValue(tab, idx) / 1000') &&
  sequenceRules.includes('seqRound(val / 1000)'));
expect('every enabled oil loop makes its pressure feedback operationally required',
  feedback.includes('allOilLoopFeedbackHealthy') && safety.includes('allOilLoopFeedbackHealthy'));
expect('start fuel and registry starter channels join the immediate shutdown cut',
  hardware.includes('!strcmp(purpose, "pilot_fuel")') &&
  hardware.includes('registryStarterPurpose') && main.includes('cutRegistryHazardousDemands'));
expect('hardware fault-safe descriptions cover every firmware immediate-cut purpose',
  ['main_fuel','fuel_shutoff','fuel_pump','pilot_fuel','igniter','ab_igniter',
   'ab_valve','ab_pump','glow_plug'].every(purpose =>
    registryFaultSafeEditor.includes(`'${purpose}'`)));
expect('controller warnings describe a concrete fault action rather than a generic caution',
  !customControllerRenderer.includes('This output can affect starting, combustion, or shutdown') &&
  customControllerRenderer.includes('Fault shutdown cuts fuel, ignition and starter immediately'));
expect('generic output overcurrent shutdown preserves the configured actuator name',
  safety.includes('_trigger("OUTPUT_OVERCURRENT", c.name[0] ? c.name : c.id);') &&
  safety.includes('"%s%s%s",code,') &&
  read('data_src/app.js').includes('"OUTPUT_OVERCURRENT"') &&
  read('data_src/app.js').includes('An output'));
expect('accepted STOP and fault transitions cut hazardous hardware before sensor work',
  hardware.includes('inline void cutHazardousOutputsNow(bool includeStarter = true)') &&
  hardware.includes('Oil, scavenge and cooling outputs are deliberately left') &&
  main.includes('if (writePhysical) Hardware::cutHazardousOutputsNow();') &&
  main.indexOf('checkStopSwitch();') < main.indexOf('Hardware::updateSensors();'));
expect('standalone pilot fuel is never commandeered by wet-glow ownership',
  !hardware.includes('const bool wetGlowOwned') &&
  !hardware.includes('g_registryOutputPlan.pilotFuel') &&
  hardware.includes('hw.glowPlugType == 2 && g_actWetGlowFuel'));
expect('wet-glow registry fuel has one supported pilot-fuel purpose and owner',
  !hardware.includes('REG_OUTPUT_WET_GLOW_FUEL') &&
  !hardware.includes('g_registryOutputPlan.wetGlowFuel') &&
  !outputActivity.includes('wet_glow_fuel') &&
  !registryFaultSafeEditor.includes("'wet_glow_fuel'") &&
  !customControllerRenderer.includes("'wet_glow_fuel'"));
expect('critical safety capability checks reject generic temperature and voltage roles',
  !capabilities.includes('hasInputRole("temperature")') && !capabilities.includes('hasInputRole("voltage")'));
expect('cooldown defaults agree at sixty seconds',
  cooldown.includes('timeoutMs          = 60000') &&
  sequenceHtml.includes("def:60000, configKey:'cooldown_timeout_ms'"));
expect('configuration warnings describe actual startup and cooldown ordering',
  configHtml.includes('later spool stage may already be satisfied') &&
  configHtml.includes('function oilPressureTargetWarnings()') &&
  configHtml.includes('hwCfg.controllers?.oil_loop===true ? configuredOilPressureLoops() : []') &&
  configHtml.includes('Number(loop.low_pressure_response ?? 2)>0') &&
  configHtml.includes("hasStartupWarningStep('StarterSpin') && hasStartupWarningStep('Spool')") &&
  sequenceHtml.includes('Cooldown may complete immediately while the turbine is still hot'));
expect('switching the oil pump off is never treated as an energizing command',
  /pkt\.cmd == OTCommand::SET_THROTTLE_PCT \|\| pkt\.cmd == OTCommand::SET_OIL_PCT\)/.test(read('src/main.cpp')) &&
  !/case OTCommand::SET_OIL_PCT:\s*case OTCommand::(?:SET_THROTTLE_PCT|FUEL_PRIME):\s*(?:case OTCommand::\w+:\s*)*return true/.test(read('src/main.cpp')) &&
  /case OTCommand::SET_OIL_PCT:\s*case OTCommand::SET_THROTTLE_PCT:\s*return \(pkt\.fParam/.test(read('src/system/web/WebServer.cpp')));
expect('output commands are refused, not silently dropped, while the ECU is saving',
  /energizing && _isStandbyLike\(ed\.mode\) && ConfigApplyGate::busy\(\)\)\s*return "ECU is saving\./.test(read('src/system/web/WebServer.cpp')));
expect('custom controllers disclose single ownership and safety authority',
  configHtml.includes('Only one active controller per output') &&
  configHtml.includes('It is always released in FAULT, and STOP/shutdown safety remains authoritative'));
expect('custom feedback control has target-source choices, bumpless handover, and bounded PI state',
  configHtml.includes('Hold a feedback target') &&
  configHtml.includes('Two-state switch') && configHtml.includes('Variable input mapping') &&
  rulesEngine.includes('FeedbackControlMath::step') &&
  rulesEngine.includes('Automatic Idle is a floor') &&
  rulesEngine.includes('ed.dynamicIdleFloorDemand'));
expect('custom controllers expose normal operating states but never FAULT ownership',
  configHtml.includes('When this controller is active') &&
  configHtml.includes('Standby') && configHtml.includes('Startup') &&
  configHtml.includes('Running') && configHtml.includes('Shutdown') &&
  rulesEngine.includes('FAULT is never an automation state'));
expect('normal-shutdown rules are threshold-only, omit idle modes, and call the shutdown sequence',
  configRender.includes("id:'request_shutdown', name:'Request Normal Shutdown'") &&
  configRender.includes("rule.mode_mask = (Number(rule.mode_mask ?? 4) & 0x06) || 4") &&
  configRender.includes("actionTarget?'':'<option value=\"3\"'") &&
  configRender.includes('does not create a latched FAULT') &&
  configCpp.includes('return HardwareConfig::outputActuatorForId(id)') && hwConfig.includes('case 13: return "request_shutdown"') &&
  configCpp.includes('(rule["mode_mask"].as<uint8_t>() & ~0x06u) != 0') &&
  rulesEngine.includes('case REQUEST_SHUTDOWN:') &&
  rulesEngine.includes('if (dem >= 0.5f && _shutdownCb) _shutdownCb(ruleName);'));
expect('built-in auxiliary requests remain authoritative beside optional user controllers',
  configHtml.includes('Engine functions') &&
  configHtml.includes('They do not prevent a separate normal output controller') &&
  rulesEngine.includes('_usesAdditiveSubsystemAuthority') &&
  rulesEngine.includes('demand = max(demand, baseDemand)'));
expect('starter-enable output resolves as a supported custom on-off target',
  hwConfig.includes('starter_enable_main') && configCpp.includes('return HardwareConfig::outputActuatorForId(id)') &&
  configCpp.includes('case 6:  return HardwareConfig::hasStarterEn'));
expect('oil-loop editor separates binary and proportional hardware semantics',
  configHtml.includes("binary?'On/off pressure regulation':'Variable pressure regulation'") &&
  configHtml.includes("binary?'':number('min_demand','Minimum pump command'") &&
  configHtml.includes('>Main fuel demand</option>') &&
  configHtml.includes('(N1 speed)</option>') && configHtml.includes('(N2 speed)</option>'));
expect('multiple oil systems use explicit pressure and pump bindings',
  channelRegistry.includes('strcmp(purpose, "oil_pressure") && isCoreManagedInputPurpose') &&
  channelRegistry.includes('if (d == Output) return false;') &&
  hwConfig.includes('strcmp(pressureCh->purpose, "oil_pressure") != 0') &&
  hardwareHtml.includes("input: new Set(['n1_speed','n2_speed','tot','tit','oil_temperature'") &&
  hardwareHtml.includes('output: new Set()'));
expect('auxiliary actuator limits follow the explicit primary owner instead of registry order',
  hardware.includes('if (reg.ownsCoreOutput(c))') &&
  hardware.includes('Use the explicit core owner, never the') &&
  !hardware.includes('kind == REG_OUTPUT_COOLING_FAN && g_registryOutputPlan.coolingFan < 0') &&
  channelRegistry.includes('Several %s outputs are fitted; select one primary device'));
expect('wet glow uses only its dedicated actuator while pilot fuel remains independent',
  !hardware.includes('pilotFuelCount') &&
  !hardware.includes('pairedOutputOwned') &&
  hardware.includes('Wet-glow fuel output failed to initialize'));
expect('normal sequence ignition cleanup is exact while emergency cuts remain category-wide',
  sequenceIgnition.includes('sequenceIgnitionMask') &&
  sequenceIgnition.includes('RulesEngine::applyActuatorDemand') &&
  sequenceIgnition.includes('ed.igniter2On = false') &&
  abIgnite.includes('setSequenceIgnitionTracked(outputIndex, true)') &&
  sequenceActions.includes('const clearIgnition=') && sequenceActions.includes("for(const id of [...ignition])write(byId(id),0,'exit'") &&
  sequenceState.includes('resolveSequenceActions(tab,seq)') &&
  main.includes('cutCombustionAndStarterNow()'));
expect('FinalStop waits for every selected fitted shaft or the configured timeout',
  finalStop.includes('(required & fittedShafts()) == required') &&
  finalStop.includes('(!needN1 || (n1Valid && n1 <= rpmZeroThreshold))') &&
  finalStop.includes('(!needN2 || (n2Valid && n2 <= rpmZeroThreshold))') &&
  finalStop.includes('const bool delayEnded = elapsed >= timeoutMs') &&
  configCpp.includes('validInt(sd["final_stop_speed_source"], 0, 3)') &&
  sequenceHtml.includes("l:'Timer only'"));
expect('Developer Mode keeps the full config locked and opens only the RUNNING PATCH window',
  configCpp.includes('return active;') &&
  web.includes('liveWindowBeforeGate') && web.includes('liveWindowAfterGate') &&
  web.includes('return ed.mode == SysMode::RUNNING && (ed.devMode || ed.liveTuning);') &&
  web.includes('_liveTuningOpen(patchEdBeforeGate)') && web.includes('_liveTuningOpen(patchEdAfterGate)') &&
  web.includes('(!_liveTuningOpen(EngineData::instance()) ||'));
expect('live tuning is opened by the user for one run and never unlocks bench or safety bypass',
  main.includes('ed.liveTuning = ed.mode == SysMode::RUNNING && pkt.iParam != 0;') &&
  /static void enterRunning\(\) \{[\s\S]{0,300}ed\.liveTuning\s*=\s*false;/.test(main) &&
  (main.match(/liveTuning/g) || []).length === 2);
const liveValues = read('src/system/LiveValues.cpp');
{
  // The simulator must offer status fields only where the firmware has them.
  const web = read('src/system/web/WebServer.cpp'), mock = read('tools/ui_mock_server.mjs');
  const from = (text, start, end) => text.slice(text.indexOf(start), text.indexOf(end, text.indexOf(start)));
  const real = from(web, '_server.on("/api/status"', 'req->send(resp)');
  const keys = [...from(mock, "url.pathname === '/api/status'", '});').matchAll(/\b([a-z_]+): /g)].map(match => match[1]);
  expect('simulated status fields exist in the firmware', keys.length > 3 && keys.every(key => key === 'ok' || real.includes(`\\"${key}\\"`)));
  expect('each boot starts a different block of Wi-Fi addresses',
    web.includes('(EngineData::instance().bootCount % 22) * 11') && web.includes('IPAddress(192, 168, 4, firstLease)'));
}
expect('live controller numbers are checked completely before any of them is applied',
  liveValues.includes('const char* refused = walk(live, false);') &&
  liveValues.includes('return !refused && commit ? walk(live, true) : refused;') &&
  configSerialize.includes('if (LiveValues::apply(values, false)) return false;'));
expect('live tuning cannot reverse a controller or change one that stops the engine',
  liveValues.includes('active->actuator == RulesEngine::REQUEST_SHUTDOWN || active->actuator == RulesEngine::REQUEST_FAULT') &&
  ['inputMin, next.inputMax', 'targetInputMin, next.targetInputMax', 'targetLow, next.targetHigh', 'outputMin, next.outputMax']
    .every(ends => liveValues.includes('next.' + ends)));
expect('a live oil target stays above the low-pressure limit',
  liveValues.includes('next.targetCentiBar <= next.lowPressureCentiBar') &&
  liveValues.includes('next.targetHighCentiBar <= next.lowPressureCentiBar'));
expect('a fuel ceiling cannot change in Reduced-Power Mode while the engine runs',
  web.includes('if (activePatch && EngineData::instance().limpMode &&') &&
  web.includes(`(!patch["throttle"]["idle_max_pct"].isNull() || !patch["limp_mode"].isNull())`));
expect('live calibration refuses every sensor that the engine control uses',
  liveValues.includes('if (const char* blocked = LiveValues::calibrationBlocked(*found)) return blocked;') &&
  ['torqueForProtectionOrControl()', 'p1ForProtectionOrControl()', 'p2ForProtectionOrControl()', 'safetyFuelPressLow',
    'c.currentMaxAmps > 0.0f', 'registry.ownsCoreOutput(c)', 'uses(rule.sensor)', 'uses(rule.targetSensor)', 'uses(block.sensor)']
    .every(use => liveValues.includes(use)) &&
  !/"(oil_pressure|n1_speed|n2_speed|tot|tit|flame|throttle|idle|battery_voltage|oil_temperature)"/.test(liveValues));
expect('live values never write flash while the engine runs',
  !/LittleFS|save\(|persist/.test(liveValues.replaceAll('requestSave(', '')) &&
  configCpp.includes('bool ok = save(s_saveHardware);'));
expect('active Developer Mode accepts only narrow atomic controller tuning',
  web.includes('_runtimeTuningPatchAllowed') &&
  web.includes('only fields marked Applies live may be changed') &&
  main.includes('Hardware::applyLiveControllerTuning()') &&
  main.includes('_configApplyDeferred = false') &&
  hardware.includes('inline void applyLiveControllerTuning()'));
expect('bench-test timing is edited only from Tools',
  !configHtml.includes("id:'bench', title:'Bench Test Timing'") &&
  toolsHtml.includes('openTestSettings(id)'));
expect('hardware loading cannot clear a platform storage-fault START lock',
  hwConfig.includes('!PcbProfileManager::faulted() && !bootState.configStorageFault') &&
  !hwConfig.includes('EngineData::instance().configStorageFault = false'));
expect('PCB profile parsing tokenizes its owned payload without duplicating strings',
  pcbProfileManager.includes('parsePayload(uint8_t* payload') &&
  pcbProfileManager.includes("reinterpret_cast<char*>(payload), length"));
expect('boot settings load applies the filtered tree without a duplicate JSON arena',
  configCpp.includes('JsonVariantConst workDoc = fullDoc[SECTION]') &&
  !configCpp.includes('workDoc.set(fullDoc[SECTION])') &&
  configSerialize.includes('void Config::_fromDoc(JsonVariantConst doc'));
expect('thermistor calibration explains the configured divider orientation',
  calibrationHtml.includes('ntc-divider-note') && calibrationHtml.includes('ntc_pullup: registryOil.ntc_pullup'));
expect('reduced-power cap discloses automatic safety-feedback activation',
  configHtml.includes('by the ECU after it loses a sensor that an enabled protection or controller needs') &&
  configHtml.includes('A high value also allows high fuel with that sensor lost') &&
  toolsHtml.includes('turns this on by itself if it loses a sensor that an enabled protection or shaft controller needs'));
expect('afterburner-only save warnings require fitted afterburner hardware',
  configHtml.includes("hasActualAfterburnerHardware() &&") &&
  configHtml.includes("Number(gv(cfg, 'afterburner', 'flame_mode')) === 2"));
expect('release changelog covers the source firmware version',
  changelog.includes(`## [${version.match(/OT_VERSION\s+"([^"]+)"/)[1].endsWith('-dev') ? 'Unreleased' : version.match(/OT_VERSION\s+"([^"]+)"/)[1]}]`));
expect('phase-two HIL records the live DUT firmware version',
  phase2Hil.includes('self.firmware_before = self.dut.data().get("fw_version"') &&
  !phase2Hil.includes('"firmware": "1.9.2"'));
expect('sequence backing allocation fails into a repairable START lockout',
  main.includes('new (std::nothrow) IBlock*') &&
  main.includes('Cannot start: sequence memory allocation failed'));
expect('bounded web JSON serialization measures once and calls ArduinoJson',
  web.includes('const size_t required = measureJson(doc)') &&
  web.includes('return serializeJson(doc, buf, len);') &&
  web.includes('return _serializeJsonBounded(doc, buf, len);') &&
  !/_serializeJsonBounded\([^)]*\)\s*\{[\s\S]{0,350}return _serializeJsonBounded/.test(web));
expect('TX and Classic RX are reserved before Wi-Fi; S3 RX is allocated only for requests',
  web.includes('#if defined(CONFIG_IDF_TARGET_ESP32S3)') &&
  web.includes('using WebRxBuffer = char[24576]') &&
  web.includes('using WebRxBuffer = char[16384]') &&
  web.includes('using WebTxBuffer = char[16384]') &&
  web.includes('using WebTxBuffer = char[12288]') &&
  web.includes('static WebRxBuffer* _allocateWebRxStorage(size_t bytes = sizeof(WebRxBuffer))') &&
  !web.includes('heap_caps_malloc(sizeof(WebRxBuffer)') &&
  web.includes('class ClassicRxWorkspaceLoan') &&
  web.includes('g_webRxStorage = _allocateWebRxStorage()') &&
  web.includes('#if !defined(OT_PLATFORM_ESP32S3)\n    g_webRxStorage = _allocateWebRxStorage();\n#endif') &&
  web.includes('if (!g_webTxStorage\n#if !defined(OT_PLATFORM_ESP32S3)\n        || !g_webRxStorage') &&
  web.includes('if (needsStorage) candidate = _allocateWebRxStorage();') &&
  web.includes('if (s_backgroundRxLoan || uploadInProgress)') &&
  web.includes('g_webRxLen = 0;') &&
  web.includes('released = g_webRxStorage;') &&
  web.includes('if (released) heap_caps_free(released);') &&
  (web.match(/heap_caps_malloc\(sizeof\(WebTxBuffer\)/g) || []).length === 1 &&
  main.includes('deferNetworking ? WebServer::prepare() : WebServer::begin()') &&
  main.includes('Web server unavailable - physical engine control remains available') &&
  !main.includes('if (!webServerReady)') &&
  !web.includes('static char   g_webRxBuf[16384]') &&
  !web.includes('static char   g_webTxBuf[16384]'));
expect('PCB networking waits for driver initialization and keeps a repair UI timeout',
  main.includes('ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(2000))') &&
  main.includes('if (_deferredNetworkTask && (PcbPowerStage::ready() || PcbPowerStage::faulted()))') &&
  main.indexOf('PcbPowerStage::service(EngineData::instance().watchdogReady)') <
    main.indexOf('xTaskNotifyGive(_deferredNetworkTask)'));
expect('maximum legal hardware JSON is streamed independently of fixed web scratch buffers',
  web.includes('new (std::nothrow) StreamedJsonResponse()') &&
  web.includes('_sendWorkspaceSnapshot(req, doc);') &&
  web.includes('HardwareConfig::toJson(doc, true)') &&
  web.includes('_configUploadError = total > CONFIG_UPLOAD_MAX') &&
  web.includes('index != _configUploadBytes || index > total || len > total - index') &&
  !web.includes('current hardware exceeds rollback buffer'));
expect('large hardware calibration merges without serialized web-buffer snapshots', (() => {
  const patchRoute = web.slice(web.indexOf('// PATCH /api/hardware'), web.indexOf('// GET /api/ecu_config'));
  return patchRoute.includes('HardwareConfig::toJson(current)') &&
    patchRoute.includes('HardwareConfig::validateJson(current, registry)') &&
    patchRoute.includes('_releaseLiveTelemetryWorkspace()') &&
    patchRoute.includes('completeRegistrySnapshot') &&
    patchRoute.includes('current.overflowed()') &&
    patchRoute.includes('HardwareConfig::saveUnified(preserveStoredSettings)') &&
    !patchRoute.includes(': HardwareConfig::save()') &&
    !patchRoute.includes('HardwareConfig::toJson(g_webTxBuf') &&
    !patchRoute.includes('_serializeJsonBounded(current');
})());
expect('rejected hardware patches leave the active registry alone when candidate memory is available', (() => {
  const patchRoute = web.slice(web.indexOf('// PATCH /api/hardware'), web.indexOf('// GET /api/ecu_config'));
  return patchRoute.includes('const bool borrowsLiveRegistry = !candidate;') &&
    patchRoute.includes('candidate ? candidate.get() : &HardwareConfig::channelRegistry') &&
    patchRoute.includes('if (borrowsLiveRegistry) _scheduleRestart("hardware validation rollback")') &&
    patchRoute.indexOf('candidate.reset();') < patchRoute.indexOf('HardwareConfig::applyValidatedJsonRuntimeOnly(current)');
})());
expect('oversized hardware patches use the engine-file staging window and transfer their apply gate once', (() => {
  const patchRoute = web.slice(web.indexOf('// PATCH /api/hardware'), web.indexOf('// GET /api/ecu_config'));
  return patchRoute.includes('total >= sizeof(WebRxBuffer)') &&
    patchRoute.includes('_openConfigUpload(req, total, true)') &&
    patchRoute.includes('_appendConfigUpload(req, data, len, index, total)') &&
    patchRoute.includes('deserializeJson(patch, body)') &&
    patchRoute.includes('applyLease.claim(staged)') &&
    patchRoute.includes('applyLease.handoff()') &&
    web.includes('if (_configUploadOwner == req) _finishConfigUpload();');
})());
expect('calibration writes pause and drain compact telemetry before maintenance allocation',
  webApp.includes('async function withGlobalTelemetryPaused') &&
  webApp.includes('_telemetryPauseDepth > 0') &&
  webApp.includes('window.OTWithTelemetryPaused = withGlobalTelemetryPaused') &&
  calibrationHtml.includes('window.OTWithTelemetryPaused(save)'));
expect('hardware persistence rejects valid-looking ArduinoJson overflow prefixes',
  (hwConfig.includes('ok &= !section.overflowed()') ||
   (hwConfig.includes('const bool hardwareOverflowed = section.overflowed()') &&
    hwConfig.includes('ok &= !hardwareOverflowed') &&
    hwConfig.includes('settingsOverflowed = section.overflowed()') &&
    hwConfig.includes('ok &= !settingsOverflowed'))) &&
  !hwConfig.includes('bool HardwareConfig::save()'));
expect('rules and custom conditions accept thrust plus addressable generic I2C channels',
  configCpp.includes('return HardwareConfig::inputSensorForId(id)') && hwConfig.includes('return 27;') &&
  hwConfig.includes('case 27: return HardwareConfig::hasThrust') &&
  configCpp.includes('!RulesEngine::supportedSensor(rules[i].sensor)') &&
  rulesEngine.includes('sensor <= MAVLINK_THROTTLE || ControlVariables::isHandle(sensor) || ChannelRegistry::isInputSensor(sensor)') &&
  hwConfig.includes('ChannelRegistry::channelAddressable(HardwareConfig::channelRegistry.inputs[idx])') &&
  configCpp.includes('return ChannelRegistry::channelAddressable(out) &&') &&
  hwConfig.includes('case 27: return "thrust_main"') &&
  hwConfig.includes('for (uint8_t i = 0; i <= 27; ++i)') &&
  hwConfig.includes('"stop_switch", "thrust"') &&
  configCpp.includes('HardwareConfig::isSensorConfigured(r.sensor)') &&
  main.includes('HardwareConfig::isSensorConfigured(def->sensor)'));
expect('afterburner flame availability accepts local and shared-I2C detector adapters',
  hwConfig.includes('c.driver == ChannelRegistry::I2cDigital || c.driver == ChannelRegistry::I2cAnalog') &&
  hwConfig.includes('ChannelRegistry::channelAddressable(c)') &&
  hwConfig.includes('hasAbFlame = true'));
expect('hardware saves a recursive page-owned patch without restoring unrelated settings',
  hardwareState.includes('function mergeHardwareEdits(') &&
  hardwareState.includes('function mergeHardwareRegistryRows(') &&
  hardwareState.includes("(key === 'inputs' || key === 'outputs')") &&
  hardwareSave.includes('mergeHardwareEdits(_loadedHardwareCfg, saveCfg, {})') &&
  hardwareSave.includes("OTSavePatch('/api/hardware?source=hardware',hardwarePatch,true,expectedEcu)") &&
  read('data_src/ui_dialog.js').includes("method:'PATCH'") &&
  read('data_src/ui_dialog.js').includes('body:JSON.stringify(patch)') &&
  !hardwareSave.includes("fetch('/api/ecu_config?source=hardware'") &&
  web.includes('const bool hardwarePagePatch') &&
  web.includes('Config::autoFillNewlyEnabledSafety(prevSafOilT, prevSafFP'));
expect('hardware reboot recap includes every editable registry calibration and routing field',
  hardwareSave.includes("['i2c_address','device_channel'].includes(key)) return driver >= 8") &&
  hardwareSave.includes("key === 'analog_divider'") &&
  hardwareSave.includes("['analog_zero_mv','analog_mv_per_unit'].includes(key)") &&
  hardwareSave.includes("key === 'calibration_points'") &&
  hardwareSave.includes("['loadcell_gain','loadcell_rate_sps','loadcell_zero','loadcell_n_per_count','lever_arm_m'].includes(key)") &&
  hardwareSave.includes("['minimum_flow_l_min','flow_input'].includes(key)") &&
  hardwareSave.includes("if (key === 'has_current') return true") &&
  hardwareSave.includes("value.map(p => `${Number(p.raw)} -> ${Number(p.value)}`"));
expect('I2C digital inputs use active polarity without ignored range or AB inversion fields',
  hardwareCatalog.includes("if (['flame','ab_flame'].includes(registryDerivedPurpose(direction,c))) return ''") &&
  hardwareCatalog.includes('if (d === 0 || d === 8)') &&
  hardwareCatalog.includes('const activeStateEditor = (d === 8') &&
  hardwareSave.includes("!['flame','ab_flame'].includes(registryDerivedPurpose(direction, channel))"));
expect('all ADC threshold inputs keep hysteresis inside the selected threshold rails',
  channelRegistry.includes('const bool thresholdInput') &&
  channelRegistry.includes('c.digitalHysteresisRaw > 2U * railDistance') &&
  hardwareCatalog.includes('const maxHysteresisRaw = Math.max(0,Math.min(2047,2*Math.min(thresholdRaw,4095-thresholdRaw)))') &&
  calibrationHtml.includes('digital_threshold_raw: thr, digital_hysteresis_raw: hysteresis'));
expect('main and afterburner flame use the same registry threshold contract',
  hardware.includes('struct RegistryThresholdLatch') &&
  hardware.includes('return AdcThreshold::logicalValue(state, activeHigh) >= 0.5f') &&
  !hardware.includes('ed.flameSensorRaw > Config::flameThreshold') &&
  hardwareCatalog.includes("['flame','ab_flame'].includes(purpose)") &&
  calibrationHtml.includes("registryCalibrationPatch('flame'") &&
  calibrationHtml.includes('function renderAdcSwitchCalibration') &&
  calibrationHtml.includes('id="fuelpump-min-tools"') &&
  calibrationHtml.includes('id="ab-flame-threshold-tools"'));
expect('pitch governor begins from the live sequencer demand',
  governor.includes('_pitchCurrent = constrain(ed.propPitchDemand, 0.0f, 1.0f)'));
expect('both boot loaders filter their unified JSON subtree and lock out oversized files',
  configCpp.includes('DeserializationOption::Filter(filter)') &&
  configCpp.includes('ecu_config.json is too large - START inhibited') &&
  hwConfig.includes('Stored config is too large - START inhibited') &&
  !hwConfig.includes('Stored config is too large - regenerating compiled defaults'));
const enterStandbyBody = main.slice(
  main.indexOf('static void enterStandby()'),
  main.indexOf('static void enterAbortStandby()'));
expect('entering STANDBY releases every temporary actuator-tool timer',
  ['_fuelPrimeUntilMs', '_oilPrimeUntilMs', '_oilCalibrationUntilMs', '_ignTestUntilMs', '_ign2TestUntilMs',
   '_startTestUntilMs', '_idleTestUntilMs', '_oilScavTestUntilMs',
   '_coolFanTestUntilMs', '_airstarterTestUntilMs', '_bleedValveTestUntilMs',
   '_glowTestUntilMs', '_fuelPump2TestUntilMs', '_abSolTestUntilMs',
   '_abPumpTestUntilMs', '_starterEnTestUntilMs', '_propPitchTestUntilMs',
   '_registryOutputTestUntilMs'].every(name =>
     new RegExp(`${name}\\s*=\\s*0;`).test(enterStandbyBody)));
expect('oil calibration owns a bounded output independent of the manual oil command',
  main.includes('deadlineExpired(now, _oilCalibrationUntilMs)') &&
  main.includes('deadlineAfter(millis(), 6000UL)') &&
  calibrationHtml.includes("cmd:'SET_OIL_CAL_PCT'") &&
  !calibrationHtml.includes("cmd:'SET_OIL_PCT'") &&
  calibrationHtml.includes('if (!_oilDutyPending) send()'));
expect('paired input-card calibration and settings are committed together',
  calibrationHtml.includes("saveChannelCalibration(hardwarePatch, 'calibration', configPatch, expectedEcu, expectedBoot)") &&
  web.includes('Config::saveStagedJsonCandidate(stagedSettingsLen, true)') &&
  web.includes('combined settings validation rollback'));
expect('calibration writes require the ECU whose setup was loaded',
  calibrationHtml.includes('hardware.ecu !== settings.ecu') &&
  calibrationHtml.includes('calibrationEcuChanged = true;') &&
  calibrationHtml.includes('OTSaveConfigPatch(patch, expectedEcu, expectedBoot)') &&
  calibrationHtml.includes("saveChannelCalibration(patch, '', null, expectedEcu, expectedBoot)") &&
  calibrationHtml.includes('OTSaveHardwarePatch(patch, source, settings, ecu, boot)') &&
  calibrationHtml.includes('OTSaveConfigPatch({live:{calibration}}, ecu, boot)') &&
  ['/api/config", HTTP_PATCH', '/api/hardware", HTTP_PATCH', '/api/ecu_config", HTTP_POST'].every(route => {
    const handler = web.indexOf(route);
    return handler >= 0 && web.slice(handler, handler + 450).includes('if (_rejectWrongConfigEcu(req, index)) return;');
  }));
expect('all configured I2C engine outputs participate in pre-start readiness, including cooling fans',
  hardware.includes('!strcmp(p, "cooling_fan")') &&
  hardware.includes('unavailableEngineI2cOutput()'));
expect('starter and ignition loss do not fault an established run but fuel and cooling outputs do',
  hardware.includes('strcmp(p, "starter") && strcmp(p, "starter_enable")') &&
  hardware.includes('strcmp(p, "igniter") && strcmp(p, "ab_igniter")') &&
  hardware.includes('unavailableRunningCriticalI2cOutput()'));
expect('canonical oil NTC applies an optional registry table without losing hardware health checks',
  hardware.includes('channel.temperatureInterface == 4 && channel.usesCalibrationPoints()') &&
  hardware.includes('ed.oilTempHealthy = ed.oilTempHealthy && isfinite(calibrated)') &&
  hardware.includes('registryAnalogPhysicalInput(ed.oilTempRaw, channel)'));
expect('captured oil-temperature points persist as the same bounded monotonic registry curve',
  calibrationHtml.includes("[0,4].includes(Number(registry.temp_interface || 0))") &&
  calibrationHtml.includes('const points = curve.map(p=>({raw:Math.round(p.raw),value:p.b}))') &&
  calibrationHtml.includes("registryCalibrationPatch('oil_temperature', fields)") &&
  calibrationHtml.includes("ntc_use_point_table:true") &&
  calibrationHtml.includes("ntc_use_point_table:false"));
expect('local registry oil pressure is sampled directly instead of circularly mirroring itself',
  !hardware.includes('ed.registryInputValue[i] = ed.oilPressure') &&
  !hardware.includes('return 6;') &&
  hardware.includes('ed.oilPressure = ed.registryInputValue[oilPressAnalog]'));
const thrustPurposeDrivers = (hardwareCatalog.match(/value:'thrust',label:'Thrust',role:'thrust',drivers:\[([^\]]+)\]/)?.[1] || '').split(',').map(Number);
expect('canonical torque and thrust consume one registry sample across analog and I2C adapters',
  hardware.includes('const bool registryOwnsTorque') &&
  hardware.includes('ed.torque = ed.registryInputValue[torqueRegistry]') &&
  hardware.includes('ed.thrust = ed.registryInputValue[thrustRegistry]') &&
  hwConfig.includes('thrust->driver == ChannelRegistry::I2cAnalog') &&
  [1,9,10].every(driver => thrustPurposeDrivers.includes(driver)));
expect('NTC tables cannot consume the electrical fault rails and threshold-only flame cards do not advertise curves',
  channelRegistry.includes('c.calibrationRaw[0] == 0') &&
  channelRegistry.includes('c.calibrationRaw[c.calibrationPointCount - 1] >= 4095') &&
  channelRegistry.includes('!strcmp(c.role, "flame")') &&
  hardwareCatalog.includes("if (String(c?.role||'') === 'flame') return false"));
expect('calibration PATCH uses the actual persisted channel id after purpose-based lookup',
  calibrationHtml.includes('id:String(card.id)') &&
  calibrationHtml.includes("registryCalibrationPatch('torque',") &&
  !calibrationHtml.includes("registryCalibrationPatch('torque_main',"));
expect('calibration settings save only changed fields and cannot overwrite a stale full snapshot',
  calibrationHtml.includes('window.OTSaveConfigPatch(patch, expectedEcu, expectedBoot)') &&
  webApp.includes("OTSavePatch('/api/config',patch,true,expectedEcu,expectedBoot)") &&
  read('data_src/ui_dialog.js').includes("method:'PATCH'") &&
  !webApp.includes("const engineResponse = await fetch('/api/ecu_config', {cache:'no-store'});") &&
  !webApp.includes('merge(engine.settings, patch);') &&
  !calibrationHtml.includes("fetch('/api/config').then"));
expect('session logging settings patch only their owned fields',
  logHtml.includes('const patch = {') &&
  logHtml.includes('const session_log = {interval_ms:Math.round(') &&
  logHtml.includes('!OTConfigEqual(value, _sessionSettingsBaseline?.[section]?.[key])') &&
  logHtml.includes('window.OTSaveConfigPatch(patch, expectedEcu)') &&
  logHtml.includes('sessionSettingsPatch(draft)'));
expect('coolant pressure offers the same local and shared-I2C analog adapters as other pressure sensors',
  hardwareCatalog.includes("{value:'coolant_pressure',label:'Coolant pressure',role:'pressure',drivers:[1,9]"));
expect('sequence saves send only page-owned setting and hardware patches',
  sequenceHtml.includes('loadedHwCfg = cloneSequenceJson(hwCfg)') &&
  sequenceHtml.includes('loadedCfg = cloneSequenceJson(cfg)') &&
  sequenceHtml.includes('const expectedEcu = window.OTConfigEditor.requireEcu()') &&
  sequenceHtml.includes("OTSavePatch('/api/config', settingsPatch, false, expectedEcu)") &&
  sequenceHtml.includes("OTSaveHardwarePatch(hardwarePatch, 'sequence', settingsPatch, expectedEcu)") &&
  sequenceHtml.includes('sequenceSettingsPatch(loadedCfg, cfg)') &&
  sequenceHtml.includes('of Object.values(CONFIG_SECTIONS)') &&
  !sequenceHtml.includes("fetch('/api/ecu_config', {method:'POST'"));
expect('sequence endpoint-type changes cannot reinterpret Boolean commands as proportional demands',
  sequenceHtml.includes("previousMeta?.mode === meta.mode ? actionStoredValue(row, previousDisplay) : 0") &&
  sequenceHtml.includes("previousMeta?.mode === meta.mode ? actionStoredValue(row, previous) : 0"));
expect('controller topology changes initialize semantically new output values safely',
  configHtml.includes('rule.on_value = 0;') &&
  configHtml.includes('if (previousTarget && target && wasRelay !== isRelay)'));
expect('all configuration editors protect unsaved changes during navigation',
  sequenceHtml.includes("window.addEventListener('beforeunload', event => {") &&
  configHtml.includes("window.addEventListener('beforeunload', event => {") &&
  hardwareHtml.includes("window.addEventListener('beforeunload', event => {"));
expect('generic shared-I2C channels are first-class custom-block and simple-control channels',
  sequenceHtml.includes('if (!registryChannelInstalled(c)) return;') &&
  sequenceHtml.includes('if (list.some(sensor => !sensor.virtual && sensor.source === c.id)) return;') &&
  sequenceHtml.includes("if (!registryChannelInstalled(c) || String(c.mirror_of || '') || registryOutputCoreBound(c)) return;") &&
  configHtml.includes('function simpleControlInputs()') &&
  configHtml.includes('function simpleControlOutputs()'));
expect('configured I2C drain and purge valves participate in device-loss guards',
  hardware.includes('!strcmp(p, "purge_valve") || !strcmp(p, "drain_valve")'));
expect('Sequence retains exact named input references while keeping semantic output owners',
  sequenceHtml.includes('def.condition?.exact_input') &&
  sequenceHtml.includes('SEQUENCE_CORE_OUTPUT_PURPOSES') &&
  hwConfig.includes('def.exactInput ? -1'));
expect('every main-engine shutdown entry handles an empty shutdown sequence',
  (main.match(/if \(_shutdownCount == 0\) \{[^{}]*enterStandby\(\);[^{}]*return;\s*\}\s*g_sequencer\.startSequence\(_shutdownBlocks/g) || []).length === 3);
expect('a standby fault cancels temporary outputs without starting shutdown actions',
  /ed\.faultLatched = true;[\s\S]*?if \(ed\.mode == SysMode::STANDBY\) \{[^}]*ed\.dryOilStopActive = false;\s*enterStandby\(\);[^}]*return;\s*\}\s*if \(ed\.mode == SysMode::FAULT\) return;/.test(
    main.slice(main.indexOf('static void enterFaultShutdown() {'), main.indexOf('static void checkPcbPowerStageFault() {'))));
expect('STOP-input and startup-sequence faults publish stable fault identities',
  main.includes('g_safety.setExternalFault("STOP_INPUT_LOST")') &&
  main.includes('g_safety.setExternalFault("STARTUP_SEQUENCE_FAULT")') &&
  main.includes('Startup sequence fault at %s'));
expect('web START readiness mirrors canonical STOP health and registry inhibit checks',
  web.includes('ed.stopSwitchConfigured && !ed.stopSwitchHealthy') &&
  web.includes('const char* role = strcmp(channel.purpose, "generic")') &&
  web.includes('channel.installed && PressureSafety::blocksStart(role,') &&
  web.includes('ed.registryInputHealthy[i], ed.registryInputValue[i] >= 0.5f, hw.safetyLowOil)') &&
  read('src/system/PressureSafety.h').includes('(!healthy || active)'));
expect('every remappable core actuator is parked before peripheral attachment',
  hardware.includes('parkProportional(hw.hasCoolFan') &&
  hardware.includes('parkProportional(hw.hasBleedValve') &&
  hardware.includes('parkProportional(hw.hasPropPitch') &&
  hardware.includes('parkProportional(hw.hasOilPump, hw.oilPumpPin, hw.oilPumpType, hw.oilPumpActiveH, !hw.oilPumpActiveH)') &&
  hardware.includes('driveInactive(hw.igniterPin, hw.igniterActiveH)') &&
  hardware.includes('driveInactive(hw.glowPlugPin, hw.glowPlugActiveH)'));
expect('registry-owned proportional starter gates use one writer and pass readiness',
  hardware.includes('if (registryOutputManaged(output) && output.pin >= 0) return;') &&
  hardware.includes('if (!starterEnable || starterEnable->driver == ChannelRegistry::Relay)') &&
  hardware.includes('if (!airStarter || airStarter->driver == ChannelRegistry::Relay)') &&
  hardware.includes('if (!output || output->driver == ChannelRegistry::Relay)'));
expect('physical-output activity follows the real core owner and accepts neutral parked pitch',
  outputActivity.includes('const bool core = reg.ownsCoreOutput(c) || reg.boundToCoreOutput(c)') &&
  outputActivity.includes('if (!strcmp(p, "bleed_valve"))') &&
  hwConfig.includes('strlcpy(output.purpose, "bleed_valve", sizeof(output.purpose))') &&
  outputActivity.includes('demand >= parked - 0.001f && demand <= parked + 0.001f') &&
  outputActivity.includes('return index < ChannelRegistry::MAX_OUTPUT_CHANNELS'));
expect('pitch park zero survives serialization and hardware-save restart handoff',
  channelRegistry.includes('c.safeDemand != 0.0f || !strcmp(c.purpose, "prop_pitch")') &&
  web.includes('float parkedPitch = HardwareConfig::hasPropPitch ? 1.0f : 0.0f') &&
  web.includes('EngineData::instance().propPitchDemand = parkedPitch'));
expect('firmware and Hardware UI enforce fixed-Off boot demand for core engine outputs',
  channelRegistry.includes('const bool fixedOffAtBoot') &&
  channelRegistry.includes('!fixedOffAtBoot || c.safeDemand == 0.0f') &&
  channelRegistry.includes('!strcmp(c.purpose, "pilot_fuel")') &&
  hardwareRegistryView.includes("['ab_valve','pilot_fuel'].includes(purpose)") &&
  hardwareRegistryView.includes('Core engine outputs must initialize Off'));
expect('external conditioned AB flame mode is accepted from UI through runtime',
  configHtml.includes("{v:3,l:'Externally conditioned flame level'}") &&
  configCpp.includes('validInt(ab["flame_mode"], 0, 3)') &&
  configCpp.includes('if (abFlameMode < 0 || abFlameMode > 3)') &&
  abFlameConfirm.includes('case 3:'));
expect('advanced controller selectors and tuning use the normal save-time range contract',
  configCpp.includes('const char* limiterModes[]') &&
  configCpp.includes('pullback_n1_mode') && configCpp.includes('pullback_egt_lookahead_ms') &&
  configCpp.includes('validNumber(th["rpm_accel_filter"], 0.02f, 1.0f)') &&
  configCpp.includes('validInt(di["idle_mode"], 0, 1)') &&
  configCpp.includes('validNumber(di["learn_rate"], 0.0f, 1.0f)') &&
  /validIntFields\(ab, 0, 2, \{[^}]*"torch_guard_mode"[^}]*\}/.test(configCpp));
expect('both sensor-based AB evidence modes require usable feedback before fuel',
  main.includes('const bool flameSensorMode = Config::abFlameMode == 0 || Config::abFlameMode == 3') &&
  main.includes('const bool flameInputReady = !flameSensorMode || ed.abFlameHealthy') &&
  main.includes('WAITING FOR FLAME FEEDBACK') &&
  main.includes('WAITING FOR FLAME INPUT OFF'));
expect('AB arm requirement applies to manual FIRE in web and ECU core',
  web.includes('HardwareConfig::abRequiresArmSwitch && !ed.abArmSwitchOn') &&
  web.includes('Afterburner arm switch is not active') &&
  main.includes('(!HardwareConfig::abRequiresArmSwitch || ed.abArmSwitchOn)'));
expect('AB arm permission remains enforced after every trigger path starts',
  main.includes('if (!armPermitted) {') &&
  main.includes('if (ed.abMode != ABMode::Off && ed.abMode != ABMode::ShuttingDown)\n            enterABShutdown();'));
expect('bounded absolute output timers cannot alias the inactive zero sentinel at millis rollover',
  main.includes('static unsigned long deadlineAfter(unsigned long now, unsigned long durationMs)') &&
  main.includes('return deadline ? deadline : 1UL;') &&
  main.includes('_emergencyShutdownUntilMs = deadlineAfter(millis(), 10000UL);') &&
  !main.includes('_startTestUntilMs = millis() +'));
expect('temporary actuator tools and extra cooldown have one mutually exclusive owner',
  main.includes('if (EngineData::instance().extraCooldownActive) return true;') &&
  main.includes('if (anyToolTimerActive()) break;') &&
  main.includes('if (standbyLike && !anyToolTimerActive()) {\n                // fParam gives calibration tools fractional-percent control;') &&
  toolsHtml.includes("btn.disabled = forcedOff || !modeOk || (ecActive && !isToggle)") &&
  toolsHtml.includes("cooldownLocked ? 'Locked · cooldown'"));
expect('starter test countdown includes the configured starter-enable lead time',
  toolsHtml.includes('function starterEnableDelayMs()') &&
  toolsHtml.includes("tool?.id === 'START_TEST' ? starterEnableDelayMs() : 0") &&
  toolsHtml.includes('const runDurationMs = toolRunDurationMs(tool);') &&
  toolsHtml.includes("id === 'START_TEST' ? starterEnableDelayMs() : 0") &&
  toolsHtml.includes('starter enable ON, wait ${sec(delay)} s, then') &&
  toolsHtml.includes('sec(t.durationMs + delay)'));
expect('starter-enable settling delay is editable, persisted, and bounded',
  hardwareCatalog.includes('function registryStarterEnableSubcard(c)') &&
  hardwareCatalog.includes("setAct('starter_en','delay_ms',+this.value)") &&
  hwConfig.includes('if (!intRange(item, "delay_ms", 0, 30000)) return false;') &&
  hwConfig.includes('starterEnDelayMs = constrain(starterEnDelayMs, 0, 30000);') &&
  hwConfig.includes('sen["delay_ms"] = starterEnDelayMs;'));
expect('disabling pitch governing releases coarse-safe pitch retained after feedback loss',
  governor.includes('_wasActive || (usePropPitch && _pitchCurrent > 0.0f)') &&
  governor.includes('_releasing = usePropPitch && _pitchCurrent > 0.0f;') &&
  governor.includes('float maxStep      = twoPositionPitch ? 1.0f'));
expect('starter-enable qualification accepts millis zero as a valid start timestamp',
  hardware.includes('const bool starterEnableQualified = starterEnableRequested && starterEnableHealthy;') &&
  hardware.includes('starterEnableQualified &&\n             millis() - starterEnableSinceMs') &&
  !hardware.includes('starterEnableQualified && starterEnableSinceMs &&'));
expect('engine run accounting uses explicit lifecycle state instead of timestamp zero',
  main.includes('static bool          _runTimingActive       = false;') &&
  main.includes('_runTimingActive   = true;') &&
  main.includes('if (_runTimingActive) {') &&
  web.includes('ed.mode == SysMode::RUNNING && !ed.benchMode && !ed.devMode'));
expect('automatic relight trigger and extra cooldown use explicit idempotent state',
  safety.includes('if (!_relightLatched &&') &&
  safety.includes('_relightLatched = true;') &&
  main.includes('if (pkt.iParam > 0 && !ed.extraCooldownActive)') &&
  main.includes('} else if (pkt.iParam <= 0) {'));
expect('combustion-loss shutdown and automatic relight are independent monitors',
  safety.includes('Independent combustion-loss protection') &&
  safety.includes('Config::relightEnabled') &&
  safety.includes('_relightTriggerLost(ed)') &&
  safety.includes('_trigger("FLAMEOUT")') &&
  main.includes('g_safety.setExternalFault("RELIGHT_FAILED")') &&
  configHtml.includes('How Relight Is Triggered') &&
  configHtml.includes('does not enable, disable, or delay the separate combustion-loss shutdown protection'));
expect('I2C loss recheck treats millis zero as a valid failure timestamp',
  i2cManager.includes('bool lossActive;') &&
  i2cManager.includes('d->lossActive = true;') &&
  i2cManager.includes('d->lossActive = false;') &&
  lossRecheck.includes('lossSinceMs, bool lossActive') &&
  lossRecheck.includes('return lossActive &&'));
expect('flight recorder run summary uses explicit run lifecycle state',
  flightRecorder.includes('FlightRecorder::_runActive') &&
  flightRecorder.includes('_runActive = true;') &&
  flightRecorder.includes('if (!_runActive) return;') &&
  flightRecorder.includes('_runActive = false;'));
expect('flight recorder event snapshots and run summaries omit unfitted sensors',
  flightRecorder.includes('if (hw.hasN1Rpm)') &&
  flightRecorder.includes('if (hw.hasTot)') &&
  flightRecorder.includes('if (HardwareConfig::hasN1Rpm && s_runN1Seen)') &&
  flightRecorder.includes('if (HardwareConfig::hasTot && s_runTotSeen)') &&
  (flightRecorder.match(/appendFittedSensorFields\(buf, sizeof\(buf\), n\)/g) || []).length === 4);
expect('flight recorder run peaks reject unhealthy samples and omit never-valid fields',
  flightRecorder.includes('hw.hasN1Rpm && ed.n1Healthy') &&
  flightRecorder.includes('hw.hasN2Rpm && ed.n2Healthy') &&
  flightRecorder.includes('hw.hasTot && ed.totHealthy') &&
  flightRecorder.includes('hw.hasTit && ed.titHealthy') &&
  flightRecorder.includes('hw.hasOilPress && ed.oilHealthy') &&
  flightRecorder.includes('if (s_runOilSeen)'));
expect('governor handoff and ownership labels reset across non-operating modes',
  hardware.includes('if (mode != SysMode::RUNNING && mode != SysMode::STARTUP) {\n            governorHandoffWasActive = false;') &&
  main.includes('const bool controllersMayOwn = ownerEd.mode == SysMode::STARTUP ||') &&
  main.includes('if (controllersMayOwn && !strncmp(ownerEd.governorControllerState') &&
  main.includes('if (controllersMayOwn && !strncmp(ownerEd.idleControllerState'));
expect('AB fuel and shutdown ignition have a final actuator-boundary invariant',
  hardware.includes('inline void applyAfterburnerCombustionInvariant()') &&
  hardware.includes('const bool fuelPermitted = ed.abMode == ABMode::Igniting ||') &&
  hardware.includes('if (!strcmp(purpose, "ab_valve") || !strcmp(purpose, "ab_pump"))') &&
  hardware.includes('ed.abMode == ABMode::ShuttingDown || ed.abMode == ABMode::Fault') &&
  hardware.includes('applyAfterburnerCombustionInvariant();'));
expect('only an authorized main-engine relight can regain ignition after the AB cutoff', (() => {
  const finalize = main.slice(main.indexOf('Hardware::updateActuators([]()'), main.indexOf('PcbPowerStage::service(', main.indexOf('Hardware::updateActuators([]()')));
  return finalize.includes('ed.mode == SysMode::RUNNING && !ed.faultShutdownActive &&') &&
    finalize.includes('!ed.dryOilStopActive && !_emergencyShutdownActive') &&
    finalize.includes('if (_relightActive)') &&
    finalize.includes('if (ed.manualRelightActive)') &&
    finalize.includes('commandConfiguredIgnitionOutput(Config::relightOutputId,') &&
    finalize.includes('commandConfiguredIgnitionOutput(Config::manualRelightOutputId,') &&
    hardware.indexOf('applyAfterburnerCombustionInvariant();') < hardware.indexOf('finalizeDemands();');
})());
expect('output channels remain multi-instance while one explicit card owns each built-in controller',
  channelRegistry.includes('if (d == Output) return false;') &&
  hardwareRegistryView.includes('output: new Set()') &&
  hardware.includes('const bool coreOwner = reg.ownsCoreOutput(c);') &&
  hardware.includes('case REG_OUTPUT_FUEL_SHUTOFF: if (coreOwner)') &&
  hardware.includes('case REG_OUTPUT_PROP_PITCH: if (coreOwner)'));
expect('duplicate-purpose output UI shares firmware ownership and keeps auxiliary settings independent',
  channelRegistry.includes('An explicit advanced binding is the clearest statement') &&
  hardwareCatalog.includes('function registryOutputOwnsCorePurpose(c)') &&
  hardwareCatalog.includes('return registryOutputOwnsCorePurpose(c) ? registryCoreActuatorPurposeKey(c) :') &&
  hardwareRegistryView.includes('const engineActuatorPurpose = registryCoreActuatorPurposeKey(c);'));
expect('adding an auxiliary output cannot reset the established primary controller settings',
  hardwareRegistryActions.includes('if (existing === 0) resetRegistryPurposeDefaults(_registryAddDirection, purpose);'));
expect('PWM timing is constrained by real timer capability in firmware and Hardware UI',
  channelRegistry.includes('static bool pwmTimingValid(uint32_t frequency, uint8_t resolution)') &&
  channelRegistry.includes('static constexpr uint32_t LEDC_CLOCK_HZ = 40000000UL') &&
  channelRegistry.includes('static constexpr uint32_t LEDC_CLOCK_HZ = 80000000UL') &&
  channelRegistry.includes('frequency * (1UL << resolution) <= LEDC_CLOCK_HZ') &&
  hwConfig.includes('ChannelRegistry::pwmTimingValid(glow["fuel_freq_hz"] | 1000') &&
  hardwareCatalog.includes("cfg?.platform === 'esp32s3' ? 40000000 : 80000000") &&
  hardwareRegistryView.includes('PWM timing is not achievable'));
expect('LEDC capacity includes proportional starter-enable and air-starter registry outputs',
  hwConfig.includes('const bool registryOwnedProportional =') &&
  hwConfig.includes('!strcmp(channel.purpose, "starter_enable")') &&
  hwConfig.includes('!strcmp(channel.purpose, "air_starter")') &&
  hwConfig.includes('!PcbProfileManager::isPowerPin(channel.pin) && (registryOwnedProportional ||'));
expect('control-loop pacing recalculates its fractional wait after yielding',
  main.includes('const uint32_t elapsedAfterYieldUs = micros() - loopStartUs;') &&
  main.includes('waitUs = elapsedAfterYieldUs < targetPeriodUs'));
expect('glow PWM has one canonical timing authority while wet-glow fuel keeps its independent timer',
  hardwareCatalog.includes('PWM carrier frequency (Hz)') &&
  hardwareCatalog.includes('Pilot-fuel delay (seconds)') &&
  hardwareCatalog.includes("setAct('glow_plug','fuel_freq_hz'") &&
  !hardwareCatalog.includes("setAct('glow_plug','freq_hz'"));
expect('web START timeout cancels unclaimed work and the ECU discards every canceled request',
  commandQueue.includes('claimPendingResult(uint32_t requestId)') &&
  commandQueue.includes('cancelPendingResult(uint32_t requestId)') &&
  main.includes('!CommandQueue::beginExecution(pkt,millis())') &&
  read('src/system/CommandQueue.cpp').includes('const bool claimed=claimPendingResult(packet.requestId)') &&
  (web.match(/CommandQueue::cancelPendingResult\(requestId\)/g) || []).length === 1 &&
  web.includes('_handleStartRequest(req, false)') &&
  web.includes('_handleStartRequest(req, true)') &&
  web.includes('ECU core did not claim START in time; request canceled') &&
  web.includes('ECU core did not claim reduced-power START in time; request canceled'));
expect('session files use durable START identities without overwriting restored logs',
  sessionLogger.includes('SessionFiles::nextSessionNumber(Config::startAttemptCount') &&
  read('src/system/SessionFiles.cpp').includes('const uint32_t nextStored = highestStored + 1U'));
expect('session rollover preserves the previous RAM backlog and rejects malformed short CSV rows',
  sessionLogger.includes('if (_startPending || _endPending || _open) {') &&
  sessionLogger.includes('if (!rowComplete) {') &&
  sessionLogger.includes('if (wrote < 0 || (size_t)wrote >= available) rowComplete = false;'));
expect('disabled session capture does not reserve the Classic capture storage',
  !/SessionLogger::begin\(\)[\s\S]{0,300}std\.malloc/.test(sessionLogger) &&
  sessionLogger.indexOf('Config::sessionLogMask == 0 && _registryCaptureCount == 0') <
    sessionLogger.indexOf('heap_caps_malloc(bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT)'));
expect('completed session capture returns its row queue memory',
  sessionLogger.includes('std::free(storage);') &&
  (sessionLogger.match(/_releaseCaptureStorage\(\);/g) || []).length >= 2);
expect('pending reboot releases and freezes automation ownership so a rule cannot strand the restart',
  /if \(!WebServer::rebootPending\(\) && Config::profileMatch && !EngineData::instance\(\)\.configLocked\)\s+RulesEngine::evaluate\(\);/.test(main) &&
  main.includes('Rule ownership was released above'));
expect('reset recovery follows settled physical demand instead of command intent alone',
  main.includes('if (OutputActivity::anyPhysicalDemand(false)) ResetRecovery::markActive();') &&
  main.indexOf('Hardware::updateActuators([]()') <
    main.indexOf('if (OutputActivity::anyPhysicalDemand(false)) ResetRecovery::markActive();') &&
  hardware.indexOf('finalizeDemands();') < hardware.indexOf('g_actThrottle->set(mainFuelApplied);') &&
  !main.includes('if (mayEnergizeOutput(pkt.cmd)) ResetRecovery::markActive();'));
expect('output re-purpose and removal preserve explicit ownership and stable numeric references',
  hardwareRegistryActions.includes('if (!otherOwner) {') &&
  hardwareRegistryActions.includes('function shiftRegistryNumericHandlesAfterRemoval(') &&
  hardwareRegistryActions.includes('shiftRegistryNumericHandlesAfterRemoval(item.direction, item.index, rows.length);') &&
  hardwareRegistryActions.includes("shiftRegistryNumericHandlesAfterRemoval(direction, index, r[direction + 's'].length);"));
expect('bleed, fan and scavenge On/Off telemetry derives from canonical demand',
  web.includes('RelayDemand::requested(ed.bleedValveDemand)') &&
  web.includes('RelayDemand::requested(ed.coolFanDemand)') &&
  web.includes('RelayDemand::requested(ed.oilScavengeDemand)') &&
  !engineData.includes('bleedValveOpen') &&
  !engineData.includes('coolFanOn') &&
  !engineData.includes('oilScavengeOn'));
expect('central runtime data has no write-only AB adapter or protected-throttle mirrors',
  !engineData.includes('abFlameAdapter') &&
  !engineData.includes('protectedThrottleDemand') &&
  !hardware.includes('abFlameAdapter') &&
  !read('src/engine/controllers/ThrottleSlew.h').includes('protectedThrottleDemand'));
expect('full telemetry defers without a conflict when the bounded response workspace is busy',
  web.includes('bool allowDeferredSnapshot = false') &&
  web.includes('{\\"_snapshot_deferred\\":true}') &&
  web.includes('_sendBorrowedWebRxJson(req, g_webTxBuf, written, 200, true);') &&
  webApp.includes('async function loadDashboardSnapshot(attempt = 0)') &&
  webApp.includes('data?._snapshot_deferred') &&
  webApp.includes('loadDashboardSnapshot(attempt + 1)'));
expect('both targets drop low-heap reads without freeing the active receive callback',
  web.includes('#if defined(OT_PLATFORM_ESP32) || defined(OT_PLATFORM_ESP32S3)') &&
  web.includes('request->method() == HTTP_GET &&') &&
  web.includes('(_configReadBusy() || _maintenanceUploadInProgress() ||') &&
  web.includes('const uint32_t minimumHeap = apiRead ? 24576 : 8192;') &&
  web.includes('const uint32_t minimumBlock = apiRead ? 8192 : 2048;') &&
  web.includes('ESP.getFreeHeap() < minimumHeap || ESP.getMaxAllocHeap() < minimumBlock)') &&
  web.includes('LargeReadBudget::busy()') &&
  web.includes('const bool largeReplyBusy = snapshotRead && LargeReadBudget::busy();') &&
  web.includes('if (request && request->method() == HTTP_GET && largeReplyBusy)') &&
  web.includes('Another snapshot is being sent; retry shortly') &&
  !web.includes('!g_webTxStorage || largeReplyBusy ||') &&
  web.includes('request->dropResponseAfterReceive();') &&
  web.includes('req->dropResponseAfterReceive();') &&
  buildPatches.includes('_sent = true;\n  _client->setRxTimeout(1);') &&
  !web.includes('req->client()->close()'));
expect('dependency header-retention patch is idempotent across repeated builds',
  buildPatches.includes('if retain_needed in text:') &&
  buildPatches.includes('elif retain_previous in text:') &&
  buildPatches.includes('elif retain_all in text:'));
expect('both targets use the bounded transfer workspace for large config reads',
  web.includes('Settings can exceed 7 KB') &&
  web.includes('_sendLargeReadJson(req, g_webTxBuf, n);') &&
  !web.includes('#if defined(OT_PLATFORM_ESP32S3)\n        _sendLargeReadJson(req, g_webTxBuf, n);\n#else\n        _sendOwnedJson(req, g_webTxBuf, n);'));
expect('completed bounded log views release their read gate before TCP keep-alive teardown',
  /FlightRecorder::unlockLog\(\);\s*_sendLargeReadJson\(req, g_webTxBuf, used\);\s*_releaseLogRead\(req\);/.test(web) &&
  (web.match(/_releaseLogRead\(req\);/g) || []).length >= 3);
expect('complete engine restores separate portable value checks from uploaded-hardware dependencies',
  configCpp.includes('return validateSettingsDoc(doc, false);') &&
  configCpp.includes('bool Config::validateRuntimeHardwareDependencies()') &&
  web.includes('HardwareConfig::applyValidatedJsonRuntimeOnly(*hwDoc);') &&
  web.includes('if (!Config::resolveRuleHandlesForHardware() ||') &&
  web.includes('!Config::validateRuntimeHardwareDependencies())'));
expect('Classic engine restore parses staged settings after releasing the receive workspace',
  web.includes('Parse directly from the staged file') &&
  web.includes('heap_caps_free(g_webRxStorage);') &&
  web.includes('deserializeJson(*uploadedSettings, stagedSettings)'));
expect('abandoned large read responses cannot strand same-tab page navigation',
  web.includes('A new same-tab read must supersede that response') &&
  web.includes('const bool uploadInProgress = g_webRxOwner && !g_webRxResponseLease &&') &&
  web.includes('g_webRxOwner = req;'));
expect('the Windows connection check gets its exact answers, never a redirect',
  web.includes('"/connecttest.txt", HTTP_GET, [](AsyncWebServerRequest* req) { req->send(200, "text/plain", "Microsoft Connect Test"); }') &&
  web.includes('"/ncsi.txt", HTTP_GET, [](AsyncWebServerRequest* req) { req->send(200, "text/plain", "Microsoft NCSI"); }'));
expect('captive DNS answers on the network task and can never block it',
  !/#include <(DNSServer|AsyncUDP)\.h>/.test(web) && web.includes('CaptiveDns::start(activeIp)') &&
  !/xQueue|xSemaphore|malloc\(|portMAX_DELAY/.test(fs.readFileSync(path.join(root, 'src/system/web/CaptiveDns.cpp'), 'utf8')));
const keptHeaders = read('tools/pio_s3_dynconfig.py').split('retain_needed = """')[1].split('"""')[0];
expect('every request header that the firmware reads survives the header filter',
  [...web.matchAll(/(?:hasHeader|req->header|getHeader)\("([^"]+)"/g)].every(([, name]) => keptHeaders.includes(`"${name}"`)));
expect('the iPhone sign-in window gets the portal page, only its background check gets Success',
  web.includes("if (!isAppleProbe(req)) s_portalSeen =") && web.includes('shift < 32 && isAppleProbe(req)') &&
  read('src/system/web/PortalPage.h').length < 4096);
const transmitGuard = read('src/system/web/ApTransmitGuard.cpp');
expect('a Wi-Fi driver that stops sending is restarted alone, never together with the ECU',
  web.includes('if (!_hwRebootPending) ApTransmitGuard::tick(millis());') &&
  transmitGuard.includes('esp_wifi_stop()') && transmitGuard.includes('esp_wifi_start()') &&
  !/esp_restart|ESP\.restart|_scheduleRestart/.test(transmitGuard) &&
  read('platformio.ini').includes('-Wl,--wrap=esp_wifi_init') &&
  transmitGuard.includes('bounded.dynamic_tx_buf_num = 16'));
expect('session logging keeps usable target-aware filesystem headroom',
  sessionLogger.includes('LittleFS.totalBytes() / 8U') &&
  sessionLogger.includes('SESSION_MIN_RESERVE_BYTES = 32 * 1024') &&
  sessionLogger.includes('SESSION_MAX_RESERVE_BYTES = 150 * 1024') &&
  sessionLogger.includes('SESSION_MAX_RESERVE_BYTES = EventLogSpace::SAVE_HEADROOM_BYTES + 4 * 1024') &&
  /if \(_freeCheckDue \|\| nowMs - _lastFreeCheckMs >= SESSION_FREE_CHECK_MS\)[\s\S]*?_evictOldSessions\(\);[\s\S]*?_lastFreeCheckMs = millis\(\);\s*}\s*if \(_lowSpaceDropActive\)/.test(sessionLogger) &&
  flightRecorder.includes('millis() - lastFailedDrainMs < 5000U') &&
  sessionLogger.includes('return min(SESSION_MAX_RESERVE_BYTES') &&
  flightRecorder.includes('const size_t reserveBytes = EventLogSpace::eventReserve(SessionLogger::reserveBytes(), limitBytes);') &&
  flightRecorder.includes('EventLogSpace::canAppend(freeBytes, reserveBytes, logBytes, RING_SLOT_LEN)') &&
  flightRecorder.includes('EventLogSpace::shouldCompact('));
expect('a lost Classic transfer buffer never blocks ordinary saves until a restart',
  web.includes('candidateCapacity = max(needed, size_t(1024));') &&
  web.includes('if (g_webRxLen + len < g_webRxCapacity)') &&
  web.includes('if (g_webRxCapacity < sizeof(WebRxBuffer))') &&
  /!_maintenanceUploadInProgress\(\) &&\s*!ConfigApplyGate::busy\(\)\) \{\s*lastRxRestore = now;\s*if \(_activeAssetResponses\(\) == 0\) _restoreIdleWebRx\(\);/.test(web) &&
  !web.includes('ECU needs more free memory to restore this engine file') &&
  !web.includes('web RX workspace recovery'));
expect('a Classic settings save builds the merge in its own workspace and never saves a partial one',
  (() => { const h = web.slice(web.indexOf('_server.on("/api/config", HTTP_PATCH'), web.indexOf('_server.on("/api/theme"'));
    const merge = h.indexOf('_mergeJsonObject(');
    return h.includes('JsonWorkspaceAllocator settingsWorkspace(g_webTxBuf, sizeof(g_webTxBuf)') &&
      h.includes('_freeDataHeap() >= bytes + 6144') && !h.includes('serializeJson(patch, g_webTxBuf') &&
      h.indexOf('if (current.overflowed()) {', merge) > merge &&
      h.indexOf('if (current.overflowed()) {', merge) < h.indexOf('Config::validateJson(current)'); })() &&
  web.includes('if (ConfigApplyGate::busy()) return false;'));
expect('data-memory limits do not count Classic instruction RAM',
  web.includes('_freeDataHeap() < minimumData || _largestDataBlock() < minimumDataBlock') &&
  !/if \(ESP\.getFreeHeap\(\) < (8192|16384|24576)/.test(web) &&
  configCpp.includes('heap_caps_get_largest_free_block(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL) < 4096'));
expect('commands never wait for the transfer buffer that a save borrows',
  (() => { const h = web.slice(web.indexOf('_server.on("/api/command", HTTP_POST'), web.indexOf('_server.on("/api/session/all"'));
    return h.includes('_collectCommandBody(req, data, len, index, total)') && !h.includes('_appendWebRx') && !h.includes('g_webRxBuf') &&
      !h.includes('g_webTxBuf'); })());
expect('idle event snapshots honor the disabled toggle in both STANDBY and FAULT and omit absent channels',
  flightRecorder.includes('ed.mode == SysMode::STANDBY || ed.mode == SysMode::FAULT') &&
  flightRecorder.includes('if (idleMode && !Config::logStandby) return;') &&
  flightRecorder.includes('if (hw.hasN1Rpm)') &&
  flightRecorder.includes('if (hw.hasTot)') &&
  flightRecorder.includes('if (hw.hasThrottle)'));
expect('Classic compact v2 sends every numerical and binary channel in one bounded response',
  web.includes('static size_t _buildCompactTelemetry(') &&
  web.includes('measured > COMPACT_TELEMETRY_MAX') &&
  web.includes('doc["cv"] = 2;') &&
  web.includes('auto iv = doc["iv"].to<JsonArray>();') &&
  web.includes('auto ov = doc["ov"].to<JsonArray>();') &&
  !web.includes('const uint8_t thisGroup = group++ & 0x03u;') &&
  web.includes('size_t n = _buildCompactTelemetry(\n            g_webTxBuf'));
expect('dashboard compact telemetry has one in-flight request and a bounded timeout',
  webApp.includes('document.hidden || _telemetryPauseDepth > 0 || _restFallbackInFlight || _telemetryTextInFlight') &&
  webApp.includes('const timeout = setTimeout(() => controller.abort(), 1800);') &&
  webApp.includes("fetch('/api/telemetry'") &&
  webApp.includes('_restFallbackInFlight = false;'));
expect('rare telemetry text is revisioned outside the 3 Hz numerical frame',
  web.includes('doc["tr"] = textRevision;') &&
  web.includes('_server.on("/api/telemetry_text"') &&
  webApp.includes("fetch('/api/telemetry_text'") &&
  webApp.includes('requestTelemetryTextRevision'));
expect('calibration live fields use compact telemetry without repeated full snapshots',
  web.includes('q.add(ed.abFlameRaw)') &&
  webApp.includes('throttle_input_us:v[15]') &&
  webApp.includes('idle_input_us:v[16]') &&
  webApp.includes('ab_flame_raw:v[72]') &&
  calibrationHtml.includes('async function nextCalibrationFrame()') &&
  calibrationHtml.includes("calibrationFrames.addEventListener('sample', onSample, {once:true});") &&
  calibrationHtml.includes("classList.contains('connected') === true") &&
  !/function _captureInputAverage[\s\S]{0,500}fetch\('\/api\/data'\)/.test(calibrationHtml));
expect('compact percentages retain the displayed tenth-percent digit',
  web.includes('ed.mainFuelAppliedDemand * 1000.0f') &&
  web.includes('OutputActivity::logicalDemand(HardwareConfig::channelRegistry.outputs[i], i, ed) * 1000.0f') &&
  web.includes('ed.registryInputValue[i] * 1000.0f') &&
  webApp.includes('throttle_effective:Number(v[20])/1000') &&
  webApp.includes('demand:Number(percent)/1000'));
expect('calibration presents physical ADC voltages while preserving raw storage',
  calibrationHtml.includes("return Number(raw) * adcReferenceMv(channel) / 4095.0") &&
  calibrationHtml.includes('function adcRawFromMv(mv, channel)') &&
  calibrationHtml.includes('Number(c?.driver) === 9 ? Number(c.i2c_reference_mv ?? 3300) : 3300') &&
  calibrationHtml.includes('ADC pin voltage') &&
  calibrationHtml.includes("digital_threshold_raw:threshold") &&
  !calibrationHtml.includes('>Raw ADC<'));
expect('dashboard sparklines sample browser state at 1 Hz for a 30-second window',
  webApp.includes('const SPARK_LEN = 30;') &&
  webApp.includes('const SPARK_SAMPLE_PERIOD_MS = 1000;'));
expect('normal dashboard and calibration telemetry use a uniform 3 Hz compact HTTP path',
  webApp.includes('return LIVE_TELEMETRY_PERIOD_MS;') &&
  webApp.includes('const period = Math.max(LIVE_TELEMETRY_PERIOD_MS, desiredPullPeriodMs());') &&
  webApp.includes('setInterval(restTelemetryFallbackNow, period);'));
const webAssetCommit = web.slice(web.indexOf('static bool _commitWebAssetGeneration()'),
                                web.indexOf('static const char* _limitedStartRejectReason()'));
expect('web bundle rolls back until the completion marker is readable and verified',
  webAssetCommit.includes('ok = _writeWebAssetMarker() && _verifyWebAssetMarker()') &&
  webAssetCommit.indexOf('_verifyWebAssetMarker()') < webAssetCommit.indexOf('_discardWebAssetBackups()') &&
  web.includes('_verifyWebAssetMarker(WEB_ASSET_MARKER_BACKUP)') &&
  web.includes('if (!_webAssetsComplete && LittleFS.exists(WEB_ASSET_MARKER_BACKUP))'));
const webAssetUpload = web.slice(web.indexOf('_server.on("/api/web_asset_chunk"'),
                                web.indexOf('const bool ok = _commitWebAssetGeneration();'));
expect('web asset upload leases belong only to an admitted body and release on disconnect',
  webAssetUpload.indexOf('Another web asset chunk is in progress') < webAssetUpload.indexOf('_assetUploadOwner = req;') &&
  webAssetUpload.indexOf('Unexpected web asset chunk or offset') < webAssetUpload.indexOf('_beginIdleMaintenanceWriteWindow()') &&
  webAssetUpload.includes('if (_assetUploadOwner == req) _finishAssetUpload();') &&
  webAssetUpload.indexOf('if (_assetUploadOwner != req) return;') < webAssetUpload.indexOf('_assetTempFile.write(data, len)'));
expect('web assets and JSON replies declare the server one-response lifecycle',
  (web.match(/addHeader\("Connection", "close"\)/g) || []).length >= 3 &&
  !web.includes('addHeader("Connection", "keep-alive")') &&
  web.includes('do not invite') &&
  web.includes('State the actual one-response lifecycle') &&
  buildPatches.includes('Let the HTTP peer retire completed'));
expect('Hardware uses its sufficient one-hertz REST status path without competing websocket ownership',
  hardwareState.includes("fetch('/api/telemetry'") &&
  hardwareState.includes('setInterval(refreshHardwareStatus, 1000)') &&
  hardwareState.includes('return window.OTReadJson(url, {attempts});') &&
  read('data_src/ui_dialog.js').includes('Math.min(timeoutMs, remaining)') &&
  hardwareHtml.includes('const loaded = await loadHardware();') &&
  hardwareHtml.includes('if (loaded) startStatusPoll();') &&
  !hardwareState.includes('new WebSocket('));
expect('sequence device selectors group purpose matches and auto-select only a sole suggested output',
  sequenceRules.includes("group('Suggested', suggested)") &&
  sequenceRules.includes("group('Other fitted outputs', other)") &&
  sequenceRules.includes('if (!target && suggested.length === 1)') &&
  sequenceRules.includes('hwCfg[deviceTargetSeqKey(tab)][idx] = target;') &&
  sequenceRules.includes("return suggested.length === 1 ? String(suggested[0].id || '') : '';"));
expect('ignition sequence targets remain limited to fitted ignition devices',
  sequenceRules.includes("(!isIgnitionBlock(bname) || purposes.includes(String(channel.purpose || '')))") &&
  main.includes('!ignitionOutputPurpose(output->purpose)') &&
  main.includes('isIgnitionTargetBlock(names[i]) &&'));
expect('Sequence uses the engine status endpoint and Tools use compact telemetry without local websockets',
  sequenceRules !== undefined &&
  read('data_src/pages/sequence-runtime.js').includes("fetch('/api/status'") &&
  !read('data_src/pages/sequence-runtime.js').includes('new WebSocket(') &&
  toolsHtml.includes("fetchJsonWithTimeout('/api/telemetry', 3000)") &&
  !toolsHtml.includes('new WebSocket('));
expect('factory auxiliary-output bindings use the fitted registry IDs',
  hwConfig.includes('"primary_scavenge_pump", "scavenge_pump"') &&
  hwConfig.includes('"primary_cooling_fan", "cooling_fan"') &&
  hwConfig.includes('"primary_bleed_valve", "bleed_valve"') &&
  !hwConfig.includes('"primary_scavenge_pump", "oil_scavenge_main"') &&
  !hwConfig.includes('"primary_cooling_fan", "cooling_fan_main"') &&
  !hwConfig.includes('"primary_bleed_valve", "bleed_valve_main"'));
expect('oil controller JSON snapshots own IDs before runtime arrays are reset',
  read('src/system/HardwareConfigSerialize.cpp').includes('o["id"] = JsonString(l.id);'));
expect('fresh factory sequences expose simple device commands as editable Set Output blocks',
  hwConfig.includes('auto modernizeDefaultActions =') &&
  hwConfig.includes('strlcpy(names[i], "SetOutput"') &&
  hwConfig.includes('enter[i][0].setTarget(outputId)') &&
  hwConfig.includes('modernizeDefaultActions(startupSeq, startupSeqLen, startupEnterActions);') &&
  hwConfig.includes('modernizeDefaultActions(shutdownSeq, shutdownSeqLen, shutdownEnterActions);') &&
  hwConfig.includes('modernizeDefaultActions(abSeq, abSeqLen, abEnterActions);') &&
  hwConfig.includes('modernizeDefaultActions(abShutSeq, abShutSeqLen, abShutEnterActions);'));
expect('general SPI thermocouple registry inputs own and sample a real driver',
  hardware.includes('g_registryThermocouple[ChannelRegistry::MAX_INPUT_CHANNELS]') &&
  hardware.includes('new (std::nothrow) MAX6675TempSensor') &&
  hardware.includes('new (std::nothrow) MAX31855TempSensor') &&
  hardware.includes('new (std::nothrow) MAX31856TempSensor') &&
  hardware.includes('ed.registryInputSampleSeq[i] = sensor->sampleSequence()'));
expect('buzzer owns a reserved LEDC channel and never uses the shared Arduino tone task',
  hardware.includes('ledcAttachChannel(hw.buzzerPin, 1237, 7, BUZZER_LEDC_CHANNEL)') &&
  hardware.includes('inline void buzzerTone(uint32_t frequency)') &&
  hardware.includes('inline void buzzerOff()') &&
  !main.includes('tone(HardwareConfig::buzzerPin') &&
  !main.includes('noTone(HardwareConfig::buzzerPin'));
expect('operator input health uses the tested endpoint-window policy',
  hardware.includes('const bool operatorPot = ChannelRegistry::isOperatorPosition(c)') &&
  hardware.includes('OperatorAdc::healthy(raw, c.minValue, c.maxValue)') &&
  hardware.includes('OperatorAdc::position(value, ed.registryInputValue[i], ed.registryInputHealthy[i])'));
expect('an automatic STOP repeat is marked and cannot end starter cooling in SHUTDOWN',
  web.includes('OTCommand::STOP, 0.0f, req->hasParam("repeat")') &&
  /ed\.mode == SysMode::SHUTDOWN\) \{\s*(?:\/\/[^\n]*\s*)*if \(pkt\.iParam\) break;\s*cutCombustionAndStarterNow\(\)/.test(main) &&
  fs.readFileSync(path.join(root, 'data_src', 'theme.js'), 'utf8').includes("sent>1&&url==='/api/stop'?url+'?repeat=1':url"));
expect('one rejected operator sample keeps the last good position on GPIO and I2C inputs',
  /operatorPot && !healthy &&\s*OperatorAdc::keepLast\(ed\.registryInputHealthy\[i\], now, ed\.registryInputSampleMs\[i\]\)\) continue;/.test(hardware) &&
  fs.readFileSync(path.join(root, 'src/hal/i2c/I2CDeviceManager.h'), 'utf8').includes('!OperatorAdc::keepLast(_valid[i], millis(), _sampleMs[i])'));
expect('low-temperature ADC smoothing uses valid sample history and leaves raw counts available',
  hardware.includes('if (ChannelRegistry::isSlowAnalogTemperature(c))') &&
  hardware.includes('else if (g_registryInputFlags[i] & REG_INPUT_SLOW_ANALOG_TEMPERATURE)') &&
  hardware.includes('AnalogReading::smooth(value, ed.registryInputValue[i], ed.registryInputHealthy[i], 0.6f)') &&
  hardware.includes('ed.oilTempRaw = ed.registryInputRaw[oilTempAnalog]'));
expect('session deletion waits for final rows and verifies stable per-file removal',
  web.includes('static bool _removeAllSessionFiles()') &&
  web.includes('SessionLogger::captureActive() || SessionLogger::queuedRows() > 0') &&
  web.includes('if (!LittleFS.remove(path) || LittleFS.exists(path)) return false;') &&
  web.includes('if (!_removeAllSessionFiles())') &&
  !web.includes('LittleFS.remove(path);\n                } else'));
expect('factory reset reuses verified session deletion before scheduling reboot',
  web.includes('if (!_removeAllSessionFiles()) wipeOk = false;') &&
  web.indexOf('if (!_removeAllSessionFiles()) wipeOk = false;') <
    web.indexOf('_scheduleRestart("factory reset")'));
expect('all configuration loads and saves share backup recovery and reset does not revive it', (() => {
  const reset = web.slice(web.indexOf('_server.on("/api/factory_reset"'), web.indexOf('_scheduleRestart("factory reset")'));
  return [configCpp, hwConfig].every(source =>
    source.includes('ConfigFileTransaction::recoverBackup(LittleFS, PATH)') &&
    source.includes('ConfigFileTransaction::install(LittleFS, TMP_PATH, PATH)')) &&
    reset.includes('ConfigApplyGate::tryBeginWebWrite()') &&
    reset.includes('Config::discardPendingSave()') &&
    reset.indexOf('removeAndVerify(ConfigFileTransaction::backupPath)') <
      reset.indexOf('removeAndVerify(Config::PATH)');
})());
expect('optional factory configuration is staged and verified before replacing the current configuration', (() => {
  const reset = web.slice(web.indexOf('_server.on("/api/factory_reset"'), web.indexOf('_scheduleRestart("factory reset")'));
  const copy = web.slice(web.indexOf('static bool _copyLittleFsFile'), web.indexOf('static bool _removeAllSessionFiles'));
  return reset.includes('_copyLittleFsFile(FACTORY_CONFIG_PATH, stage)') &&
    reset.indexOf('_validFactoryConfigFile(stage)') <
      reset.indexOf('ConfigFileTransaction::install(LittleFS, stage, Config::PATH)') &&
    reset.includes('ConfigFileTransaction::install(LittleFS, stage, Config::PATH)') &&
    !reset.includes('_copyLittleFsFile(FACTORY_CONFIG_PATH, Config::PATH)') &&
    copy.includes('n != requested || dst.write(buf, n) != n') &&
    copy.includes('staged.size() == expected');
})());
expect('event-log clear verifies removal and preserves queued post-clear events on failure',
  flightRecorder.includes('(LittleFS.remove(PATH) && !LittleFS.exists(PATH))') &&
  flightRecorder.includes('s_lastError = 4;') &&
  flightRecorder.includes('Keep the clear request pending') &&
  flightRecorder.indexOf('s_lastError = 4;') <
    flightRecorder.indexOf('s_clearPending = false;', flightRecorder.indexOf('s_lastError = 4;')));
expect('Log UI reports a clear timeout and decodes event clear storage failures',
  logHtml.includes("'event log clear failed'") &&
  logHtml.includes('the result could not be verified. Refresh the event history before retrying.') &&
  logHtml.includes('event history is currently locked.'));

console.log(`Safety regression audit passed (${checks.length} checks).`);
