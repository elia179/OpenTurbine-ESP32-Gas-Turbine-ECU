#include "system/version.h"
#include "system/Diagnostics.h"
#include "Hardware.h"
#include "platform/esp32/PlatformInit.h"
#include "system/Config.h"
#include "system/HardwareConfig.h"
#include "system/SequenceUnits.h"
#include "system/DigitalInputMirror.h"
#include "hal/GpioInputBias.h"
#include "system/HardwareCapabilities.h"
#include "system/FlightRecorder.h"
#include "system/SessionLogger.h"
#include "system/CommandQueue.h"
#include "system/Watchdog.h"
#include "system/web/WebServer.h"
#include "system/MavlinkService.h"
#include "system/RulesEngine.h"
#include "system/ConfigApplyGate.h"
#include "system/FeedbackRequirements.h"
#include "system/OutputActivity.h"
#include "system/pcb/PcbProfileManager.h"
#include "engine/EngineData.h"
#include "engine/FaultEpisodeLatch.h"
#include "hal/RCInput.h"
#include "hal/sensors/SensorProtocolDecode.h"
#include <new>

// ── MAVLink serial output ─────────────────────────────────────
static MavlinkService g_mavlink;
static HardwareSerial _mavSerial(2);  // UART2
// ── Global hardware objects (always compiled in) ──────────────
OT_DECLARE_HARDWARE;

class SetOutputSequenceBlock : public IBlock {
public:
    const char* name() override { return "SetOutput"; }
    BlockResult tick() override { return BlockResult::Complete; }
};
static SetOutputSequenceBlock g_blkSetOutput;

// ── Sequence arrays — built from the ecu_config.json hardware section ─────
// Block name → pointer registry (all sequence blocks)
struct BlockEntry { const char* name; IBlock* blk; };
static const BlockEntry _blockRegistry[] = {
    {"SetOutput",     &g_blkSetOutput},
    // Core sequence blocks
    {"OilPrime",      &g_blkOilPrime},
    {"StarterSpin",   &g_blkStarterSpin},
    {"FlameConfirm",  &g_blkFlameConfirm},
    {"TempConfirm",   &g_blkTempConfirm},
    {"FuelPumpIdle",  &g_blkFuelPumpIdle},
    {"ModifiedIdle",  &g_blkModifiedIdle},
    {"Spool",         &g_blkSpool},
    {"SafetyHold",    &g_blkSafetyHold},
    {"ImmediateCut",  &g_blkImmediateCut},
    {"RPMDrop",       &g_blkRPMDrop},
    {"CooldownSpin",  &g_blkCooldownSpin},
    {"FinalStop",     &g_blkFinalStop},
    // Extended blocks
    {"WaitTOTCool",    &g_blkWaitTOTCool},
    {"WaitForInput",   &g_blkWaitForInput},
    {"WaitForInputOff",&g_blkWaitForInputOff},
    // Advanced / extended hardware blocks
    {"GovernorHold",   &g_blkGovernorHold},
    // Afterburner blocks
    {"ABCheckReady",   &g_blkABCheckReady},
    {"ABIgnite",       &g_blkABIgnite},
    {"ABFlameConfirm", &g_blkABFlameConfirm},
    {"ABStabilize",    &g_blkABStabilize},
};
static constexpr size_t _blockRegistryLen = sizeof(_blockRegistry) / sizeof(BlockEntry);

static bool perSlotBlockName(const char* name) {
    if (!name) return false;
    if (ControllerActivation::blockId(name)) return true;
    static const char* const names[] = {
        "TimedDelay", "IgniterOn", "IgniterOff", "ABIgnOn", "ABIgnOff",
        "FuelOpen", "FuelSolClose",
        "FuelPulse", "StarterEnOn", "StarterEnOff", "StarterOff", "OilPumpOn",
        "OilPumpOff", "CoolFanOn", "CoolFanOff", "AirstarterOn", "AirstarterOff",
        "ABPumpOn", "ABPumpOff", "OilScavengeOn", "OilScavengeOff",
        "DrainValveOpen", "DrainValveClose", "BleedOpen", "BleedClose",
        "FuelPumpRamp", "FuelPump2Set", "FuelPump2On", "FuelPump2Off",
        "ABSolOpen", "ABSolClose", "ThrottleSet",
    };
    for (const char* candidate : names)
        if (!strcmp(candidate, name)) return true;
    return false;
}

// Pointer tables are populated once from the stored configuration. Keeping
// their small backing store on the heap preserves classic ESP32 static DRAM
// for ISR/runtime state without changing either target's sequence capacity.
static IBlock** const _sequenceBlockStorage =
    new (std::nothrow) IBlock*[HardwareConfig::MAX_SEQ_BLOCKS * 4]();
static TimedDelay* const _sequenceDelayStorage =
    new (std::nothrow) TimedDelay[HardwareConfig::MAX_SEQ_BLOCKS * 4]();
static IBlock** const _startupBlocks = _sequenceBlockStorage;
static TimedDelay* const _startupDelays = _sequenceDelayStorage;
class CustomSequenceBlock : public IBlock {
public:
    void bind(const HardwareConfig::CustomBlockDef* def) { _def = def; }
    const char* name() override { return (_def && _def->key[0]) ? _def->key : "CustomBlock"; }
    bool controllerConflict() const override {
        if (!_def) return false;
        for (uint8_t i = _stepIdx; i < _def->stepCount; ++i)
            if (_def->steps[i].type == 0 && RulesEngine::controllerOwner(_def->steps[i].actuator) >= 0) return true;
        return false;
    }


    void onEnter() override {
        _entryMs = millis();
        _stepIdx = 0;
        _stepMs = 0;
        _stepDelayActive = false;
        _whileReleased = false;
        _continued = false;
        _conditionActive = false;
        if (_def) {
            const auto& v=HardwareConfig::variables;
            const bool wait=_def->type==1;
            _limit=v.bounded(ControlVariables::handle(_def->durationSource),
                wait?_def->durationMs:_def->timeoutMs,wait?100:1,600000);
            _stable=v.bounded(ControlVariables::handle(_def->stableSource),_def->stableMs,0,600000);
            _threshold=_def->threshold;
            if (_def->thresholdSource) _threshold=customThresholdToStored(_def->sensor,
                v.bounded(ControlVariables::handle(_def->thresholdSource),
                customThresholdToDisplay(_def->sensor,_threshold),-1e6f,1e6f));
        }
        _entrySensorValid = _def && RulesEngine::sensorReading(_def->sensor, _entrySensorValue);
        clearWaitReason();
    }

    BlockResult tick() override {
        if (!_def || !_def->enabled) return BlockResult::Abort;
        const bool benchMode = EngineData::instance().benchMode;

        if (_def->type == 1) {
            if (benchMode) return BlockResult::Complete;
            setWaitReason(_def->label[0] ? _def->label : _def->key);
            return (millis() - _entryMs) >= _limit ? BlockResult::Complete : BlockResult::Running;
        }

        if (_def->type == 2) {
            if (!_whileReleased) {
                if (benchMode) {
                    _whileReleased = true;
                } else {
                    float threshold = _threshold;
                    if (_def->relativeToEntry) {
                        if (!_entrySensorValid) return waitFailed(false, 0);
                        threshold += _entrySensorValue;
                    }
                    const unsigned long now = millis();
                    const unsigned long elapsed = now - _entryMs;
                    const unsigned long timeout = _limit ? _limit : 30000UL;
                    const bool conditionMet = RulesEngine::sensorConditionMet(_def->sensor, _def->op, threshold);
                    if (conditionMet && !_conditionActive) _conditionSinceMs = now;
                    _conditionActive = conditionMet;
                    const bool stable = conditionMet && (now - _conditionSinceMs) >= _stable;
                    if (!stable || elapsed > timeout) {
                        if (elapsed < timeout) {
                            // Refresh only the display text at 4 Hz. Evaluate the condition every tick.
                            if (!_stepMs || now - _stepMs >= 250) {
                                describeWait();
                                _stepMs = now;
                            }
                            return BlockResult::Running;
                        }
                        if (_def->timeoutAction != 2)
                            return waitFailed(_def->timeoutAction == 1, timeout);
                        _continued = true;
                    }
                    _stepMs = 0;
                    _whileReleased = true;
                    clearWaitReason();
                }
            }
            const auto result = tickSteps();
            return _continued && result == BlockResult::Complete ? BlockResult::TimeoutContinue : result;
        }

        return tickSteps();
    }

    void onExit() override { clearWaitReason(); }

private:
    BlockResult waitFailed(bool fault, unsigned long timeout) {
        auto& ed = EngineData::instance();
        if (ed.mode != SysMode::STARTUP || _afterburnerContext)
            return fault ? BlockResult::Fault : BlockResult::Abort;
        char detail[170];
        describeWait(detail, sizeof(detail), timeout);
        const auto& d = *_def;
        snprintf(ed.faultDescription, sizeof(ed.faultDescription), "%s: %s\n%s: %s",
                 fault ? "STARTUP_WAIT_FAULT" : "STARTUP_ABORT", name(), d.label[0] ? d.label : name(), detail);
        return fault ? BlockResult::WaitFault : BlockResult::WaitAbort;
    }

    void describeWait(char* detail = nullptr, size_t size = 0, unsigned long timeout = 0) {
        const auto& d = *_def;
        const auto& reg = HardwareConfig::channelRegistry;
        const uint8_t idx = d.sensor - ChannelRegistry::INPUT_SENSOR_BASE;
        const auto* input = ChannelRegistry::isInputSensor(d.sensor) && idx < reg.inputCount
            ? &reg.inputs[idx] : nullptr;
        const char* sensor = input && input->name[0] ? input->name : d.sensorId;
        const bool temp = input ? !strcmp(input->role, "temperature") :
            d.sensor == RulesEngine::TOT || d.sensor == RulesEngine::TIT || d.sensor == RulesEngine::OIL_TEMP;
        const char* role = input ? input->role : "";
        const char* unit = temp ? " °C" : customSensorUsesPercent(d.sensor) ? "%" :
            !strcmp(role, "pressure") || d.sensor == RulesEngine::OIL_PRESS || d.sensor == RulesEngine::FUEL_PRESS ||
                d.sensor == RulesEngine::P1 || d.sensor == RulesEngine::P2 ? " bar" :
            !strcmp(role, "speed") || d.sensor == RulesEngine::N1_RPM || d.sensor == RulesEngine::N2_RPM ? " rpm" :
            !strcmp(role, "voltage") || d.sensor == RulesEngine::BATT_V ? " V" :
            !strcmp(role, "flow") || d.sensor == RulesEngine::FUEL_FLOW ? " L/min" :
            !strcmp(role, "torque") || d.sensor == RulesEngine::TORQUE ? " Nm" :
            !strcmp(role, "thrust") || d.sensor == RulesEngine::THRUST ? " N" :
            !strcmp(role, "current") || ChannelRegistry::isOutputCurrentSensor(d.sensor) ||
                (d.sensor >= RulesEngine::GLOW_CURRENT && d.sensor <= RulesEngine::OIL_PUMP_CURRENT) ? " A" : "";
        float value;
        char measured[32] = "unavailable";
        if (RulesEngine::sensorReading(d.sensor, value) && isfinite(value))
            snprintf(measured, sizeof(measured), "%.5g%s", customThresholdToDisplay(d.sensor, d.relativeToEntry ? value - _entrySensorValue : value), unit);
        const char* op = d.op == 1 ? "<" : d.op == 2 ? ">=" : d.op == 3 ? "<=" : d.op == 4 ? "==" : ">";
        char line[80];
        snprintf(line, sizeof(line), "%s%s %s | Target %s %.5g%s",
            sensor, d.relativeToEntry ? " change" : "", measured, op, customThresholdToDisplay(d.sensor, _threshold), unit);
        if (!detail) {
            setWaitReason(line);
            return;
        }
        if (!timeout) {
            snprintf(detail, size, "No valid %s reading at block entry. Cannot measure change.", sensor);
        } else {
            char hold[32] = "";
            if (_stable) snprintf(hold, sizeof(hold), " for %lu ms", (unsigned long)_stable);
            snprintf(detail, size, "Timed out after %.7g s. Required %s%s %s %.5g%s%s. Last %s: %s.",
                timeout / 1000.0, sensor, d.relativeToEntry ? " change" : "", op, customThresholdToDisplay(d.sensor, _threshold), unit, hold,
                d.relativeToEntry ? "change" : "reading", measured);
        }
        setWaitReason(timeout ? line : detail);
    }

    BlockResult tickSteps() {
        while (_stepIdx < _def->stepCount) {
            const auto& step = _def->steps[_stepIdx];
            if (step.type == 1) {
                if (!_stepDelayActive) {
                    _stepMs = millis();
                    _stepDelayActive = true;
                    _stepDuration=HardwareConfig::variables.bounded(ControlVariables::handle(step.source),step.delayMs,10,600000);
                    describeDelay(_stepDuration);
                }
                if ((millis() - _stepMs) < _stepDuration) {
                    return BlockResult::Running;
                }
                clearWaitReason();
                _stepMs = 0;
                _stepDelayActive = false;
                _stepIdx++;
                continue;
            }
            applySequenceActuatorDemand(step.targetId, step.actuator, HardwareConfig::variables.command(
                ControlVariables::handle(step.source),step.actuator,step.value));
            _stepIdx++;
        }
        clearWaitReason();
        return BlockResult::Complete;
    }
    const HardwareConfig::CustomBlockDef* _def = nullptr;
    float _threshold=0;
    uint32_t _limit=0, _stable=0, _stepDuration=0;
    uint8_t _stepIdx = 0;
    unsigned long _entryMs = 0;
    unsigned long _stepMs = 0;
    bool _stepDelayActive = false;
    bool _whileReleased = false;
    bool _continued = false;
    unsigned long _conditionSinceMs = 0;
    bool _conditionActive = false;
    float _entrySensorValue = 0.0f;
    bool _entrySensorValid = false;
};

class IgnitionCommandBlock : public IBlock {
public:
    void bind(const char* blockName, const char* targetId, const char* defaultPurpose) {
        _name = blockName;
        const char* resolved = targetId && targetId[0] ? targetId :
            HardwareConfig::defaultOutputIdForPurpose(defaultPurpose);
        const auto* output = HardwareConfig::channelRegistry.find(resolved, ChannelRegistry::Output);
        _outputIndex = output ? (int8_t)(output - HardwareConfig::channelRegistry.outputs) : -1;
        _target = HardwareConfig::outputActuatorForId(resolved);
    }

    const char* name() override { return _name ? _name : "IgnitionCommand"; }
    int8_t outputTarget() const override { return _target; }

    void onEnter() override {
        if (strcmp(name(), "IgniterOff") == 0 || strcmp(name(), "ABIgnOff") == 0) _setTarget(false);
        else _setTarget(true);
    }

    BlockResult tick() override { return BlockResult::Complete; }

    void onExit() override {}

private:
    void _setTarget(bool on) {
        if (_target < 0) return;
        const float demand = on ? 1.0f : 0.0f;
        RulesEngine::applyActuatorDemand((uint8_t)_target, demand);
        setSequenceIgnitionTracked(_outputIndex, on && demand > 0.0f);
    }

    const char* _name = nullptr;
    int8_t _target = -1;
    int8_t _outputIndex = -1;
};

class TargetedActuatorBlock : public IBlock {
public:
    void bind(const char* blockName, const char* targetId, const char* defaultPurpose,
              float demand) {
        _name = blockName;
        bool activate = false;
        if (const uint16_t id = ControllerActivation::blockId(blockName, &activate)) {
            _mode = activate ? 3 : 4;
            _durationMs = id;
            _target = -1;
            return;
        }
        const char* resolved = targetId && targetId[0] ? targetId :
            HardwareConfig::defaultOutputIdForPurpose(defaultPurpose);
        _target = HardwareConfig::outputActuatorForId(resolved);
        _demand = constrain(demand, 0.0f, 1.0f);
        _mode = 0;
        _completed = false;
        if (!strcmp(blockName, "FuelPulse")) {
            _mode = 1;
            _durationMs = (unsigned long)Config::fuelPulsePulseMs;
            _offMs = (unsigned long)Config::fuelPulseOffMs;
        } else if (!strcmp(blockName, "FuelPumpRamp")) {
            _mode = 2;
            _startDemand = constrain(Config::fp2StartPct / 100.0f, 0.0f, 1.0f);
            _demand = constrain(Config::fp2EndPct / 100.0f, 0.0f, 1.0f);
            _durationMs = (unsigned long)max(Config::fp2RampMs, 1);
        }
    }

    const HardwareConfig::SeqWaitInput* parameters=nullptr;
    void sample(const HardwareConfig::SeqWaitInput& p) {
        if (_mode==1) {
            _durationMs=p.get(0,Config::fuelPulsePulseMs,50,2000);
            _offMs=p.get(1,Config::fuelPulseOffMs,0,5000);
        } else if (_mode==2) {
            _startDemand=p.get(0,Config::fp2StartPct,0,100)/100;
            _demand=p.get(1,Config::fp2EndPct,0,100)/100;
            _durationMs=p.get(2,Config::fp2RampMs,100,60000);
        } else if (!strcmp(name(),"OilPumpOn")) _demand=p.get(0,Config::oilPumpOnPct,0,100)/100;
        else if (!strcmp(name(),"ThrottleSet")) _demand=p.get(0,Config::throttleSetPct,0,100)/100;
        else if (!strcmp(name(),"FuelPump2Set")) _demand=p.get(0,Config::fp2DemandPct,0,100)/100;
    }
    const char* name() override { return _name ? _name : "TargetedActuator"; }
    int8_t outputTarget() const override { return _mode < 3 ? _target : -1; }
    void onEnter() override {
        _entryMs = millis();
        _phaseMs = 0;
        _phase = 0;
        _completed = false;
        if (_mode >= 3) {
            _completed = RulesEngine::controllerCommand((uint16_t)_durationMs, _mode == 3);
            return;
        }
        if (parameters) sample(*parameters);
        if (!strcmp(name(), "OilPumpOff")) EngineData::instance().oilTargetBar = 0.0f;
        if (_target >= 0) RulesEngine::applyActuatorDemand((uint8_t)_target,
            _mode == 2 ? _startDemand : _demand);
    }
    BlockResult tick() override {
        if (_mode >= 3) return _completed ? BlockResult::Complete : BlockResult::Fault;
        if (_mode == 0) return BlockResult::Complete;
        if (_target < 0) return BlockResult::Abort;
        const unsigned long now = millis();
        if (_mode == 1) {
            if (_phase == 0 && now - _entryMs >= _durationMs) {
                RulesEngine::applyActuatorDemand((uint8_t)_target, 0.0f);
                _phase = 1;
                _phaseMs = now;
            }
            if (_phase == 1 && now - _phaseMs >= _offMs) {
                _completed = true;
                return BlockResult::Complete;
            }
            return BlockResult::Running;
        }
        const unsigned long elapsed = now - _entryMs;
        if (elapsed >= _durationMs) {
            RulesEngine::applyActuatorDemand((uint8_t)_target, _demand);
            _completed = true;
            return BlockResult::Complete;
        }
        const float fraction = (float)elapsed / (float)_durationMs;
        RulesEngine::applyActuatorDemand((uint8_t)_target,
            _startDemand + fraction * (_demand - _startDemand));
        return BlockResult::Running;
    }
    void onExit() override {
        if (_target < 0) return;
        if (_mode == 1 || (_mode == 2 && !_completed))
            RulesEngine::applyActuatorDemand((uint8_t)_target, 0.0f);
    }

private:
    const char* _name = nullptr;
    int8_t _target = -1;
    float _demand = 0.0f;
    float _startDemand = 0.0f;
    uint8_t _mode = 0;
    uint8_t _phase = 0;
    bool _completed = false;
    unsigned long _entryMs = 0;
    unsigned long _phaseMs = 0;
    unsigned long _durationMs = 0;
    unsigned long _offMs = 0;
};

static const char* uniqueIgnitionOutputId(uint8_t legacyTarget) {
    const char* purpose = legacyTarget == 1 ? "ab_igniter" :
                          legacyTarget == 2 ? "glow_plug" : "igniter";
    const char* sole = nullptr;
    uint8_t matches = 0;
    for (uint8_t i = 0; i < HardwareConfig::channelRegistry.outputCount; ++i) {
        const auto& output = HardwareConfig::channelRegistry.outputs[i];
        if (!output.installed || output.mirrorOf[0] || strcmp(output.purpose, purpose) ||
            !ChannelRegistry::channelAddressable(output)) continue;
        sole = output.id;
        ++matches;
    }
    return matches == 1 ? sole : nullptr;
}

static bool ignitionOutputPurpose(const char* purpose) {
    return purpose && (!strcmp(purpose, "igniter") ||
                       !strcmp(purpose, "ab_igniter") ||
                       !strcmp(purpose, "glow_plug"));
}

static bool configuredIgnitionOutputAvailable(const char* outputId, uint8_t legacyTarget) {
    if (!outputId || !outputId[0]) return uniqueIgnitionOutputId(legacyTarget) != nullptr;
    const auto* output = HardwareConfig::channelRegistry.find(outputId, ChannelRegistry::Output);
    if (!output || !output->installed || output->mirrorOf[0] ||
        !ignitionOutputPurpose(output->purpose) ||
        !ChannelRegistry::channelAddressable(*output)) return false;
    return true;
}

static const char* configuredIgnitionOutputName(const char* outputId, uint8_t legacyTarget) {
    if (outputId && outputId[0]) {
        const auto* output = HardwareConfig::channelRegistry.find(outputId, ChannelRegistry::Output);
        if (output) return output->name[0] ? output->name : output->id;
    }
    if (const char* resolved = uniqueIgnitionOutputId(legacyTarget)) {
        const auto* output = HardwareConfig::channelRegistry.find(resolved, ChannelRegistry::Output);
        if (output) return output->name[0] ? output->name : output->id;
    }
    return "No unambiguous ignition output";
}

static void commandConfiguredIgnitionOutput(const char* outputId, uint8_t legacyTarget, bool on) {
    if (!outputId || !outputId[0]) {
        outputId = uniqueIgnitionOutputId(legacyTarget);
        if (!outputId) return;
    }
    if (!configuredIgnitionOutputAvailable(outputId, legacyTarget)) return;
    const auto* output = HardwareConfig::channelRegistry.find(outputId, ChannelRegistry::Output);
    const int8_t actuator = HardwareConfig::outputActuatorForId(outputId);
    if (!output || actuator < 0) return;
    const float demand = on ? 1.0f : 0.0f;
    RulesEngine::applyProtectedActuatorDemand((uint8_t)actuator, demand);
}

static CustomSequenceBlock* _sequenceCustomBlockStorage = nullptr;
static uint8_t _sequenceCustomBlockCapacity = 0;
static IgnitionCommandBlock* _sequenceIgnitionBlockStorage = nullptr;
static WaitForInput* _sequenceWaitInputStorage = nullptr;
static uint8_t _sequenceWaitInputBlockCapacity = 0;
static uint8_t _sequenceIgnitionBlockCapacity = 0;
// Targeted actuator blocks are comparatively large and most engine sequences
// use only a few of them.  Allocating the theoretical maximum of 64 objects at
// boot leaves the original ESP32 without enough heap to lease a web asset.
// Grow this pool only to the number the configured sequences actually need.
static TargetedActuatorBlock* _sequenceTargetedBlockStorage = nullptr;
static uint8_t _sequenceTargetedBlockCapacity = 0;
static int     _startupCount  = 0;
static IBlock** const _shutdownBlocks =
    _sequenceBlockStorage
        ? _sequenceBlockStorage + HardwareConfig::MAX_SEQ_BLOCKS : nullptr;
static TimedDelay* const _shutdownDelays =
    _sequenceDelayStorage
        ? _sequenceDelayStorage + HardwareConfig::MAX_SEQ_BLOCKS : nullptr;
static int     _shutdownCount = 0;
static IBlock** const _abIgnBlocks =
    _sequenceBlockStorage
        ? _sequenceBlockStorage + HardwareConfig::MAX_SEQ_BLOCKS * 2 : nullptr;
static TimedDelay* const _abIgnDelays =
    _sequenceDelayStorage
        ? _sequenceDelayStorage + HardwareConfig::MAX_SEQ_BLOCKS * 2 : nullptr;
static int     _abIgnCount    = 0;
static IBlock** const _abShutBlocks =
    _sequenceBlockStorage
        ? _sequenceBlockStorage + HardwareConfig::MAX_SEQ_BLOCKS * 3 : nullptr;
static TimedDelay* const _abShutDelays =
    _sequenceDelayStorage
        ? _sequenceDelayStorage + HardwareConfig::MAX_SEQ_BLOCKS * 3 : nullptr;
static int     _abShutCount   = 0;
static void validateSequences(bool report = true);  // defined after buildSequences
static bool _configApplyDeferred = false;

static void applyConfigOnEcuCore() {
    Hardware::applyConfig();
    // The web transaction can overlap Core-0 network diagnostics. Keep the
    // authoritative readiness cache up to date without writing routine
    // validation chatter to the shared UART from Core 1; concurrent Serial
    // writes can corrupt the Arduino TX ring and block both cores.
    validateSequences(false);
}

// Shared block instances are reused. Restore every literal on entry, even
// after another occurrence of the same block used a variable.
static void sampleSequenceParameters(IBlock* b,const HardwareConfig::SeqWaitInput& p) {
    const bool starterRelay=HardwareConfig::hasStarter && HardwareConfig::starterType==2;
    const bool oilRelay=HardwareConfig::hasOilPump && HardwareConfig::oilPumpType==2;
    if (b==&g_blkStarterSpin) {
        auto& s=g_blkStarterSpin;
        s.starterDemand=starterRelay?1:p.get(0,Config::starterDemand,0,100)/100;
        s.rampPctPerSec=starterRelay?0:p.get(1,Config::starterStartupRampPctPerSec,0,200);
        s.targetRpm=p.get(2,Config::preIgnRpm,0,50000);
        s.timeoutMs=p.get(3,Config::starterTimeoutMs,1000,60000);
        s.assistDemand=p.get(4,Config::starterAssistPwmPct,0,100)/100;
        s.assistUntilRpm=p.get(5,Config::starterAssistUntilRpm,0,50000);
        s.assistOnMs=p.get(6,Config::starterAssistOnMs,1,60000);
        s.assistOffMs=p.get(7,Config::starterAssistOffMs,1,60000);
    } else if (b==&g_blkOilPrime) {
        g_blkOilPrime.startupOilDemand=p.get(0,Config::oilStartupPressure,0,20);
        g_blkOilPrime.startupOilPct=oilRelay?100:p.get(1,Config::oilStartupPct,0,100);
        g_blkOilPrime.timeoutMs=p.get(2,Config::startupOilArmTimeoutMs,500,30000);
    } else if (b==&g_blkTempConfirm) {
        g_blkTempConfirm.tempTarget=p.get(0,Config::tempConfirmTarget,0,1000);
        g_blkTempConfirm.timeoutMs=p.get(1,Config::tempConfirmTimeoutMs,1000,60000);
    } else if (b==&g_blkFlameConfirm) {
        g_blkFlameConfirm.timeoutMs=p.get(0,Config::flameTimeoutMs,1000,30000);
    } else if (b==&g_blkModifiedIdle) {
        g_blkModifiedIdle.multiplier=p.get(0,Config::modifiedIdleMultiplier,.1,5);
    } else if (b==&g_blkSpool) {
        g_blkSpool.rpmTarget=p.get(0,Config::spoolRpmTarget,0,200000);
        g_blkSpool.timeoutMs=p.get(1,Config::spoolTimeoutMs,1000,120000);
    } else if (b==&g_blkRPMDrop) {
        g_blkRPMDrop.rpmThreshold=p.get(0,Config::shutdownRpmDropThreshold,100,50000);
        g_blkRPMDrop.timeoutMs=p.get(1,Config::shutdownRpmDropTimeoutMs,1000,60000);
    } else if (b==&g_blkCooldownSpin) {
        g_blkCooldownSpin.starterCoolPct=starterRelay?1:p.get(0,Config::cooldownStarterPct,0,100)/100;
        g_blkCooldownSpin.oilCoolPct=oilRelay?100:p.get(1,Config::cooldownOilPct,0,100);
        g_blkCooldownSpin.oilPressureTarget=p.get(2,Config::cooldownOilPressureTarget,.5,10);
        g_blkCooldownSpin.totTarget=p.get(3,Config::totCooldownTarget,0,100000);
        g_blkCooldownSpin.timeoutMs=p.get(4,Config::shutdownCooldownTimeoutMs,10000,600000);
    } else if (b==&g_blkWaitTOTCool) {
        g_blkWaitTOTCool.targetTot=p.get(0,Config::waitTotCoolTarget,0,500);
        g_blkWaitTOTCool.timeoutMs=p.get(1,Config::waitTotCoolTimeoutMs,5000,600000);
    } else if (b==&g_blkGovernorHold) {
        g_blkGovernorHold.timeoutMs=p.get(0,Config::govHoldTimeoutMs,1000,60000);
        g_blkGovernorHold.bandRpm=p.get(1,Config::governorBandRpm,0,1e9);

    }
}
// Classify consumers once at configuration apply. Writers alone do not define units.
// Codes match the editor and dashboard. Ambiguous values stay unscaled.
static char variableSensorUnit(uint8_t id, bool delta=false) {
    char unit='?';
    if(ChannelRegistry::isInputSensor(id)){
        unsigned i=ChannelRegistry::inputIndexFromSensor(id);
        const auto& registry=HardwareConfig::channelRegistry;
        if(i>=registry.inputCount)return '?';
        const char* p=registry.inputs[i].purpose;
        if(strstr(p,"pressure"))unit='b';
        else if(strstr(p,"temperature")||!strcmp(p,"tot")||!strcmp(p,"tit"))unit='C';
        else if(strstr(p,"_speed"))unit='r';
        else if(!strcmp(p,"throttle")||!strcmp(p,"idle")||!strcmp(p,"ab_input"))unit='%';
        else if(!strcmp(p,"battery_voltage"))unit='V';
        else if(strstr(p,"current"))unit='A';
        else if(!strcmp(p,"torque"))unit='t';
        else if(!strcmp(p,"thrust"))unit='N';
        else if(strstr(p,"flow"))unit='f';
    }else{
        static constexpr char units[]="CCrbCVr????bfbbt?%%?AAAA%??N%";
        if(id<sizeof(units)-1)unit=units[id];
    }
    return delta && unit=='C'?'D':unit;
}

static void deriveVariableUnits(){
    using H=HardwareConfig;
    using R=Config::Rule;
    auto& vars=H::variables;
    if(!vars.definition(ControlVariables::Base))return;
    vars.resetUnits();
    for(unsigned i=0;i<3;i++)vars.noteUnit(vars.resolve(H::idleLinks[i]),"rb%"[i]);
    for(unsigned i=0;i<H::oilLoopCount;i++)
        if(H::oilLoops[i].targetSource==4)vars.noteUnit(H::oilLoops[i].targetVariable,'b');
    for(int i=0;i<Config::ruleCount;i++){
        const auto& rule=Config::rules[i];
        auto link=[&](R::Link key,char unit){vars.noteUnit(vars.resolve(rule.link(key)),unit);};
        if(rule.kind!=3&&!rule.useIdleAsMappingMinimum)link(R::Low,'%');
        link(R::High,'%');
        const auto unit=variableSensorUnit(rule.sensor);
        if(rule.kind==0){
            link(R::Threshold,unit);link(R::Hysteresis,variableSensorUnit(rule.sensor,true));link(R::Confirm,'m');
        }else if(rule.kind==1){
            link(R::InputMin,unit);link(R::InputMax,unit);
        }else if(rule.kind==2){
            link(R::Deadband,variableSensorUnit(rule.sensor,true));
            link(R::Response,'g');link(R::Integral,'i');
            if(!rule.targetSourceType)link(R::Fixed,unit);
            else if(rule.targetSourceType==3)vars.noteUnit(rule.targetSensor,unit);
            else{
                if(rule.targetSourceType!=2||!rule.useIdleRpmAsTargetMinimum)link(R::TargetLow,unit);
                link(R::TargetHigh,unit);
                if(rule.targetSourceType==2){
                    link(R::SourceMin,variableSensorUnit(rule.targetSensor));link(R::SourceMax,variableSensorUnit(rule.targetSensor));
                }
            }
        }
    }
    auto slot=[&](unsigned n,char unit){if(n)vars.noteUnit(ControlVariables::handle(n),unit);};
    auto customUnits=[&](const char* name){
        for(int i=0;i<H::customBlockCount;i++){
            const auto& d=H::customBlocks[i];
            if(!d.enabled||strcmp(d.key,name))continue;
            slot(d.durationSource,'m');slot(d.stableSource,'m');
            slot(d.thresholdSource,variableSensorUnit(d.sensor,d.relativeToEntry));
            for(unsigned j=0;j<d.stepCount;j++){
                const auto& s=d.steps[j];
                if(s.type||!ControlVariables::isHandle(s.actuator))slot(s.source,s.type?'m':'%');
            }
            break;
        }
    };
    auto sequence=[&](int count,auto names,auto waits,auto enter,auto exitActions){
        for(int i=0;i<count;i++){
            customUnits(names[i]);
            const auto& w=waits[i];
            if(w.timeSource)slot(w.timeSource,!strcmp(names[i],"TimedDelay")?'s':'m');
            if(w.params){
                static constexpr struct {const char* name;const char* units;} types[]={
                    {"OilPrime","b%m"},{"StarterSpin","%prm%rmm"},{"TempConfirm","Cm"},
                    {"FlameConfirm","m"},{"Spool","rm"},{"ModifiedIdle","x"},{"RPMDrop","rm"},
                    {"CooldownSpin","%%bCm"},{"WaitTOTCool","Cm"},{"GovernorHold","mr"},
                    {"OilPumpOn","%"},{"ThrottleSet","%"},{"FuelPump2Set","%"},
                    {"FuelPumpRamp","%%m"},{"FuelPulse","mm"}};
                for(auto& t:types)if(!strcmp(names[i],t.name)){
                    auto bits=w.params;
                    for(auto u=t.units;*u;++u,bits>>=3)slot(bits&7,*u);
                    break;
                }
            }
            for(auto actions:{enter,exitActions})for(const auto& a:actions[i])if(a.enabled){
                if(!ControlVariables::isHandle(a.actuator))slot(a.valueSource,'%');
                slot(a.rampSource,'s');
            }
        }
    };
    sequence(H::startupSeqLen,H::startupSeq,H::startupWaitInputs,H::startupEnterActions,H::startupExitActions);
    sequence(H::shutdownSeqLen,H::shutdownSeq,H::shutdownWaitInputs,H::shutdownEnterActions,H::shutdownExitActions);
    sequence(H::abSeqLen,H::abSeq,H::abWaitInputs,H::abEnterActions,H::abExitActions);
    sequence(H::abShutSeqLen,H::abShutSeq,H::abShutWaitInputs,H::abShutEnterActions,H::abShutExitActions);
}

static bool buildSequences(bool report = true) {
    SequenceEngine::prepareParameters=sampleSequenceParameters;
    auto& hw = HardwareConfig::instance();

    auto isTargetedActuatorBlock = [](const char* name) {
        static const char* const names[] = {
            "FuelOpen", "FuelSolClose", "FuelPulse", "StarterEnOn", "StarterEnOff",
            "StarterOff", "OilPumpOn", "OilPumpOff", "CoolFanOn", "CoolFanOff",
            "AirstarterOn", "AirstarterOff", "ABPumpOn", "ABPumpOff", "OilScavengeOn",
            "OilScavengeOff", "DrainValveOpen", "DrainValveClose", "BleedOpen", "BleedClose",
            "FuelPump2Set", "FuelPumpRamp", "FuelPump2On", "FuelPump2Off", "ABSolOpen",
            "ABSolClose", "ThrottleSet"
        };
        if (!name) return false;
        for (const char* candidate : names) {
            if (!strcmp(name, candidate)) return true;
        }
        return false;
    };
    uint8_t targetedRequired = 0;
    uint8_t customRequired = 0;
    uint8_t ignitionRequired = 0;
    uint8_t waitInputRequired = 0;
    auto countPlacedBlocks = [&](const char blocks[][24], int length) {
        for (uint8_t i = 0; i < length; ++i) {
            if (isTargetedActuatorBlock(blocks[i]) || ControllerActivation::blockId(blocks[i])) ++targetedRequired;
            if (!strncmp(blocks[i], "custom_", 7)) ++customRequired;
            if (!strcmp(blocks[i], "IgniterOn") || !strcmp(blocks[i], "IgniterOff") ||
                !strcmp(blocks[i], "ABIgnOn") || !strcmp(blocks[i], "ABIgnOff")) ++ignitionRequired;
            if (!strcmp(blocks[i], "WaitForInput") || !strcmp(blocks[i], "WaitForInputOff"))
                ++waitInputRequired;
        }
    };
    countPlacedBlocks(hw.startupSeq, hw.startupSeqLen);
    countPlacedBlocks(hw.shutdownSeq, hw.shutdownSeqLen);
    countPlacedBlocks(hw.abSeq, hw.abSeqLen);
    countPlacedBlocks(hw.abShutSeq, hw.abShutSeqLen);

    auto growCustomPool = [&](uint8_t required) {
        if (required <= _sequenceCustomBlockCapacity) return true;
        auto* expanded = new (std::nothrow) CustomSequenceBlock[required]();
        if (!expanded) return false;
        delete[] _sequenceCustomBlockStorage;
        _sequenceCustomBlockStorage = expanded;
        _sequenceCustomBlockCapacity = required;
        return true;
    };
    auto growIgnitionPool = [&](uint8_t required) {
        if (required <= _sequenceIgnitionBlockCapacity) return true;
        auto* expanded = new (std::nothrow) IgnitionCommandBlock[required]();
        if (!expanded) return false;
        delete[] _sequenceIgnitionBlockStorage;
        _sequenceIgnitionBlockStorage = expanded;
        _sequenceIgnitionBlockCapacity = required;
        return true;
    };
    const bool customPoolReady = growCustomPool(customRequired);
    const bool ignitionPoolReady = growIgnitionPool(ignitionRequired);
    if (waitInputRequired > _sequenceWaitInputBlockCapacity) {
        auto* expanded = new (std::nothrow) WaitForInput[waitInputRequired]();
        if (expanded) {
            delete[] _sequenceWaitInputStorage;
            _sequenceWaitInputStorage = expanded;
            _sequenceWaitInputBlockCapacity = waitInputRequired;
        }
    }
    if (targetedRequired > _sequenceTargetedBlockCapacity) {
        auto* expanded = new (std::nothrow) TargetedActuatorBlock[targetedRequired]();
        if (expanded) {
            delete[] _sequenceTargetedBlockStorage;
            _sequenceTargetedBlockStorage = expanded;
            _sequenceTargetedBlockCapacity = targetedRequired;
        }
    }
    if (!_sequenceBlockStorage || !_sequenceDelayStorage ||
        !customPoolReady || !ignitionPoolReady ||
        (waitInputRequired > 0 && (!_sequenceWaitInputStorage ||
                                   _sequenceWaitInputBlockCapacity < waitInputRequired)) ||
        (targetedRequired > 0 && (!_sequenceTargetedBlockStorage ||
                                 _sequenceTargetedBlockCapacity < targetedRequired))) {
        _startupCount = _shutdownCount = _abIgnCount = _abShutCount = 0;
        auto& ed = EngineData::instance();
        ed.configLocked = true;
        strlcpy(ed.faultDescription,
                "Cannot start: sequence memory allocation failed. Reboot the ECU; "
                "if this repeats, export the engine file and reflash the firmware.",
                sizeof(ed.faultDescription));
        strlcpy(ed.lastEvent, "FAULT: sequence memory allocation failed",
                sizeof(ed.lastEvent));
        Serial.println("[OT] FATAL: sequence memory allocation failed; START locked");
        return false;
    }
    auto findCustomDef = [&](const char* name) -> const HardwareConfig::CustomBlockDef* {
        if (!name || strncmp(name, "custom_", 7) != 0) return nullptr;
        for (int i = 0; i < hw.customBlockCount; i++) {
            if (hw.customBlocks[i].enabled && strcmp(hw.customBlocks[i].key, name) == 0)
                return &hw.customBlocks[i];
        }
        return nullptr;
    };
    uint8_t targetedUsed = 0;
    uint8_t customUsed = 0;
    uint8_t ignitionUsed = 0;
    uint8_t waitInputUsed = 0;
    auto addBlock = [&](const char* name, int delayMs, uint8_t ignitionTarget,
                       const char* deviceTarget,
                       const HardwareConfig::SeqWaitInput& waitSpec,
                       TimedDelay& delay,
                       IBlock** blocks, int& count) {
        if (strcmp(name, "TimedDelay") == 0) {
            delay.source = waitSpec.timeSource;
            delay.dwellMs = (unsigned long)(delayMs > 0 ? delayMs : Config::timedDelayMs);
            blocks[count++] = &delay;
            return;
        }
        if (!strcmp(name, "WaitForInput") || !strcmp(name, "WaitForInputOff")) {
            WaitForInput& wait = _sequenceWaitInputStorage[waitInputUsed++];
            wait.blockName = !strcmp(name, "WaitForInputOff") ? "WaitForInputOff" : "WaitForInput";
            wait.source = waitSpec.timeSource;
            wait.channelIdx = waitSpec.configured ? waitSpec.channel : Config::waitForInputChannel;
            wait.expectedState = !strcmp(name, "WaitForInputOff") ? false :
                (waitSpec.configured ? waitSpec.active : Config::waitForInputExpected);
            wait.timeoutMs = waitSpec.configured ? waitSpec.timeoutMs :
                (Config::waitForInputTimeoutMs >= 500 ? Config::waitForInputTimeoutMs : 30000);
            blocks[count++] = &wait;
            return;
        }
        if (strcmp(name, "IgniterOn") == 0 || strcmp(name, "IgniterOff") == 0 ||
            strcmp(name, "ABIgnOn") == 0 || strcmp(name, "ABIgnOff") == 0) {
            const char* purpose = ignitionTarget == 1 ? "ab_igniter" :
                                  ignitionTarget == 2 ? "glow_plug" : "igniter";
            if (strcmp(name, "ABIgnOn") == 0 || strcmp(name, "ABIgnOff") == 0)
                purpose = "ab_igniter";
            IgnitionCommandBlock& ignition = _sequenceIgnitionBlockStorage[ignitionUsed++];
            ignition.bind(name, deviceTarget, purpose);
            blocks[count++] = &ignition;
            return;
        }
        if (ControllerActivation::blockId(name)) {
            auto& control = _sequenceTargetedBlockStorage[targetedUsed++];
            control.bind(name, "", "", 0);
            blocks[count++] = &control;
            return;
        }
        const char* purpose = nullptr;
        float demand = 0.0f;
        if (!strcmp(name, "FuelOpen"))             { purpose = "fuel_shutoff"; demand = 1.0f; }
        else if (!strcmp(name, "FuelSolClose"))    { purpose = "fuel_shutoff"; }
        else if (!strcmp(name, "FuelPulse"))       { purpose = "fuel_shutoff"; demand = 1.0f; }
        else if (!strcmp(name, "StarterEnOn"))     { purpose = "starter_enable"; demand = 1.0f; }
        else if (!strcmp(name, "StarterEnOff"))    { purpose = "starter_enable"; }
        else if (!strcmp(name, "StarterOff"))      { purpose = "starter"; }
        else if (!strcmp(name, "OilPumpOn"))       { purpose = "oil_pump"; demand = Config::oilPumpOnPct / 100.0f; }
        else if (!strcmp(name, "OilPumpOff"))      { purpose = "oil_pump"; }
        else if (!strcmp(name, "CoolFanOn"))       { purpose = "cooling_fan"; demand = 1.0f; }
        else if (!strcmp(name, "CoolFanOff"))      { purpose = "cooling_fan"; }
        else if (!strcmp(name, "AirstarterOn"))    { purpose = "air_starter"; demand = 1.0f; }
        else if (!strcmp(name, "AirstarterOff"))   { purpose = "air_starter"; }
        else if (!strcmp(name, "ABPumpOn"))        { purpose = "ab_pump"; demand = Config::abLightupPumpPct / 100.0f; }
        else if (!strcmp(name, "ABPumpOff"))       { purpose = "ab_pump"; }
        else if (!strcmp(name, "OilScavengeOn"))   { purpose = "scavenge_pump"; demand = 1.0f; }
        else if (!strcmp(name, "OilScavengeOff"))  { purpose = "scavenge_pump"; }
        else if (!strcmp(name, "DrainValveOpen"))  { purpose = "drain_valve"; demand = 1.0f; }
        else if (!strcmp(name, "DrainValveClose")) { purpose = "drain_valve"; }
        else if (!strcmp(name, "BleedOpen"))       { purpose = "bleed_valve"; demand = 1.0f; }
        else if (!strcmp(name, "BleedClose"))      { purpose = "bleed_valve"; }
        else if (!strcmp(name, "FuelPump2Set"))    { purpose = "fuel_pump"; demand = Config::fp2DemandPct / 100.0f; }
        else if (!strcmp(name, "FuelPumpRamp"))    { purpose = "fuel_pump"; }
        else if (!strcmp(name, "FuelPump2On"))     { purpose = "fuel_pump"; demand = 1.0f; }
        else if (!strcmp(name, "FuelPump2Off"))    { purpose = "fuel_pump"; }
        else if (!strcmp(name, "ABSolOpen"))       { purpose = "ab_valve"; demand = 1.0f; }
        else if (!strcmp(name, "ABSolClose"))      { purpose = "ab_valve"; }
        else if (!strcmp(name, "ThrottleSet"))     { purpose = "main_fuel"; demand = Config::throttleSetPct / 100.0f; }
        if (purpose) {
            TargetedActuatorBlock& targeted = _sequenceTargetedBlockStorage[targetedUsed++];
            targeted.parameters=&waitSpec;
            targeted.bind(name, deviceTarget, purpose, demand);
            blocks[count++] = &targeted;
            return;
        }
        if (const auto* def = findCustomDef(name)) {
            CustomSequenceBlock& custom = _sequenceCustomBlockStorage[customUsed++];
            custom.bind(def);
            blocks[count++] = &custom;
            return;
        }
        for (size_t j = 0; j < _blockRegistryLen; j++) {
            if (strcmp(_blockRegistry[j].name, name) == 0) {
                blocks[count++] = _blockRegistry[j].blk;
                return;
            }
        }
    };
    _startupCount = 0;
    for (int i = 0; i < hw.startupSeqLen; i++) {
        addBlock(hw.startupSeq[i], hw.startupDelayMs[i], hw.startupIgnitionTarget[i], hw.startupDeviceTarget[i],
                 hw.startupWaitInputs[i],
                 _startupDelays[i],
                 _startupBlocks, _startupCount);
    }
    _shutdownCount = 0;
    for (int i = 0; i < hw.shutdownSeqLen; i++) {
        addBlock(hw.shutdownSeq[i], hw.shutdownDelayMs[i], hw.shutdownIgnitionTarget[i], hw.shutdownDeviceTarget[i],
                 hw.shutdownWaitInputs[i],
                 _shutdownDelays[i],
                 _shutdownBlocks, _shutdownCount);
    }
    // AB ignition sequence
    _abIgnCount = 0;
    for (int i = 0; i < hw.abSeqLen; i++) {
        addBlock(hw.abSeq[i], hw.abDelayMs[i], hw.abIgnitionTarget[i], hw.abDeviceTarget[i],
                 hw.abWaitInputs[i],
                 _abIgnDelays[i],
                 _abIgnBlocks, _abIgnCount);
    }
    // AB shutdown sequence
    _abShutCount = 0;
    for (int i = 0; i < hw.abShutSeqLen; i++) {
        addBlock(hw.abShutSeq[i], hw.abShutDelayMs[i], hw.abShutIgnitionTarget[i], hw.abShutDeviceTarget[i],
                 hw.abShutWaitInputs[i],
                 _abShutDelays[i],
                 _abShutBlocks, _abShutCount);
    }
    if (report) {
        OT_DEBUG_PRINTF("[OT] Sequences: startup=%d, shutdown=%d, ab_ign=%d, ab_shut=%d blocks\n",
                        _startupCount, _shutdownCount, _abIgnCount, _abShutCount);
    }
    validateSequences(report);
    deriveVariableUnits();
    return true;
}

// ── Sequence hardware validation ──────────────────────────────
// Checks each block in the active sequences against the configured
// hardware. Issues are stored in EngineData for telemetry / UI display.
// Errors (isError=true) block the START command unless bench mode is on.
// Warnings (isError=false) are informational — the sequence will proceed
// but may time out or behave differently than expected.
static void validateSequences(bool report) {
    auto& hw = HardwareConfig::instance();
    auto& ed = EngineData::instance();
    ed.seqIssueCount = 0;
    ed.seqHasErrors  = false;
    ed.seqHasStructuralErrors = false;
    ed.controllerInhibitMask = 0;

    using Severity = EngineData::SeqIssueSeverity;
    auto addIssue = [&](const char* block, const char* reason, bool isError, bool structural = false) {
        const auto severity = structural ? Severity::Structural : isError ? Severity::Error : Severity::Warning;
        if (ed.addSequenceIssue(block, reason, severity) && report) {
            Serial.printf("[VALIDATE] %s %s: %s\n",
                          isError ? "ERROR" : "WARN", block, reason);
        }
    };

    // Incomplete controller links disable that controller for this run.
    for (int r = 0; r < Config::ruleCount; ++r) {
        const auto& rule = Config::rules[r];
        if (!rule.enabled || rule.activateEvents == 0) continue;
        for (uint8_t command = 0; command < 2; ++command) {
            if (command == 0 ? !(rule.activateEvents & 1) : !(rule.deactivateEvents & 1)) continue;
            char key[24];
            snprintf(key,sizeof(key),command == 0 ? "ControllerOn_%u" : "ControllerOff_%u",rule.controllerId);
            bool found = false;
            auto search = [&](const char names[][24], int count) {
                for (int i = 0; i < count; ++i) if (!strcmp(names[i],key)) found = true;
            };
            search(hw.startupSeq,hw.startupSeqLen); search(hw.shutdownSeq,hw.shutdownSeqLen);
            if(hw.hasAfterburner){search(hw.abSeq,hw.abSeqLen); search(hw.abShutSeq,hw.abShutSeqLen);}
            if (!found) {
                char reason[96];
                snprintf(reason,sizeof(reason),"%s inactive this run: place %s block",rule.name,command == 0 ? "Activate" : "Deactivate");
                addIssue(key,reason,false);
                ed.controllerInhibitMask |= uint16_t(1) << r;
            }
        }
    }

    // ── Check for unrecognized block names ────────────────────
    // Unknown names are silently skipped by buildSequences() — flag them so
    // the user can see exactly which name is wrong rather than just having
    // a mysteriously shorter sequence.
    auto customDefFor = [&](const char* key) -> const HardwareConfig::CustomBlockDef* {
        if (!key || strncmp(key, "custom_", 7) != 0) return nullptr;
        for (int i = 0; i < hw.customBlockCount; i++) {
            if (hw.customBlocks[i].enabled && strcmp(hw.customBlocks[i].key, key) == 0)
                return &hw.customBlocks[i];
        }
        return nullptr;
    };
    auto blockKnown = [&](const char* name) {
        if (customDefFor(name)) return true;
        if (perSlotBlockName(name)) return true;
        for (size_t j = 0; j < _blockRegistryLen; j++) {
            if (strcmp(_blockRegistry[j].name, name) == 0) return true;
        }
        return false;
    };
    auto checkNames = [&](const char* seqLabel,
                          const char (*names)[24],
                          int len) {
        for (int i = 0; i < len; i++) {
            if (!names[i][0]) continue;
            if (!blockKnown(names[i])) {
                char reason[80];
                snprintf(reason, sizeof(reason),
                         "Unknown block in %s sequence - will be skipped", seqLabel);
                // Use block name as the key (truncated to fit blockName field)
                char truncated[24];
                strncpy(truncated, names[i], sizeof(truncated) - 1);
                truncated[sizeof(truncated) - 1] = '\0';
                addIssue(truncated, reason, true, true);
            }
        }
    };
    checkNames("startup",  hw.startupSeq,  hw.startupSeqLen);
    checkNames("shutdown", hw.shutdownSeq, hw.shutdownSeqLen);
    checkNames("ab_ign",   hw.abSeq,       hw.abSeqLen);
    checkNames("ab_shut",  hw.abShutSeq,   hw.abShutSeqLen);
    uint32_t controllerStartupOutputs=0;
    for (uint8_t pass=0; !ed.seqHasStructuralErrors && pass<ControllerActivation::Capacity; ++pass) {
        const uint16_t previousInhibits=ed.controllerInhibitMask;
        controllerStartupOutputs=0;
        ControllerActivation plan;
        plan.inhibit(ed.controllerInhibitMask);
        bool collectingStartup=true;
        auto target = [](uint8_t i) { return RulesEngine::controllerTarget(i); };
        auto safe = [](uint8_t) {};
        auto problem = [&](uint8_t index,const char* block,const char* reason) {
            if (ed.controllerInhibitMask & (uint16_t(1)<<index)) return;
            ed.controllerInhibitMask |= uint16_t(1)<<index;
            char message[96];
            snprintf(message,sizeof(message),"%s inactive this run: %s",Config::rules[index].name,reason);
            addIssue(block,message,false);
        };
        auto enter = [&](ControllerActivation::Event event) {
            plan.enter(event,Config::rules,Config::ruleCount,target,safe);
            for (uint8_t i=0;i<Config::ruleCount;++i)
                if (Config::rules[i].enabled && !plan.inhibited(i) &&
                    (Config::rules[i].activateEvents & (1u<<event)) && !plan.active(i))
                    problem(i,"Controllers","output ownership conflict");
        };
        auto owner = [&](uint8_t actuator) -> int {
            for (int i=0;i<Config::ruleCount;++i)
                if (plan.active(i)&&target(i)==ControllerActivation::Target{actuator,uint8_t(actuator==RulesEngine::STARTER?RulesEngine::STARTER_ENABLE:255)}) return i;
            return -1;
        };
        auto walk = [&](IBlock** blocks,int count,
                        const HardwareConfig::SeqSideAction (*enters)[HardwareConfig::MAX_SEQ_SIDE_ACTIONS],
                        const HardwareConfig::SeqSideAction (*exits)[HardwareConfig::MAX_SEQ_SIDE_ACTIONS]) {
            for (int b=0;b<count;++b) {
                const char* name=blocks[b]->name();
                bool activate=false;
                const uint16_t id=ControllerActivation::blockId(name,&activate);
                if (id) {
                    const int8_t index=RulesEngine::controllerIndex(id);
                    if (index<0) { addIssue(name,"Controller removed; block inactive",false); continue; }
                    const auto& rule=Config::rules[index];
                    if (!rule.enabled || plan.inhibited(index)) continue;
                    if (activate && (rule.activateEvents&1)) {
                        if (plan.activate(index,Config::rules,Config::ruleCount,target)==ControllerActivation::Conflict)
                            problem(index,name,"another controller owns output");
                    } else if (!activate && (rule.deactivateEvents&1)) plan.deactivate(index,safe);
                }
                if(collectingStartup)for(int r=0;r<Config::ruleCount;++r)
                    if(plan.active(r)&&Config::rules[r].actuator<32)
                        controllerStartupOutputs|=1u<<Config::rules[r].actuator;
                const bool protective=!strcmp(name,"ImmediateCut")||!strcmp(name,"FinalStop")||
                    !strcmp(name,"CooldownSpin")||!strcmp(name,"RPMDrop");
                if (protective) continue;
                auto check = [&](uint8_t actuator) {
                    const int index=owner(actuator);
                    if(index<0)return;
                    problem(index,name,"sequence also commands output");
                };
                const int8_t direct=blocks[b]->outputTarget();
                if (direct>=0) check((uint8_t)direct);
                else {
                    const uint32_t mask=RulesEngine::sequenceOutputMask(name);
                    for(uint8_t act=0;act<32;++act)if(mask&(1u<<act))check(act);
                }
                if (const auto* def=customDefFor(name))
                    for(uint8_t step=0;step<def->stepCount;++step)if(def->steps[step].type==0)check(def->steps[step].actuator);
                for(int j=0;j<HardwareConfig::MAX_SEQ_SIDE_ACTIONS;++j){
                    if(enters&&enters[b][j].enabled)check(enters[b][j].actuator);
                    if(exits&&exits[b][j].enabled)check(exits[b][j].actuator);
                }
            }
        };
        enter(ControllerActivation::Standby);
        enter(ControllerActivation::Startup);
        walk(_startupBlocks,_startupCount,hw.startupEnterActions,hw.startupExitActions);
        collectingStartup=false;
        enter(ControllerActivation::Running);
        const auto runningPlan=plan;
        if(hw.hasAfterburner){
            walk(_abIgnBlocks,_abIgnCount,hw.abEnterActions,hw.abExitActions);
            // Core shutdown can begin before the AB shutdown sequence completes.
            const auto abActivePlan=plan;
            enter(ControllerActivation::Shutdown);
            walk(_shutdownBlocks,_shutdownCount,hw.shutdownEnterActions,hw.shutdownExitActions);
            plan=abActivePlan;
            walk(_abShutBlocks,_abShutCount,hw.abShutEnterActions,hw.abShutExitActions);
            enter(ControllerActivation::Shutdown);
            walk(_shutdownBlocks,_shutdownCount,hw.shutdownEnterActions,hw.shutdownExitActions);
            plan=runningPlan;
        }
        enter(ControllerActivation::Shutdown);
        walk(_shutdownBlocks,_shutdownCount,hw.shutdownEnterActions,hw.shutdownExitActions);
        if (previousInhibits==ed.controllerInhibitMask) break;
    }


    auto isIgnitionTargetBlock = [](const char* block) {
        return block && (!strcmp(block, "IgniterOn") || !strcmp(block, "IgniterOff") ||
            !strcmp(block, "ABIgnOn") || !strcmp(block, "ABIgnOff"));
    };
    auto blockAcceptsPurpose = [isIgnitionTargetBlock](const char* block, const char* purpose) {
        if (!block || !purpose) return false;
        const bool ignition = isIgnitionTargetBlock(block);
        if (ignition) return !strcmp(purpose, "igniter") || !strcmp(purpose, "ab_igniter") ||
                             !strcmp(purpose, "glow_plug");
        if (!strcmp(block, "FuelOpen") || !strcmp(block, "FuelSolClose") || !strcmp(block, "FuelPulse")) return !strcmp(purpose, "fuel_shutoff");
        if (!strcmp(block, "StarterEnOn") || !strcmp(block, "StarterEnOff")) return !strcmp(purpose, "starter_enable");
        if (!strcmp(block, "StarterOff")) return !strcmp(purpose, "starter");
        if (!strcmp(block, "OilPumpOn") || !strcmp(block, "OilPumpOff")) return !strcmp(purpose, "oil_pump");
        if (!strcmp(block, "CoolFanOn") || !strcmp(block, "CoolFanOff")) return !strcmp(purpose, "cooling_fan");
        if (!strcmp(block, "AirstarterOn") || !strcmp(block, "AirstarterOff")) return !strcmp(purpose, "air_starter");
        if (!strcmp(block, "ABPumpOn") || !strcmp(block, "ABPumpOff")) return !strcmp(purpose, "ab_pump");
        if (!strcmp(block, "OilScavengeOn") || !strcmp(block, "OilScavengeOff")) return !strcmp(purpose, "scavenge_pump");
        if (!strcmp(block, "DrainValveOpen") || !strcmp(block, "DrainValveClose")) return !strcmp(purpose, "drain_valve");
        if (!strcmp(block, "BleedOpen") || !strcmp(block, "BleedClose")) return !strcmp(purpose, "bleed_valve");
        if (!strcmp(block, "FuelPumpRamp") || !strcmp(block, "FuelPump2Set") || !strcmp(block, "FuelPump2On") || !strcmp(block, "FuelPump2Off")) return !strcmp(purpose, "fuel_pump");
        if (!strcmp(block, "ABSolOpen") || !strcmp(block, "ABSolClose")) return !strcmp(purpose, "ab_valve");
        if (!strcmp(block, "ThrottleSet")) return !strcmp(purpose, "main_fuel");
        return false;
    };
    auto blockNeedsProportionalOutput = [](const char* block) {
        return block && (!strcmp(block, "FuelPumpRamp") ||
                         !strcmp(block, "FuelPump2Set") ||
                         !strcmp(block, "ThrottleSet"));
    };
    auto isDeviceTargetBlock = [&](const char* block) {
        static const char* purposes[] = {
            "igniter", "ab_igniter", "glow_plug", "fuel_shutoff",
            "starter_enable", "starter", "oil_pump", "cooling_fan",
            "air_starter", "ab_pump", "scavenge_pump", "drain_valve",
            "bleed_valve", "fuel_pump", "ab_valve", "main_fuel"
        };
        for (const char* purpose : purposes)
            if (blockAcceptsPurpose(block, purpose)) return true;
        return false;
    };
    auto checkTargetReferences = [&](const char (*names)[24], int len,
                                     const char (*targets)[20]) {
        for (int i = 0; i < len; ++i) {
            if (!isDeviceTargetBlock(names[i])) continue;
            if (!targets[i][0]) {
                uint8_t compatible = 0;
                for (uint8_t j = 0; j < hw.channelRegistry.outputCount; ++j) {
                    const auto& output = hw.channelRegistry.outputs[j];
                    if (output.installed && !output.mirrorOf[0] &&
                        ChannelRegistry::channelAddressable(output) &&
                        blockAcceptsPurpose(names[i], output.purpose)) ++compatible;
                }
                if (compatible == 0)
                    addIssue(names[i], "No compatible fitted output device is available", true);
                else if (compatible > 1)
                    addIssue(names[i], "Several compatible outputs are fitted - choose the exact device", true);
                continue;
            }
            const auto* output = hw.channelRegistry.find(targets[i], ChannelRegistry::Output);
            if (!output || !output->installed || output->mirrorOf[0] ||
                !ChannelRegistry::channelAddressable(*output) ||
                (isIgnitionTargetBlock(names[i]) &&
                 !blockAcceptsPurpose(names[i], output->purpose)) ||
                (blockNeedsProportionalOutput(names[i]) &&
                 !ChannelRegistry::driverIsProportionalOutput(output->driver)) ||
                (!strcmp(names[i], "ThrottleSet") &&
                 strcmp(output->purpose, "main_fuel"))) {
                addIssue(names[i], "Selected output device is missing or incompatible - choose a fitted output", true);
            }
        }
    };
    checkTargetReferences(hw.startupSeq, hw.startupSeqLen, hw.startupDeviceTarget);
    checkTargetReferences(hw.shutdownSeq, hw.shutdownSeqLen, hw.shutdownDeviceTarget);
    checkTargetReferences(hw.abSeq, hw.abSeqLen, hw.abDeviceTarget);
    checkTargetReferences(hw.abShutSeq, hw.abShutSeqLen, hw.abShutDeviceTarget);

    // Windmilling oil protection is an independent built-in owner. Preserve a
    // missing explicit reference for repair, and require a choice when more
    // than one independent pump is fitted instead of silently driving the
    // first device in registry order.
    uint8_t usableOilPumpCount = 0;
    for (uint8_t i = 0; i < hw.channelRegistry.outputCount; ++i) {
        const auto& output = hw.channelRegistry.outputs[i];
        if (output.installed && !output.mirrorOf[0] &&
            !strcmp(output.purpose, "oil_pump") &&
            ChannelRegistry::channelAddressable(output)) ++usableOilPumpCount;
    }
    if (!Config::standbyOilEnabled) {
        // Optional protection is intentionally quiet until the user enables it.
    } else if (Config::standbyOilOutputId[0]) {
        const auto* output = hw.channelRegistry.find(Config::standbyOilOutputId,
                                                     ChannelRegistry::Output);
        if (!output || !output->installed || output->mirrorOf[0] ||
            !ChannelRegistry::channelAddressable(*output)) {
            addIssue("Windmill Oil", "Selected output device is missing or incompatible - protection remains inactive until repaired", false);
        }
    } else if (usableOilPumpCount == 0) {
        addIssue("Windmill Oil", "Protection is enabled but no addressable oil pump is fitted", false);
    } else if (usableOilPumpCount > 1) {
        addIssue("Windmill Oil", "Several oil pumps are fitted - choose which pump windmilling protection controls", false);
    }

    auto checkSideActions = [&](const char (*names)[24], int len,
                                const HardwareConfig::SeqSideAction
                                    actions[HardwareConfig::MAX_SEQ_BLOCKS]
                                           [HardwareConfig::MAX_SEQ_SIDE_ACTIONS]) {
        for (int i = 0; i < len; ++i) {
            for (int j = 0; j < HardwareConfig::MAX_SEQ_SIDE_ACTIONS; ++j) {
                const auto& action = actions[i][j];
                if (action.enabled && !RulesEngine::actuatorUsable(action.actuator))
                    addIssue(names[i], "Sequence side action references a missing output - restore it or choose another output", true);
            }
        }
    };
    checkSideActions(hw.startupSeq, hw.startupSeqLen, hw.startupEnterActions);
    checkSideActions(hw.startupSeq, hw.startupSeqLen, hw.startupExitActions);
    checkSideActions(hw.shutdownSeq, hw.shutdownSeqLen, hw.shutdownEnterActions);
    checkSideActions(hw.shutdownSeq, hw.shutdownSeqLen, hw.shutdownExitActions);
    checkSideActions(hw.abSeq, hw.abSeqLen, hw.abEnterActions);
    checkSideActions(hw.abSeq, hw.abSeqLen, hw.abExitActions);
    checkSideActions(hw.abShutSeq, hw.abShutSeqLen, hw.abShutEnterActions);
    checkSideActions(hw.abShutSeq, hw.abShutSeqLen, hw.abShutExitActions);

    auto ignitionTargetAvailableFor = [&](const char* targetId, uint8_t legacyTarget) {
        if (targetId && targetId[0]) {
            const auto* output = hw.channelRegistry.find(targetId, ChannelRegistry::Output);
            return output && output->installed && !output->mirrorOf[0] &&
                   ChannelRegistry::channelAddressable(*output);
        }
        return uniqueIgnitionOutputId(legacyTarget) != nullptr;
    };

    auto checkCustomBlockHardware = [&](const char* nm) {
        const auto* def = customDefFor(nm);
        if (!def) return false;
        if (def->type == 2 && !HardwareConfig::isSensorConfigured(def->sensor))
            addIssue(nm, "Custom while-block sensor is not configured", true);
        for (uint8_t i = 0; i < def->stepCount; i++) {
            const auto& step = def->steps[i];
            if (step.type == 0 && !RulesEngine::actuatorUsable(step.actuator))
                addIssue(nm, "Custom block commands an actuator that is not configured", true);
        }
        return true;
    };

    auto checkCommonBlockHardware = [&](const char* nm) {
        if (checkCustomBlockHardware(nm)) return;
        // Exact output references (including deliberate purpose overrides)
        // were fully checked above. Do not add legacy-purpose warnings here.
        if (isDeviceTargetBlock(nm)) return;
        if (strcmp(nm, "FuelSolClose") == 0) {
            if (!hw.hasFuelSol)
                addIssue(nm, "No main fuel shutoff configured - close command has no physical output", false);
        }
        else if (strcmp(nm, "StarterEnOn") == 0 || strcmp(nm, "StarterEnOff") == 0) {
            if (!hw.hasStarterEn)
                addIssue(nm, "No starter enable relay configured - starter enable command has no physical output", false);
        }
        else if (strcmp(nm, "StarterOff") == 0) {
            if (!hw.hasStarter)
                addIssue(nm, "No starter actuator configured - starter command has no physical output", false);
        }
        else if (strcmp(nm, "OilPumpOff") == 0) {
            if (!hw.hasOilPump)
                addIssue(nm, "No oil pump actuator configured - off command has no physical output", false);
        }
        else if (strcmp(nm, "CoolFanOn") == 0 || strcmp(nm, "CoolFanOff") == 0) {
            if (!hw.hasCoolFan)
                addIssue(nm, "No cooling fan actuator configured - fan command has no physical output", false);
        }
        else if (strcmp(nm, "AirstarterOn") == 0 || strcmp(nm, "AirstarterOff") == 0) {
            if (!hw.hasAirstarterSol)
                addIssue(nm, "No air starter valve configured - command has no physical output", false);
        }
        else if (strcmp(nm, "OilScavengeOn") == 0 || strcmp(nm, "OilScavengeOff") == 0) {
            if (!hw.hasOilScavengePump)
                addIssue(nm, "No oil scavenge pump configured - scavenge command has no physical output", false);
        }
        else if (strcmp(nm, "DrainValveOpen") == 0 || strcmp(nm, "DrainValveClose") == 0) {
            bool hasDrainValve = false;
            for (uint8_t i = 0; i < hw.channelRegistry.outputCount; ++i)
                if (hw.channelRegistry.outputs[i].installed &&
                    !strcmp(hw.channelRegistry.outputs[i].purpose, "drain_valve"))
                    hasDrainValve = true;
            if (!hasDrainValve)
                addIssue(nm, "No drain valve configured - drain command has no physical output", false);
        }
        else if (strcmp(nm, "WaitTOTCool") == 0) {
            if (Config::effectiveEgtSource() == 0)
                addIssue(nm, "No EGT source: waits until timeout; startup aborts, shutdown continues", false);
        }
        else if (strcmp(nm, "FinalStop") == 0) {
            const auto source = static_cast<FinalStop::SpeedSource>(Config::finalStopSpeedSource);
            if (!FinalStop::hasRequiredSpeedInputs(source))
                addIssue(nm, "Selected speed feedback is missing. Final stop uses the full spool-down delay.", false);
        }
    };

    // ── Check startup blocks ──────────────────────────────────
    for (int i = 0; i < _startupCount; i++) {
        const char* nm = _startupBlocks[i]->name();
        checkCommonBlockHardware(nm);

        // Targeted action blocks are validated against their exact selected
        // device above.
        if (isDeviceTargetBlock(nm)) {
            continue;
        }

        if (strcmp(nm, "StarterSpin") == 0) {
            if (!hw.hasN1Rpm)
                addIssue(nm, "Needs an N1 speed sensor. Without it, startup waits until the time runs out, then stops with a fault", true);
            if (!hw.hasStarter)
                addIssue(nm, "No starter actuator configured - this step moves nothing", false);
        }
        else if (strcmp(nm, "Spool") == 0) {
            if (!hw.hasN1Rpm)
                addIssue(nm, "Needs an N1 speed sensor. Without it, startup waits until the time runs out, then stops with a fault", true);
        }
        else if (strcmp(nm, "SafetyHold") == 0) {
            const bool anyFinalCheck = Config::safetyHoldCheckN1 || Config::safetyHoldCheckN2 ||
                Config::safetyHoldCheckP1 || Config::safetyHoldCheckP2 || Config::safetyHoldCheckOil ||
                Config::safetyHoldCheckEgt || Config::safetyHoldCheckFlame || Config::safetyHoldCheckBattery;
            if (!anyFinalCheck)
                addIssue(nm, "No Final Startup Check is enabled - choose at least one installed sensor", true);
            if (Config::safetyHoldMs <= 0 || Config::safetyHoldTimeoutMs <= 0 ||
                Config::safetyHoldTimeoutMs < Config::safetyHoldMs)
                addIssue(nm, "The final check needs a stable time and a timeout above 0", true);
            if (Config::safetyHoldCheckN1 && !hw.hasN1Rpm) addIssue(nm, "N1 check is enabled but N1 is not configured", true);
            if (Config::safetyHoldCheckN2 && !hw.hasN2Rpm) addIssue(nm, "N2 check is enabled but N2 is not configured", true);
            if (Config::safetyHoldCheckP1 && !hw.hasP1) addIssue(nm, "P1 check is enabled but P1 pressure is not configured", true);
            if (Config::safetyHoldCheckP2 && !hw.hasP2) addIssue(nm, "P2 check is enabled but P2 pressure is not configured", true);
            if (Config::safetyHoldCheckOil && !hw.hasOilPress) addIssue(nm, "Oil check is enabled but oil pressure is not configured", true);
            if (Config::safetyHoldCheckEgt && Config::effectiveEgtSource() == 0) addIssue(nm, "EGT check is enabled but no engine temperature source is selected", true);
            if (Config::safetyHoldCheckFlame && !hw.hasFlame) addIssue(nm, "Flame check is enabled but the flame sensor is not configured", true);
            if (Config::safetyHoldCheckBattery && !hw.hasBattVoltage) addIssue(nm, "Battery voltage check is enabled but its sensor is not configured", true);
            if (Config::safetyHoldCheckOil && Config::safetyHoldOilUseSharedMin &&
                isfinite(Config::safetyHoldMaxOil) && Config::safetyHoldMaxOil < Config::oilRunningMin)
                addIssue(nm, "Final oil pressure maximum is below the shared minimum", true);
        }
        else if (strcmp(nm, "FlameConfirm") == 0) {
            if (!hw.hasFlame)
                // ERROR (not warning): without a flame sensor this block always aborts startup.
                // Bench mode bypasses the error gate so testing still works.
                addIssue(nm, "No flame sensor is fitted, so this step always stops startup. "
                             "Use temperature confirmation or a timed delay instead, "
                             "or enable Bench Mode to test without sensors.", true);
        }
        else if (strcmp(nm, "TempConfirm") == 0) {
            if (Config::effectiveEgtSource() == 0)
                // ERROR: TempConfirm without a selected EGT sensor always aborts.
                addIssue(nm, "No TOT/TIT sensor is fitted, so this step always stops startup. "
                             "Use flame confirmation or a timed delay instead, "
                             "or enable Bench Mode to test without sensors.", true);
        }
        else if (strcmp(nm, "OilPrime") == 0) {
            if (Config::startupOilArmTimeoutMs <= 0)
                addIssue(nm, "Oil prime needs a hold time and a timeout above 0", true);
            if (!hw.hasOilPump)
                addIssue(nm, "No oil pump actuator configured - this step waits until its time runs out and moves nothing", false);
            // (OilPrime drives the pump directly at a fixed % when the oil control loop is
            //  off, so it still builds pressure without the loop — no warning needed.)
        }
        else if (strcmp(nm, "OilPumpOn") == 0) {
            if (!hw.hasOilPump)
                addIssue(nm, "No oil pump actuator configured - stock pre-lube step has no physical output", false);
        }
        else if (strcmp(nm, "IgniterOn") == 0) {
            if (!ignitionTargetAvailableFor(hw.startupDeviceTarget[i], hw.startupIgnitionTarget[i]))
                addIssue(nm, "Selected ignition output (igniter/glow) not fitted - light-up has no ignition", false);
        }
        else if (strcmp(nm, "IgniterOff") == 0) {
            if (!ignitionTargetAvailableFor(hw.startupDeviceTarget[i], hw.startupIgnitionTarget[i]))
                addIssue(nm, "Selected ignition output is not configured - off command has no physical output", false);
        }
        else if (strcmp(nm, "FuelOpen") == 0) {
            if (!hw.hasFuelSol)
                addIssue(nm, "No main fuel shutoff configured - main fuel cannot be opened", false);
        }
        else if (strcmp(nm, "FuelPulse") == 0) {
            if (!hw.hasFuelSol)
                addIssue(nm, "No main fuel shutoff configured - prime pulse has no physical output", false);
        }
        else if (strcmp(nm, "FuelPumpIdle") == 0) {
            if (!hw.hasThrottle)
                addIssue(nm, "No main fuel metering output configured - idle fuel demand has no physical output", false);
        }
        else if (strcmp(nm, "ModifiedIdle") == 0 || strcmp(nm, "ThrottleSet") == 0) {
            if (!hw.hasThrottle)
                addIssue(nm, "No main fuel metering output configured - fuel demand has no physical output", false);
        }
        else if (strcmp(nm, "WaitForInput") == 0 || strcmp(nm, "WaitForInputOff") == 0) {
            const auto* wait = static_cast<WaitForInput*>(_startupBlocks[i]);
            if (wait->timeoutMs < 500)
                addIssue(nm, "Waiting for an input needs a timeout above 0", true);
            if (wait->channelIdx < 0 || wait->channelIdx >= HardwareConfig::MAX_DI ||
                hw.diCh[wait->channelIdx].pin < 0)
                addIssue(nm, "No switch assigned to the selected DI channel - startup cannot continue", true);
        }
        else if (strcmp(nm, "BleedOpen") == 0 || strcmp(nm, "BleedClose") == 0) {
            if (!hw.hasBleedValve)
                addIssue(nm, "No bleed valve configured - this step does nothing", false);
        }
        else if (strcmp(nm, "FuelPump2Set") == 0 || strcmp(nm, "FuelPumpRamp") == 0 ||
                 strcmp(nm, "FuelPump2On") == 0 || strcmp(nm, "FuelPump2Off") == 0) {
            if (!hw.hasFuelPump2)
                addIssue(nm, "No secondary fuel pump configured - this step does nothing", false);
        }
        else if (strcmp(nm, "GovernorHold") == 0) {
            if (!hw.hasN2Rpm)
                addIssue(nm, "No N2 speed sensor is fitted. This step waits until its time runs out", false);
            else if (Config::governorTargetRpm <= 0.0f)
                addIssue(nm, "The governor target speed is 0. This step waits until its time runs out", false);
        }
    }

    // ── Startup sequence structural checks ────────────────────
    if (_startupCount == 0) {
        addIssue("startup", "Startup sequence is empty - START is blocked", true, true);
        // Structural: a zero-block sequence never completes or calls back —
        // STARTUP would hang. Bench mode must not be able to bypass this.
    } else {
        // Warn if no sustained fuel-delivery block is present. FuelPulse is
        // intentionally pre-prime only and does not mark a combustion attempt.
        bool hasFuelDelivery = controllerStartupOutputs & ((1u<<RulesEngine::THROTTLE)|(1u<<RulesEngine::FUEL_SOL)|(1u<<RulesEngine::FUEL_PUMP2));
        bool hasFuelPulseOnly = false;
        bool hasSpoolAction = controllerStartupOutputs & ((1u<<RulesEngine::STARTER)|(1u<<RulesEngine::AIRSTARTER));
        for (int i = 0; i < _startupCount; i++) {
            const char* nm = _startupBlocks[i]->name();
            if (strcmp(nm, "FuelPulse") == 0) hasFuelPulseOnly = true;
            if (strcmp(nm, "StarterSpin") == 0 || strcmp(nm, "Spool") == 0 ||
                strcmp(nm, "AirstarterOn") == 0)
                hasSpoolAction = true;
            // Set Output and side actions can command the same fuel hardware
            // as dedicated blocks, including independently assigned outputs.
            for (int j = 0; j < HardwareConfig::MAX_SEQ_SIDE_ACTIONS && (!hasSpoolAction || !hasFuelDelivery); j++) {
                const auto& enter = hw.startupEnterActions[i][j];
                const auto& exit = hw.startupExitActions[i][j];
                if (enter.enabled && enter.value > 0.01f &&
                    (enter.actuator == RulesEngine::STARTER || enter.actuator == RulesEngine::AIRSTARTER))
                    hasSpoolAction = true;
                if ((enter.enabled && RulesEngine::isFuelDeliveryCommand(enter.actuator, enter.value)) ||
                    (exit.enabled && RulesEngine::isFuelDeliveryCommand(exit.actuator, exit.value)))
                    hasFuelDelivery = true;
            }
            if (!hasFuelDelivery) {
                if (const auto* def = customDefFor(nm)) {
                    for (uint8_t j = 0; j < def->stepCount && !hasFuelDelivery; ++j) {
                        const auto& step = def->steps[j];
                        hasFuelDelivery = step.type == 0 &&
                            RulesEngine::isFuelDeliveryCommand(step.actuator, step.value);
                    }
                }
            }
            if (strcmp(nm, "FuelOpen") == 0 || strcmp(nm, "FuelPumpIdle") == 0 ||
                strcmp(nm, "FuelPumpRamp") == 0 || strcmp(nm, "FuelPump2Set") == 0 ||
                strcmp(nm, "FuelPump2On") == 0) {
                hasFuelDelivery = true;
            }
        }
        if (!hasFuelDelivery) {
            addIssue("FuelOpen", hasFuelPulseOnly
                ? "FuelPulse only: pre-prime is not sustained fuel delivery and does not trigger hot cooldown."
                : "No sustained startup fuel delivery: add a fuel valve/pump command.",
                false);
        }
        if (!hasSpoolAction) {
            addIssue("startup",
                "No starter action: add one unless external/manual spooling is intentional.",
                false);
        }

        // Pressure protection arms through its own monitoring phases, not
        // through the presence of an unrelated startup sequence block.

    }

    // ── Fitted-but-never-opened output checks ─────────────────
    // The fuel solenoid is driven solely from fuelSolOpen (FuelOpen/FuelPulse
    // or a custom-step / side-action FUEL_SOL demand). A pump-only sequence
    // cranks and "completes" with the valve shut — warn, don't block.
    // Same idea for the starter enable relay: starterDemand only reaches the
    // ESC while starterEnabled is true (StarterSpin sets it itself; custom
    // steps driving the starter need StarterEnOn or a STARTER_ENABLE action).
    {
        auto sideActionSets = [&](uint8_t actuator, float minVal) {
            for (int i = 0; i < hw.startupSeqLen; i++) {
                for (int j = 0; j < HardwareConfig::MAX_SEQ_SIDE_ACTIONS; j++) {
                    const auto& ea = hw.startupEnterActions[i][j];
                    const auto& xa = hw.startupExitActions[i][j];
                    if ((ea.enabled && ea.actuator == actuator && ea.value >= minVal) ||
                        (xa.enabled && xa.actuator == actuator && xa.value >= minVal))
                        return true;
                }
            }
            return false;
        };
        auto customStepSets = [&](const char* nm, uint8_t actuator, float minVal) {
            const auto* def = customDefFor(nm);
            if (!def) return false;
            for (uint8_t s = 0; s < def->stepCount; s++) {
                const auto& st = def->steps[s];
                if (st.type == 0 && st.actuator == actuator && st.value >= minVal)
                    return true;
            }
            return false;
        };

        if (hw.hasFuelSol) {
            bool solOpened = (controllerStartupOutputs&(1u<<RulesEngine::FUEL_SOL)) || sideActionSets(RulesEngine::FUEL_SOL, 0.5f);
            for (int i = 0; i < _startupCount && !solOpened; i++) {
                const char* nm = _startupBlocks[i]->name();
                if (strcmp(nm, "FuelOpen") == 0 || strcmp(nm, "FuelPulse") == 0 ||
                    customStepSets(nm, RulesEngine::FUEL_SOL, 0.5f))
                    solOpened = true;
            }
            if (!solOpened)
                addIssue("FuelOpen", "Fuel shutoff never opens: add a startup valve command.", false);
        }

        if (hw.hasStarterEn) {
            bool starterDriven = sideActionSets(RulesEngine::STARTER, 0.01f);
            bool enableOn      = (controllerStartupOutputs&((1u<<RulesEngine::STARTER)|(1u<<RulesEngine::STARTER_ENABLE))) || sideActionSets(RulesEngine::STARTER_ENABLE, 0.5f);
            for (int i = 0; i < _startupCount; i++) {
                const char* nm = _startupBlocks[i]->name();
                if (strcmp(nm, "StarterSpin") == 0 || strcmp(nm, "StarterEnOn") == 0)
                    enableOn = true;
                if (customStepSets(nm, RulesEngine::STARTER, 0.01f))
                    starterDriven = true;
                if (customStepSets(nm, RulesEngine::STARTER_ENABLE, 0.5f))
                    enableOn = true;
            }
            if (starterDriven && !enableOn)
                addIssue("Starter", "Starter enable stays OFF: add StarterEnOn before starter demand.", false);
        }
    }

    // ── Startup combustion-confirmation sanity check ──────────
    bool hasCombustionConfirmation = false;
    bool hasTimedIgnition = false;
    bool ignitionOn = false;
    for (int i = 0; i < _startupCount; i++) {
        const char* nm = _startupBlocks[i]->name();
        if (strcmp(nm, "FlameConfirm") == 0 || strcmp(nm, "TempConfirm") == 0)
            hasCombustionConfirmation = true;
        if (strcmp(nm, "IgniterOn") == 0)
            ignitionOn = true;
        if (strcmp(nm, "IgniterOff") == 0)
            ignitionOn = false;
        if (ignitionOn && strcmp(nm, "TimedDelay") == 0)
            hasTimedIgnition = true;
    }
    // Only advise sensor-based confirmation when a combustion sensor is
    // actually fitted — on a sensor-free timed engine, timed light-up is the
    // only option, so the warning would be noise.
    const bool combustionSensorFitted = hw.hasTot || hw.hasTit || hw.hasFlame || hw.hasN1Rpm;
    if (hasTimedIgnition && !hasCombustionConfirmation && combustionSensorFitted)
        addIssue("TimedDelay", "Timed light-up does not verify combustion. Add a suitable feedback check if needed.", false);

    // ── Shutdown sequence structural check ────────────────────
    if (_shutdownCount == 0) {
        // Structural: you should not be able to start what you cannot stop.
        addIssue("shutdown", "Shutdown sequence is empty - STOP/faults fall back to an immediate all-off with no cooldown", true, true);
    }

    for (int i = 0; i < _shutdownCount; i++) {
        const char* nm = _shutdownBlocks[i]->name();
        checkCommonBlockHardware(nm);
        if (strcmp(nm, "RPMDrop") == 0 && !hw.hasN1Rpm)
            addIssue(nm, "No N1 speed sensor is fitted. This step waits until its time runs out, then continues", false);
        if (strcmp(nm, "RPMDrop") == 0 && Config::shutdownRpmDropTimeoutMs <= 0)
            addIssue(nm, "Waiting for the rotor to slow needs a timeout above 0. Remove the step if it is not used", true);
        else if (strcmp(nm, "CooldownSpin") == 0) {
            if (Config::shutdownCooldownTimeoutMs <= 0)
                addIssue(nm, "Cooldown needs a timeout above 0. Remove the step if it is not used", true);
            const bool coolUsesStarter = hw.hasStarter && Config::cooldownUseStarter;
            const bool coolUsesOil = hw.hasOilPump && Config::cooldownUseOilPump;
            const bool coolUsesScavenge = hw.hasOilScavengePump && Config::cooldownUseScavengePump;
            if (!coolUsesStarter && !coolUsesOil && !coolUsesScavenge)
                addIssue(nm, "No fitted cooldown actuator is enabled - block will only wait for temperature or timeout", false);
            if (Config::effectiveEgtSource() == 0)
                addIssue(nm, "No selected EGT source - cooldown will run until timeout instead of stopping by temperature", false);
        }
        else if (strcmp(nm, "WaitForInput") == 0 || strcmp(nm, "WaitForInputOff") == 0) {
            const auto* wait = static_cast<WaitForInput*>(_shutdownBlocks[i]);
            if (wait->channelIdx < 0 || wait->channelIdx >= HardwareConfig::MAX_DI ||
                hw.diCh[wait->channelIdx].pin < 0)
                addIssue(nm, "No switch assigned to the selected DI channel - shutdown cannot finish", true);
            if (wait->timeoutMs < 500)
                addIssue(nm, "Waiting for an input needs a timeout above 0", true);
        }
        if (strcmp(nm, "FinalStop") == 0 && Config::shutdownFinalStopTimeoutMs <= 0)
            addIssue(nm, "Final stop needs a timeout above 0. Remove the step if it is not used", true);
    }

    // ── Check AB ignition blocks ──────────────────────────────
    // AB is optional equipment — issues here should never block main engine START.
    // Skip entirely if no AB hardware is fitted (hasAbSol / hasAbPump).
    auto checkAbActuatorBlockHardware = [&](const char* nm) {
        checkCommonBlockHardware(nm);
        if (isDeviceTargetBlock(nm)) return;
        if ((strcmp(nm, "ABPumpOn") == 0 || strcmp(nm, "ABPumpOff") == 0) && !hw.hasAbPump) {
            addIssue(nm, "No AB pump actuator configured - block has no physical output", false);
        } else if ((strcmp(nm, "ABSolOpen") == 0 || strcmp(nm, "ABSolClose") == 0) && !hw.hasAbSol) {
            addIssue(nm, "No AB solenoid configured - block has no physical output", false);
        } else if ((strcmp(nm, "ABIgnOn") == 0 || strcmp(nm, "ABIgnOff") == 0) && !hw.hasIgniter2) {
            addIssue(nm, "No AB igniter actuator configured - block has no physical output", false);
        }
    };
    auto checkAbIgnitionBlock = [&](const char* nm) {
        checkAbActuatorBlockHardware(nm);
        if (strcmp(nm, "ABIgnite") == 0) {
            const bool torchActive = g_blkABIgnite.useTorch;
            if (!torchActive && !g_blkABIgnite.useIgniter)
                addIssue(nm, "No active ignition method - enable Torch, the AB igniter, or both", false);
            if (g_blkABIgnite.useIgniter && !hw.hasIgniter2)
                addIssue(nm, "AB igniter is enabled but no secondary igniter actuator is configured", false);
            if (g_blkABIgnite.useTorch && Config::abTorchGuardMode == 2)
                addIssue(nm, "Torch temperature guard is Off; the normal engine over-temperature shutdown remains active", false);
            if (g_blkABIgnite.useTorch && Config::abTorchGuardMode == 1 &&
                (Config::abTorchTotLimit <= 0.0f ||
                 (Config::primaryEgtLimitC() > 0.0f && Config::abTorchTotLimit >= Config::primaryEgtLimitC())))
                addIssue(nm, "Custom torch cut should be above 0 and below the main engine temperature shutdown", false);
        }
        else if (strcmp(nm, "ABFlameConfirm") == 0) {
            if ((g_blkABFlameConfirm.flameMode == 0 || g_blkABFlameConfirm.flameMode == 3) && !hw.hasAbFlame)
                addIssue(nm, "AB flame sensor mode is selected but no dedicated AB flame sensor is configured", false);
            if (g_blkABFlameConfirm.flameMode == 1 && Config::effectiveEgtSource() == 0)
                addIssue(nm, "EGT-rise confirmation is selected but no TOT/TIT sensor is configured", false);
        }
        else if (strcmp(nm, "ABCheckReady") == 0) {
            if ((g_blkABCheckReady.minN1 > 0.0f || g_blkABCheckReady.maxN1 > 0.0f) && !hw.hasN1Rpm)
                addIssue(nm, "N1 ignition window is configured but no N1 RPM sensor is available - AB check will abort", false);
            if (g_blkABCheckReady.maxTotForLight > 0.0f && Config::effectiveEgtSource() == 0)
                addIssue(nm, "EGT light-up ceiling is configured but no TOT/TIT source is selected - AB check will abort", false);
        }
        else if (strcmp(nm, "ABStabilize") == 0) {
            if (g_blkABStabilize.stabilizeMaxTot > 0.0f && Config::effectiveEgtSource() == 0)
                addIssue(nm, "AB stabilize EGT limit is configured but no TOT/TIT source is selected - stabilize will fault", false);
        }
    };

    const bool abFitted = hw.hasAbSol || hw.hasAbPump;
    if (hw.hasAfterburner && !abFitted)
        addIssue("Afterburner", "Afterburner is enabled but no AB fuel output is configured", false);
    if (abFitted) {
        const bool hasRegistryAbCommand = Hardware::registryPurposeInputIndex("ab_command") >= 0;
        const bool hasRegistryAbFire = Hardware::registryPurposeInputIndex("ab_fire") >= 0;
        if (Config::abPumpControlMode == 2 && hw.abInputPin < 0 && !hasRegistryAbCommand)
            addIssue("AB Pump", "Dedicated AB input pump command is selected but no AB input pin is configured", false);
        if (hw.abTriggerSource == 2 && hw.abSwitchPin < 0 && !hasRegistryAbFire)
            addIssue("AB Trigger", "Physical-switch trigger is selected but no Afterburner command switch is configured", false);
        if (hw.abTriggerSource == 3 && hw.abInputPin < 0 && !hasRegistryAbCommand)
            addIssue("AB Trigger", "Analog / RC trigger is selected but no AB input pin is configured", false);
        if (_abIgnCount == 0) {
            const char* defAbIgn[] = {
                "ABCheckReady", "ABSolOpen", "ABPumpOn", "ABIgnite", "ABFlameConfirm", "ABStabilize"
            };
            for (const char* nm : defAbIgn) checkAbIgnitionBlock(nm);
        }
        for (int i = 0; i < _abIgnCount; i++) {
            checkAbIgnitionBlock(_abIgnBlocks[i]->name());
        }
        // Custom sequences must state their light-up evidence explicitly.
        // Stabilization is optional, but cannot substitute for confirmation.
        if (_abIgnCount > 0) {
            bool hasStabilize = false, hasFlameConfirm = false;
            int abPumpOnIndex = -1, abIgniteIndex = -1;
            for (int i = 0; i < _abIgnCount; i++) {
                if (strcmp(_abIgnBlocks[i]->name(), "ABStabilize") == 0) hasStabilize = true;
                if (strcmp(_abIgnBlocks[i]->name(), "ABFlameConfirm") == 0) hasFlameConfirm = true;
                if (strcmp(_abIgnBlocks[i]->name(), "ABPumpOn") == 0 && abPumpOnIndex < 0) abPumpOnIndex = i;
                if (strcmp(_abIgnBlocks[i]->name(), "ABIgnite") == 0 && abIgniteIndex < 0) abIgniteIndex = i;
            }
            if (!hasFlameConfirm)
                addIssue("ABFlameConfirm", "Add the afterburner flame check, then choose sensor, EGT rise or timed under Afterburner.", true);
            if (!hasStabilize)
                addIssue("ABStabilize", "AB enters Running without a stabilization hold after flame confirmation.", false);
            if (hw.hasAbPump && g_blkABIgnite.useTorch && abIgniteIndex >= 0 &&
                (abPumpOnIndex < 0 || abPumpOnIndex > abIgniteIndex))
                addIssue("ABIgnite", "Hot-streak occurs before the fitted AB pump is commanded on. Verify fuel before torch ignition.", false);
        }
        if (_abShutCount == 0) {
            const char* defAbShut[] = { "ABSolClose", "ABPumpOff" };
            for (const char* nm : defAbShut) checkAbActuatorBlockHardware(nm);
        }
        for (int i = 0; i < _abShutCount; i++) {
            checkAbActuatorBlockHardware(_abShutBlocks[i]->name());
        }
    }

    // ── Config sanity checks (not tied to a specific block) ──────
    if (hw.hasDynamicIdle &&
        ((Config::idleSource == 0 && !hw.hasN1Rpm) ||
         (Config::idleSource == 1 && !hw.hasN2Rpm) ||
         (Config::idleSource == 2 && !hw.hasP1) ||
         (Config::idleSource == 3 && !hw.hasP2)))
        addIssue("DynamicIdle", "The selected idle feedback source is not configured in Hardware", true);
    if (Config::pullbackN2Enabled) {
        if (!hw.hasN2Rpm)
            addIssue("N2 Pullback", "N2 soft pullback is enabled but no effective N2 RPM sensor is configured", false);
        else if (Config::pullbackN2SoftRpm <= 0.0f || Config::pullbackN2HardRpm <= 0.0f)
            addIssue("N2 Pullback", "N2 soft pullback is enabled but start/full RPM is 0 - pullback will not reduce throttle", false);
    }

    if (hw.safetyOverspeed && !hw.hasN1Rpm)
        addIssue("Overspeed", "Overspeed safety is enabled but no N1 RPM sensor is configured", true);
    if (hw.safetyN2Overspeed) {
        if (!hw.hasN2Rpm)
            addIssue("N2 Overspeed", "N2 overspeed safety is enabled but no N2 RPM sensor is configured", true);
        else if (Config::n2RpmLimit <= 0.0f)
            addIssue("N2 Overspeed", "N2 overspeed safety is enabled but the hard N2 RPM limit is 0", true);
        else {
            if (Config::pullbackN2Enabled &&
                ((Config::pullbackN2SoftRpm > 0.0f && Config::pullbackN2SoftRpm >= Config::n2RpmLimit) ||
                 (Config::pullbackN2HardRpm > 0.0f && Config::pullbackN2HardRpm >= Config::n2RpmLimit)))
                addIssue("N2 Pullback", "N2 gradual pullback starts or reaches its full effect at or above the hard N2 shutdown limit", false);
            if (hw.hasGovernor && Config::governorTargetRpm > 0.0f &&
                Config::governorTargetRpm + Config::governorBandRpm >= Config::n2RpmLimit)
                addIssue("N2 Governor", "Governor target plus no-correction band reaches the hard N2 shutdown limit", false);
            if (hw.hasDynamicIdle && Config::idleSource == 1 && HardwareConfig::idleTarget(0,Config::idleTargetRpm) >= Config::n2RpmLimit)
                addIssue("DynamicIdle", "N2-based idle target is at/above the hard N2 shutdown limit", false);
            if (Config::n2WarnRpm > 0.0f && Config::n2WarnRpm >= Config::n2RpmLimit)
                addIssue("N2 Cluster Warning", "Cluster N2 warning is at/above the hard N2 shutdown limit", false);
        }
    }
    if (Config::pullbackP1Enabled && (!hw.hasP1 || Config::pullbackP1Hard <= Config::pullbackP1Soft))
        addIssue("P1 Pullback", !hw.hasP1 ? "P1 limiter enabled without a P1 sensor" : "P1 full-reduction value must be above its begin value", false);
    if (Config::pullbackP2Enabled && (!hw.hasP2 || Config::pullbackP2Hard <= Config::pullbackP2Soft))
        addIssue("P2 Pullback", !hw.hasP2 ? "P2 limiter enabled without a P2 sensor" : "P2 full-reduction value must be above its begin value", false);
    if (Config::pullbackTorqueEnabled && (!hw.hasTorque || Config::pullbackTorqueHard <= Config::pullbackTorqueSoft))
        addIssue("Torque Pullback", !hw.hasTorque ? "Torque limiter enabled without a torque sensor" : "Torque full-reduction value must be above its begin value", false);
    if (Config::p1TripEnabled && Config::p1TripLimit > 0.0f && !hw.hasP1) addIssue("P1 Hard Trip", "P1 hard trip is configured without a P1 sensor", true);
    if (Config::p2TripEnabled && Config::p2TripLimit > 0.0f && !hw.hasP2) addIssue("P2 Hard Trip", "P2 hard trip is configured without a P2 sensor", true);
    if (Config::torqueTripEnabled && Config::torqueTripLimit > 0.0f && !hw.hasTorque) addIssue("Torque Hard Trip", "Torque hard trip is configured without a torque sensor", true);
    if (hw.safetyOvertemp) {
        if (Config::effectiveEgtSource() == 0)
            addIssue("Overtemp", "Overtemp safety is enabled but no selected TOT/TIT source is configured", true);
        else if (Config::primaryEgtLimitC() <= 0.0f)
            addIssue("Overtemp", "Selected EGT hard limit is 0 - overtemperature shutdown is disabled", false);
    }
    auto hasOilSafetySwitch = [&](const char* role) {
        for (int i = 0; i < HardwareConfig::MAX_DI; ++i) {
            if (hw.diCh[i].pin >= 0 && strcmp(hw.diCh[i].role, role) == 0) return true;
        }
        for (uint8_t i = 0; i < hw.channelRegistry.inputCount; ++i) {
            const auto& c = hw.channelRegistry.inputs[i];
            if (c.installed && (strcmp(c.role, role) == 0 || strcmp(c.purpose, role) == 0)) return true;
        }
        return false;
    };
    if (hw.safetyLowOil && !hw.hasOilPress && !hasOilSafetySwitch("low_oil_switch") && !hasOilSafetySwitch("oil_zero_switch"))
        addIssue("Oil Safety", "Oil-pressure protection requires an oil pressure sensor or switch", true);
    if (hw.safetyLowOil && !hw.hasOilLoop && hw.hasOilPress && Config::oilRunningMin <= 0.0f)
        addIssue("Oil Safety", "Running oil minimum is 0 - low-oil shutdown is disabled", false);
    if (hw.safetyFlameout) {
        int flameoutSrc = Config::flameoutSource;
        if (flameoutSrc == 0) {
            if (hw.hasFlame) flameoutSrc = 1;
            else if (hw.hasN1Rpm) flameoutSrc = 2;
            else if (Config::effectiveEgtSource() != 0) flameoutSrc = 3;
        }
        if ((flameoutSrc == 1 && !hw.hasFlame) ||
            (flameoutSrc == 2 && !hw.hasN1Rpm) ||
            (flameoutSrc == 3 && Config::effectiveEgtSource() == 0) ||
            flameoutSrc == 0) {
            addIssue("Flameout", "Flameout safety is enabled but the selected source is not configured", true);
        }
        else if (flameoutSrc == 3 && Config::flameoutEgtBelowC <= 0.0f
                 && Config::flameoutEgtFallRateCPerSec <= 0.0f) {
            addIssue("Flameout", "Both EGT flameout conditions are disabled", false);
        }
    }
    if (Config::startupEgtGuardEnabled) {
        if (Config::effectiveEgtSource()==0)
            addIssue("Startup Temperature","Fit the selected TOT/TIT input or disable startup guard",true);
        else if ((!Config::startupEgtImmediateEnabled || Config::startupEgtLimitC<=0) &&
                 (!Config::startupEgtDwellEnabled || Config::startupEgtDwellC<=0))
            addIssue("Startup Temperature","Set an immediate or timed startup temperature limit",true);
    }
    if (hw.safetyHotStart) {
        if (!hw.hasTot && !hw.hasTit)
            addIssue("Hot Start", "Hot-start safety is enabled but no TOT or TIT sensor is configured", true);
        else if (Config::preStartEgtLimitC <= 0.0f)
            addIssue("Hot Start", "Pre-start EGT limit is 0 - START is not blocked while the engine is hot", false);
    }
    if (hw.hasGovernor) {
        if (Config::governorTargetRpm <= 0.0f)
            addIssue("N2 speed control", "Automatic N2 speed control is enabled but Target N2 RPM is 0 - speed control will remain inactive", false);
        if (hw.hasPropPitch && hw.propPitchType == 2)
            addIssue("Governor", "Prop pitch uses relay fine/coarse two-position control with the configured N2 no-correction band", false);
        else if (hw.hasPropPitch && Config::governorPitchKp <= 0.0f)
            addIssue("Governor", "Prop pitch actuator is configured but Pitch Gain is 0 - governor will use throttle only", false);
    }
    if (hw.safetyOilTempHigh) {
        if (!hw.hasOilTemp)
            addIssue("Oil Temp", "Oil temperature safety is enabled but no oil temperature sensor is configured", true);
        else if (Config::oilTempLimit <= 0.0f)
            addIssue("Oil Temp", "Oil temperature limit is 0 - oil temperature shutdown is disabled", false);
    }
    if (hw.safetyFuelPressLow) {
        if (!hw.hasFuelPress)
            addIssue("Fuel Pressure", "Fuel pressure safety is enabled but no fuel pressure sensor is configured", true);
        else if (Config::fuelPressMin <= 0.0f)
            addIssue("Fuel Pressure", "Fuel pressure minimum is 0 - low fuel pressure shutdown is disabled", false);
    }
    if (hw.safetyBattLow) {
        if (!hw.hasBattVoltage)
            addIssue("Battery", "Battery safety is enabled but no voltage sensor is configured", true);
        else if (Config::battVoltMin <= 0.0f)
            addIssue("Battery", "Battery minimum is 0 - undervoltage shutdown is disabled", false);
    }
    if (hw.safetySurge) {
        if (!hw.hasN1Rpm)
            addIssue("Surge", "Surge safety is enabled but no N1 RPM sensor is configured", true);
        else if (Config::surgeDetectRpmVariance <= 0.0f)
            addIssue("Surge", "Surge variance threshold is 0 - surge shutdown is disabled", false);
    }

    const uint8_t relightTarget = (uint8_t)constrain(Config::relightIgnitionTarget, 0, 2);
    const bool hasRelightTarget = configuredIgnitionOutputAvailable(Config::relightOutputId, relightTarget);
    if (Config::relightEnabled && (!hw.hasN1Rpm || !hasRelightTarget)) {
        const char* reason = !hw.hasN1Rpm
            ? "no N1 RPM sensor is configured. Relight requires N1 feedback to prove the engine is still windmilling."
            : "the selected relight ignition output is not configured in Hardware.";
        char msg[180];
        snprintf(msg, sizeof(msg), "Auto-relight is enabled but %s Selected output: %s.",
                 reason, configuredIgnitionOutputName(Config::relightOutputId, relightTarget));
        addIssue("AutoRelight", msg, false);
    }
    else if (Config::relightEnabled) {
        int relightTriggerSrc = Config::relightTriggerSource;
        if (relightTriggerSrc == 0) {
            if (hw.hasFlame) relightTriggerSrc = 1;
            else if (hw.hasN1Rpm) relightTriggerSrc = 2;
            else if (Config::effectiveEgtSource() != 0) relightTriggerSrc = 3;
        }
        if ((relightTriggerSrc == 1 && !hw.hasFlame) ||
            (relightTriggerSrc == 2 && !hw.hasN1Rpm) ||
            (relightTriggerSrc == 3 && Config::effectiveEgtSource() == 0) ||
            relightTriggerSrc == 0) {
            addIssue("AutoRelight", "Auto-relight trigger source is not configured", false);
        } else if (relightTriggerSrc == 3 && Config::relightTriggerEgtBelowC <= 0.0f &&
                   Config::relightTriggerEgtFallRateCPerSec <= 0.0f) {
            addIssue("AutoRelight", "Both EGT relight-trigger conditions are disabled", false);
        }
        int relightConfirmSrc = Config::relightConfirmSource;
        if (relightConfirmSrc == 0) {
            if (relightTriggerSrc >= 1 && relightTriggerSrc <= 3)
                relightConfirmSrc = relightTriggerSrc;
            else if (hw.hasFlame) relightConfirmSrc = 1;
            else if (hw.hasN1Rpm) relightConfirmSrc = 2;
            else if (Config::effectiveEgtSource() != 0) relightConfirmSrc = 3;
        }
        if ((relightConfirmSrc == 1 && !hw.hasFlame) ||
            (relightConfirmSrc == 2 && !hw.hasN1Rpm) ||
            (relightConfirmSrc == 3 && Config::effectiveEgtSource() == 0) ||
            relightConfirmSrc == 0) {
            addIssue("AutoRelight", "Auto-relight confirmation source is not configured; relight will time out or abort", false);
        }
        else if (relightConfirmSrc == 3 && Config::relightTotRiseC <= 0.0f) {
            addIssue("AutoRelight", "EGT relight recovery rise is 0 - EGT-source relight cannot confirm success", false);
        }
        if (Config::relightMinRpm < Config::minRpm)
            addIssue("AutoRelight", "Relight uses the higher Minimum Running N1 threshold.", false);
        if (Config::relightTimeoutMs == 0)
            addIssue("AutoRelight", "Relight timeout is 0 - the ECU then stops trying after 30 seconds", false);
    }

    if (report && ed.seqIssueCount == 0)
        OT_DEBUG_PRINTLN("[VALIDATE] All sequences OK");
}

// Forward declarations for helpers that call mode-transition functions
// defined later in this file.
static void enterStandby();
static void enterShutdown(const char* by, const char* name = nullptr);
static void enterFaultShutdown();
static void handleCommand(const OTPacket& pkt);

static void cutCombustionAndStarterNow(bool writePhysical = true) {
    auto& ed = EngineData::instance();
    ed.throttleDemand = 0.0f; ed.abFuelOffset = 0.0f;
    ed.fuelSolOpen = false; ed.fuelPump2Demand = 0.0f;
    ed.igniterOn = false; ed.igniter2On = false;
    ed.sequenceIgnitionMask = 0;
    ed.glowPlugDemand = 0.0f; ed.wetGlowFuelDemand = 0.0f;
    ed.wetGlowSequenceMode = WetGlowControl::Automatic;
    ed.abSolOpen = false; ed.abPumpDemand = 0.0f;
    ed.starterDemand = 0.0f; ed.effectiveStarterDemand = 0.0f; ed.starterEnabled = false;
    ed.airstarterOpen = false;
    Hardware::cutRegistryHazardousDemands();
    if (writePhysical) Hardware::cutHazardousOutputsNow();
}

// ── General-purpose DI debounce state ────────────────────────
static unsigned long _diLastChange[HardwareConfig::MAX_DI] = {};
static bool          _diRawLast[HardwareConfig::MAX_DI]    = {};
static ConditionConfirmation _oilSwitchConfirmation[HardwareConfig::MAX_DI+ChannelRegistry::MAX_INPUT_CHANNELS];

// ── Run-time tracking ─────────────────────────────────────────
static bool          _runTimingActive       = false;

// ── Buzzer state machine ───────────────────────────────────────
// Drives a passive piezo on its reserved LEDC channel. Hardware owns the
// timer so changing beep pitch cannot retune an actuator that happens to use
// the same frequency/resolution pair.
// Patterns:
//   0 = silence
//   1 = fault     — rapid 2500 Hz beep (repeating, 100 ms on/off)
//   2 = RUNNING   — single 1800 Hz 500 ms beep (one-shot)
//   3 = STARTUP   — double chirp 1500 Hz (two 100 ms beeps, 150 ms gap, one-shot)
//   4 = SHUTDOWN  — single low 900 Hz 400 ms beep (one-shot)
static uint8_t       _buzzerPattern         = 0;
static uint8_t       _buzzerStep            = 0;
static unsigned long _buzzerNextMs          = 0;
static bool          _buzzerToneOn          = false;

static void buzzerTick() {
    if (!HardwareConfig::hasBuzzer || HardwareConfig::buzzerPin < 0) return;
    unsigned long now = millis();
    if ((int32_t)(now - _buzzerNextMs) < 0) return;
    if (_buzzerPattern == 0) {
        if (_buzzerToneOn) { Hardware::buzzerOff(); _buzzerToneOn = false; }
        return;
    }
    if (_buzzerPattern == 1) {  // fault: 100ms on / 100ms off rapid beep
        if (_buzzerToneOn) { Hardware::buzzerOff(); _buzzerToneOn = false; _buzzerNextMs = now + 100; }
        else               { Hardware::buzzerTone(2500); _buzzerToneOn = true; _buzzerNextMs = now + 100; }
    } else if (_buzzerPattern == 2) {  // RUNNING: 500ms single beep then stop
        Hardware::buzzerTone(1800); _buzzerToneOn = true;
        _buzzerPattern = 0; _buzzerStep = 0;
        _buzzerNextMs  = now + 500;
    } else if (_buzzerPattern == 3) {  // STARTUP begin: double chirp then stop
        if (_buzzerStep == 0) {
            Hardware::buzzerTone(1500); _buzzerToneOn = true;
            _buzzerStep = 1; _buzzerNextMs = now + 100;
        } else if (_buzzerStep == 1) {
            Hardware::buzzerOff(); _buzzerToneOn = false;
            _buzzerStep = 2; _buzzerNextMs = now + 150;
        } else if (_buzzerStep == 2) {
            Hardware::buzzerTone(1500); _buzzerToneOn = true;
            _buzzerStep = 3; _buzzerNextMs = now + 100;
        } else {
            Hardware::buzzerOff(); _buzzerToneOn = false;
            _buzzerPattern = 0; _buzzerStep = 0;
        }
    } else if (_buzzerPattern == 4) {  // SHUTDOWN: single low beep then stop
        Hardware::buzzerTone(900); _buzzerToneOn = true;
        _buzzerPattern = 0; _buzzerStep = 0;
        _buzzerNextMs  = now + 400;
    }
}

// ── Tool timers (STANDBY only) ────────────────────────────────
static unsigned long _fuelPrimeUntilMs      = 0;
static unsigned long _oilPrimeUntilMs       = 0;
static unsigned long _oilCalibrationUntilMs = 0;
static unsigned long _pressureCalibrationUntilMs = 0;
static int _pressureCalibrationPump = -1;
static uint8_t _pressureCalibrationActuator = 0;
static float _pressureCalibrationDemand = 0.0f;
static unsigned long _ignTestUntilMs        = 0;
static unsigned long _ign2TestUntilMs       = 0;
static unsigned long _startTestUntilMs      = 0;
static unsigned long _idleTestUntilMs       = 0;
static unsigned long _fuelCalibrationUntilMs = 0;
static unsigned long _oilScavTestUntilMs    = 0;
static unsigned long _coolFanTestUntilMs    = 0;
static unsigned long _airstarterTestUntilMs = 0;
static unsigned long _bleedValveTestUntilMs = 0;
static unsigned long _glowTestUntilMs       = 0;
static unsigned long _fuelPump2TestUntilMs  = 0;
static unsigned long _abSolTestUntilMs      = 0;
static unsigned long _abPumpTestUntilMs     = 0;
static unsigned long _starterEnTestUntilMs  = 0;
static unsigned long _propPitchTestUntilMs  = 0;
static unsigned long _registryOutputTestUntilMs = 0;
static uint8_t       _registryOutputTestIndex = 255;

static unsigned long _servoCalibrationUntilMs = 0;

static bool anyToolTimerActive() {
    // Also block actuator tests while extra cooldown is running — it controls the
    // starter, oil pump, and potentially other outputs that tests would conflict with.
    if (EngineData::instance().extraCooldownActive) return true;
    return _fuelPrimeUntilMs      || _oilPrimeUntilMs       ||
           _oilCalibrationUntilMs || _pressureCalibrationUntilMs ||
           _ignTestUntilMs        || _ign2TestUntilMs        ||
           _startTestUntilMs      ||
           _idleTestUntilMs       || _fuelCalibrationUntilMs || _oilScavTestUntilMs ||
           _coolFanTestUntilMs    || _airstarterTestUntilMs  ||
           _bleedValveTestUntilMs || _glowTestUntilMs        ||
           _propPitchTestUntilMs  ||
           _registryOutputTestUntilMs || EngineData::instance().servoCalibrationOutput != 255 ||
           _fuelPump2TestUntilMs  || _abSolTestUntilMs       ||
           _abPumpTestUntilMs     || _starterEnTestUntilMs;
}

// ── Relight state ─────────────────────────────────────────────
// Igniter held ON while relight criteria hold (flame gone, N1 above min, RUNNING).
// Cleared when: flame returns, N1 drops below min, or mode leaves RUNNING.
static bool          _relightActive    = false;
static unsigned long _relightBeginMs   = 0;
static float         _relightBeginEgt  = 0.0f;   // -1 = EGT unhealthy at relight start, baseline pending
static float         _relightBeginN1   = 0.0f;
static uint32_t      _relightBeginN1Seq = 0;
static uint32_t      _relightBeginEgtSeq = 0;
static uint32_t      _relightBeginFlameSeq = 0;
static bool          _emergencyShutdownActive = false;
static unsigned long _emergencyShutdownUntilMs = 0;

static bool deadlineExpired(unsigned long now, unsigned long deadline) {
    return deadline && (long)(now - deadline) >= 0;
}

// Zero is the inactive sentinel for every absolute output deadline. Preserve
// that contract even when a bounded timer lands exactly on millis() rollover.
static unsigned long deadlineAfter(unsigned long now, unsigned long durationMs) {
    const unsigned long deadline = now + durationMs;
    return deadline ? deadline : 1UL;
}

// Last manual SET_OIL_PCT demand — restored when the standby oil feed
// disengages or an oil-prime timer expires, so neither path silently wipes
// the operator's setting to 0. Reset on entering STANDBY.
static float _manualOilPct = 0.0f;
static int8_t _standbyOilActuator = -1;
static uint8_t _standbyOilOutputIndex = 255;
static unsigned long _standbyOilLastMs = 0;

// STOP's standby/fault path: release every temporary owner immediately while
// preserving the current mode so a configuration FAULT remains visible.
static void cancelTemporaryOutputOwners() {
    auto& ed = EngineData::instance();
    if (g_abSequencer.isRunning()) g_abSequencer.stopSequence();
    cutCombustionAndStarterNow();
    ed.abMode = ABMode::Off;
    ed.abTriggerActive = false;
    ed.extraCooldownActive = false;
    ed.extraCooldownUntilMs = 0;
    ed.oilTargetBar = 0.0f;
    ed.oilPumpPct = 0.0f;
    ed.oilScavengeDemand = 0.0f;
    ed.coolFanDemand = 0.0f;
    ed.bleedValveDemand = 0.0f;
    ed.propPitchDemand = Hardware::propPitchParkDemand();
    _manualOilPct = 0.0f;
    _standbyOilActuator = -1;
    _standbyOilOutputIndex = 255;
    _standbyOilLastMs = 0;
    _fuelPrimeUntilMs = _oilPrimeUntilMs = _ignTestUntilMs = 0;
    _oilCalibrationUntilMs = 0;
    _pressureCalibrationUntilMs = 0;
    _pressureCalibrationPump = -1;
    _ign2TestUntilMs = _startTestUntilMs = _idleTestUntilMs = 0;
    _fuelCalibrationUntilMs = 0;
    _oilScavTestUntilMs = _coolFanTestUntilMs = _airstarterTestUntilMs = 0;
    _bleedValveTestUntilMs = _glowTestUntilMs = _fuelPump2TestUntilMs = 0;
    _abSolTestUntilMs = _abPumpTestUntilMs = _starterEnTestUntilMs = 0;
    _propPitchTestUntilMs = _registryOutputTestUntilMs = 0;
    _registryOutputTestIndex = 255;
    ed.registryOutputTestIndex=255;
    for (uint8_t i = 0; i < ChannelRegistry::MAX_OUTPUT_CHANNELS; ++i)
        ed.registryOutputDemand[i] = 0.0f;
    Hardware::allOff();
}

static void checkToolTimers() {
    // FAULT is standby-like: tools work there, so their timers must expire too.
    SysMode m = EngineData::instance().mode;
    if (m != SysMode::STANDBY && m != SysMode::FAULT) return;
    auto& ed = EngineData::instance();
    unsigned long now = millis();
    if (deadlineExpired(now, _fuelPrimeUntilMs))  { ed.fuelSolOpen   = false; _fuelPrimeUntilMs = 0; }
    if (deadlineExpired(now, _oilCalibrationUntilMs)) {
        _oilCalibrationUntilMs = 0;
        _manualOilPct = 0.0f;
        if (!ed.standbyOilFeedActive || _standbyOilActuator != RulesEngine::OIL_PUMP)
            ed.oilPumpPct = 0.0f;
    }
    if (deadlineExpired(now, _oilPrimeUntilMs))   {
        // Hand off to the operator's manual SET_OIL_PCT value (0 if none was
        // set), keeping the standby feed floor while windmill protection is
        // active — symmetric with checkStandbyOilFeed()'s disengage path so a
        // later feed cycle can't resurrect a stale prime demand.
        ed.oilPumpPct = ed.standbyOilFeedActive
                      ? max(_manualOilPct, Config::standbyOilFeedPct)
                      : _manualOilPct;
        _oilPrimeUntilMs = 0;
    }
    if (deadlineExpired(now, _ignTestUntilMs))     { ed.igniterOn      = false; _ignTestUntilMs   = 0; }
    if (deadlineExpired(now, _ign2TestUntilMs))    { ed.igniter2On     = false; _ign2TestUntilMs  = 0; }
    if (deadlineExpired(now, _startTestUntilMs))   { ed.starterDemand = 0; ed.starterEnabled = false; _startTestUntilMs = 0; }
    if (deadlineExpired(now, _idleTestUntilMs))    { ed.throttleDemand = 0;    _idleTestUntilMs  = 0; }
    if (deadlineExpired(now, _fuelCalibrationUntilMs)) {
        ed.throttleDemand = 0.0f;
        _fuelCalibrationUntilMs = 0;
    }
    if (deadlineExpired(now, _oilScavTestUntilMs))    { ed.oilScavengeDemand = 0.0f; _oilScavTestUntilMs = 0; }
    if (deadlineExpired(now, _coolFanTestUntilMs))    { ed.coolFanDemand = 0.0f; _coolFanTestUntilMs = 0; }
    if (deadlineExpired(now, _airstarterTestUntilMs)) { ed.airstarterOpen  = false; _airstarterTestUntilMs = 0; }
    if (deadlineExpired(now, _bleedValveTestUntilMs)) { ed.bleedValveDemand = 0.0f; _bleedValveTestUntilMs = 0; }
    if (deadlineExpired(now, _glowTestUntilMs))       { ed.glowPlugDemand = 0.0f; ed.glowTestSelection = 0; _glowTestUntilMs = 0; }
    if (deadlineExpired(now, _fuelPump2TestUntilMs))  { ed.fuelPump2Demand = 0.0f;  _fuelPump2TestUntilMs  = 0; }
    if (deadlineExpired(now, _abSolTestUntilMs))      { ed.abSolOpen       = false; _abSolTestUntilMs      = 0; }
    if (deadlineExpired(now, _abPumpTestUntilMs))     { ed.abPumpDemand  = 0.0f;  _abPumpTestUntilMs     = 0; }
    if (deadlineExpired(now, _starterEnTestUntilMs))  { ed.starterEnabled  = false; _starterEnTestUntilMs  = 0; }
    if (deadlineExpired(now, _propPitchTestUntilMs))  { ed.propPitchDemand = Hardware::propPitchParkDemand(); _propPitchTestUntilMs = 0; }
    if (deadlineExpired(now, _registryOutputTestUntilMs)) {
        if (_registryOutputTestIndex < HardwareConfig::channelRegistry.outputCount)
            ed.registryOutputDemand[_registryOutputTestIndex] =
                constrain(HardwareConfig::channelRegistry.outputs[_registryOutputTestIndex].safeDemand, 0.0f, 1.0f);
        if(_registryOutputTestIndex<HardwareConfig::channelRegistry.outputCount) {
            const auto& c=HardwareConfig::channelRegistry.outputs[_registryOutputTestIndex];
            if(!strcmp(c.purpose,"status_led")||!strcmp(c.purpose,"fault_led"))StatusLED::_writeRegistryIndicator(!strcmp(c.purpose,"fault_led"),false);
        }
        _registryOutputTestIndex = 255;
        ed.registryOutputTestIndex=255;
        _registryOutputTestUntilMs = 0;
    }
}

static void releasePressureCalibration(bool preserveProtectedDemand = false) {
    if (_pressureCalibrationPump >= 0 && !preserveProtectedDemand)
        RulesEngine::applyProtectedActuatorDemand(_pressureCalibrationActuator, 0.0f);
    _pressureCalibrationPump = -1;
    _pressureCalibrationUntilMs = 0;
}

static void updatePressureCalibration() {
    if (_pressureCalibrationPump < 0) return;
    const auto& ed = EngineData::instance();
    const auto& output = HardwareConfig::channelRegistry.outputs[_pressureCalibrationPump];
    if (deadlineExpired(millis(), _pressureCalibrationUntilMs) || ed.stopSwitchActive ||
        (ed.stopSwitchConfigured && !ed.stopSwitchHealthy) || ed.standbyOilFeedActive ||
        ed.dryOilStopActive || ed.recoveryLockout || ed.faultShutdownActive ||
        WebServer::rebootPending() || WebServer::otaInProgress() ||
        !Config::profileMatch || ed.configLocked || ed.configStorageFault ||
        ed.mode != SysMode::STANDBY ||
        (output.driver == ChannelRegistry::I2cRelay && !I2CDeviceManager::channelAvailable(output))) {
        const bool protectedPump = ed.standbyOilFeedActive &&
            _standbyOilOutputIndex == _pressureCalibrationPump;
        releasePressureCalibration(protectedPump);
        return;
    }
    RulesEngine::applyProtectedActuatorDemand(_pressureCalibrationActuator, _pressureCalibrationDemand);
}

// ── Extra Cooldown monitor ────────────────────────────────────
// Runs while extraCooldownActive.  Stops when:
//   - Mode leaves STANDBY (e.g. START command cancels it)
//   - User-set timeout expires (iParam seconds from slider)
static void checkExtraCooldown() {
    auto& ed = EngineData::instance();
    if (!ed.extraCooldownActive) return;

    // Guard: cancel if mode changed (FAULT counts as standby-like)
    if (ed.mode != SysMode::STANDBY && ed.mode != SysMode::FAULT) {
        ed.extraCooldownActive = false;
        ed.starterDemand       = 0;
        ed.starterEnabled      = false;
        ed.oilPumpPct          = 0;
        ed.oilScavengeDemand   = 0.0f;
        ed.coolFanDemand       = 0.0f;
        ed.extraCooldownUntilMs  = 0;
        return;
    }

    if (deadlineExpired(millis(), ed.extraCooldownUntilMs)) {
        ed.extraCooldownActive = false;
        ed.starterDemand       = 0;
        ed.starterEnabled      = false;
        ed.oilPumpPct          = 0;
        ed.oilScavengeDemand   = 0.0f;
        ed.coolFanDemand       = 0.0f;
        ed.extraCooldownUntilMs  = 0;
        OT_DEBUG_PRINTLN("[OT] Extra cooldown complete (timeout)");
    }
}

// ── Relight monitor ───────────────────────────────────────────
// Keeps igniter ON continuously while relight criteria hold.
// Fuel stays open (engine was RUNNING) — SafetyMonitor detects re-ignition.
// Igniter type (relay = full-on / PWM = dwell pattern) is handled by Hardware layer.
static int effectiveRelightConfirmSource() {
    if (Config::relightConfirmSource >= 1 && Config::relightConfirmSource <= 3)
        return Config::relightConfirmSource;
    if (Config::relightTriggerSource >= 1 && Config::relightTriggerSource <= 3)
        return Config::relightTriggerSource;
    if (HardwareConfig::hasFlame) return 1;
    if (HardwareConfig::hasN1Rpm) return 2;
    if (Config::effectiveEgtSource() != 0) return 3;
    return 0;
}

static bool relightConfirmed(const EngineData& ed, uint32_t limitMs) {
    const auto inAttempt = [limitMs](uint32_t sampleMs) {
        return uint32_t(sampleMs - _relightBeginMs) < limitMs;
    };
    switch (effectiveRelightConfirmSource()) {
        case 1:
            return HardwareConfig::hasFlame && ed.flameHealthy && ed.flameDetected &&
                   ed.flameSampleSeq != _relightBeginFlameSeq && inAttempt(ed.flameSampleMs);
        case 2: {
            float target = fmaxf(Config::relightConfirmRpm, _relightBeginN1 + 100.0f);
            return HardwareConfig::hasN1Rpm && ed.n1Healthy && ed.n1Rpm >= target
                && ed.n1SampleSeq != _relightBeginN1Seq && inAttempt(ed.n1SampleMs);
        }
        case 3: {
            const bool tit = Config::effectiveEgtSource() == 2;
            const uint32_t seq = tit ? ed.titSampleSeq : ed.totSampleSeq;
            const uint32_t sampleMs = tit ? ed.titSampleMs : ed.totSampleMs;
            if (!Config::primaryEgtHealthy(ed) || seq == _relightBeginEgtSeq ||
                !inAttempt(sampleMs)) return false;
            if (_relightBeginEgt < 0.0f) {
                // EGT was unhealthy when the relight began — baseline on the
                // first healthy reading instead of confirming against 0.
                _relightBeginEgt = Config::primaryEgtC(ed);
                _relightBeginEgtSeq = seq;
                return false;
            }
            return Config::relightTotRiseC > 0.0f &&
                   Config::primaryEgtC(ed) >= (_relightBeginEgt + Config::relightTotRiseC);
        }
        default:
            return false;
    }
}

static void checkRelight() {
    if (!_relightActive) return;
    auto& ed = EngineData::instance();

    // Engine left RUNNING state — abort cleanly
    if (ed.mode != SysMode::RUNNING) {
        _relightActive  = false;
        _relightBeginMs = 0;
        commandConfiguredIgnitionOutput(Config::relightOutputId, (uint8_t)Config::relightIgnitionTarget, false);
        return;
    }
    const unsigned long hardRelightLimitMs = 30000;
    const unsigned long configuredRelightMs = Config::relightTimeoutMs > 0
        ? (unsigned long)Config::relightTimeoutMs : hardRelightLimitMs;
    const unsigned long relightLimitMs = min(configuredRelightMs, hardRelightLimitMs);
    const bool timedOut = millis() - _relightBeginMs >= relightLimitMs;

    // Failure: timeout or loss of the N1 airflow needed to fire safely. This
    // subsystem owns its failure response and does not depend on the separate
    // combustion-loss protection being enabled.
    const float minimumRelightRpm = Config::effectiveRelightMinRpm();
    const bool airflowValid = HardwareConfig::hasN1Rpm && ed.n1Healthy &&
                              ed.n1Rpm >= minimumRelightRpm;
    if (airflowValid && relightConfirmed(ed, relightLimitMs)) {
        _relightActive = false;
        commandConfiguredIgnitionOutput(Config::relightOutputId, (uint8_t)Config::relightIgnitionTarget, false);
        _relightBeginMs = 0;
        OT_DEBUG_PRINTLN("[OT] Relight successful");
        return;
    }
    if (!airflowValid || timedOut) {
        _relightActive  = false;
        _relightBeginMs = 0;
        commandConfiguredIgnitionOutput(Config::relightOutputId, (uint8_t)Config::relightIgnitionTarget, false);
        Serial.printf("[OT] Relight failed - %s (N1 %.0f, min %.0f)\n",
            !airflowValid ? "N1 below safe firing speed" : "timeout",
            (double)ed.n1Rpm, (double)minimumRelightRpm);
        g_safety.setExternalFault("RELIGHT_FAILED");
        enterFaultShutdown();
        return;
    }
    // Criteria still met — keep igniter on continuously
    commandConfiguredIgnitionOutput(Config::relightOutputId, (uint8_t)Config::relightIgnitionTarget, true);
}

// ── Windmilling oil protection in standby ────────────────────
// When a selected shaft is windmilling in STANDBY, run oil pump at a low feed
// duty to protect bearings. Source: 0=N1, 1=N2, 2=either fitted shaft.
// (_manualOilPct is declared above checkToolTimers(), which shares it.)

static void checkStandbyOilFeed() {
    auto& hw = HardwareConfig::instance();
    auto& ed = EngineData::instance();
    const bool trustedConfiguration = Config::profileMatch && !ed.configLocked;
    auto releaseOwnedPump = [&]() {
        if (_standbyOilActuator >= 0) {
            float restore = 0.0f;
            if (trustedConfiguration && _standbyOilActuator == RulesEngine::OIL_PUMP) {
                restore = constrain(_manualOilPct / 100.0f, 0.0f, 1.0f);
            } else if (trustedConfiguration && _standbyOilOutputIndex < hw.channelRegistry.outputCount) {
                restore = constrain(hw.channelRegistry.outputs[_standbyOilOutputIndex].safeDemand,
                                    0.0f, 1.0f);
            }
            if (trustedConfiguration)
                RulesEngine::applyActuatorDemand((uint8_t)_standbyOilActuator, restore);
            else
                RulesEngine::applyProtectedActuatorDemand((uint8_t)_standbyOilActuator, 0.0f);
        }
        ed.standbyOilFeedActive = false;
        ed.oilTargetBar = 0.0f;
        _standbyOilActuator = -1;
        _standbyOilOutputIndex = 255;
        _standbyOilLastMs = 0;
    };
    // A boot-time configuration fault can leave a valid settings section
    // alongside fallback hardware. Never run its oil request on that map.
    if (!trustedConfiguration) {
        if (ed.standbyOilFeedActive || _standbyOilActuator >= 0) releaseOwnedPump();
        return;
    }

    // An explicit ID never falls back to another pump. Empty is the migration
    // path for old files and resolves to the normal/sole fitted oil pump.
    const char* selectedId = Config::standbyOilOutputId;
    if (!selectedId[0]) {
        const char* soleOilPump = "";
        uint8_t oilPumpCount = 0;
        for (uint8_t i = 0; i < hw.channelRegistry.outputCount; ++i) {
            const auto& output = hw.channelRegistry.outputs[i];
            if (!output.installed || output.mirrorOf[0] ||
                strcmp(output.purpose, "oil_pump") ||
                !ChannelRegistry::channelAddressable(output)) continue;
            soleOilPump = output.id;
            ++oilPumpCount;
        }
        if (oilPumpCount == 1) selectedId = soleOilPump;
    }
    const auto* selected = selectedId[0]
        ? hw.channelRegistry.find(selectedId, ChannelRegistry::Output) : nullptr;
    const bool selectedUsable = selected && selected->installed && !selected->mirrorOf[0] &&
        ChannelRegistry::channelAddressable(*selected);
    const int8_t selectedActuator = selectedUsable
        ? HardwareConfig::outputActuatorForId(selectedId) : -1;
    const uint8_t selectedIndex = selectedUsable
        ? (uint8_t)(selected - hw.channelRegistry.outputs) : 255;

    if (!Config::standbyOilEnabled || !selectedUsable || selectedActuator < 0 ||
        (ed.mode != SysMode::STANDBY && ed.mode != SysMode::FAULT) ||
        ed.extraCooldownActive) {
        if (ed.standbyOilFeedActive || _standbyOilActuator >= 0) releaseOwnedPump();
        return;
    }
    if (_standbyOilActuator >= 0 &&
        (_standbyOilActuator != selectedActuator || _standbyOilOutputIndex != selectedIndex)) {
        releaseOwnedPump();
    }

    const bool n1Ok = hw.hasN1Rpm && ed.n1Healthy && ed.n1Rpm >= Config::standbyOilRpmLimit;
    const bool n2Ok = hw.hasN2Rpm && ed.n2Healthy && ed.n2Rpm >= Config::standbyOilRpmLimit;
    bool windmilling = false;
    switch (Config::standbyOilSource) {
        case 1:  windmilling = n2Ok; break;
        case 2:  windmilling = n1Ok || n2Ok; break;
        default: windmilling = n1Ok; break;
    }

    if (windmilling) {
        if (!ed.standbyOilFeedActive) {
            ed.standbyOilFeedActive = true;
            _standbyOilActuator = selectedActuator;
            _standbyOilOutputIndex = selectedIndex;
            _standbyOilLastMs = millis();
            OT_DEBUG_PRINTF("[OT] Windmilling oil protection ON (N1=%.0f N2=%.0f)\n",
                (double)ed.n1Rpm, (double)ed.n2Rpm);
        }
        float demandPct = constrain(Config::standbyOilFeedPct, 0.0f, 100.0f);
        int8_t matchingLoop = -1;
        if (Config::standbyOilFeedBar > 0.0f) {
            for (uint8_t i = 0; i < HardwareConfig::oilLoopCount; ++i) {
                if (HardwareConfig::oilLoops[i].enabled &&
                    HardwareConfig::oilLoops[i].pumpOutputIndex == selectedIndex) {
                    matchingLoop = (int8_t)i;
                    break;
                }
            }
        }
        if (matchingLoop >= 0) {
            const auto& loop = HardwareConfig::oilLoops[(uint8_t)matchingLoop];
            const bool binary = ChannelRegistry::driverIsOnOffOutput(selected->driver);
            const float minPct = binary ? 0.0f : max(demandPct, (float)loop.minDemandPct);
            const float maxPct = binary ? 100.0f : max(minPct, (float)loop.maxDemandPct);
            float& loopPct = Hardware::g_registryOilLoopPct[(uint8_t)matchingLoop];
            if (loopPct < minPct) loopPct = minPct;
            const unsigned long now = millis();
            float dt = _standbyOilLastMs ? (now - _standbyOilLastMs) / 1000.0f : 0.0025f;
            _standbyOilLastMs = now;
            dt = constrain(dt, 0.0005f, 0.05f);
            ed.oilTargetBar = Config::standbyOilFeedBar;
            if (loop.pressureInputIndex < hw.channelRegistry.inputCount &&
                ed.registryInputHealthy[loop.pressureInputIndex]) {
                const float pressure = constrain(ed.registryInputValue[loop.pressureInputIndex], 0.0f, 20.0f);
                const float deadband = loop.deadbandCentiBar / 100.0f;
                if (binary) {
                    if (pressure < ed.oilTargetBar - deadband) loopPct = 100.0f;
                    else if (pressure > ed.oilTargetBar + deadband) loopPct = 0.0f;
                } else {
                    const float error = ed.oilTargetBar - pressure;
                    if (fabsf(error) > deadband)
                        loopPct = constrain(loopPct + error * (loop.adjustScaleCenti / 100.0f) *
                                            (dt * 400.0f), minPct, maxPct);
                }
                demandPct = binary ? loopPct : max(demandPct, loopPct);
            }
            // A failed pressure sensor must not stop windmilling lubrication:
            // retain the configured fixed/floor demand until feedback recovers.
        }
        if (selectedActuator == RulesEngine::OIL_PUMP)
            demandPct = max(demandPct, _manualOilPct);
        // The registry demand holds this controller's previous command. Using
        // it as a floor prevents pressure feedback from ever reducing demand.
        // Standby rules can still override this command later in the loop.
        RulesEngine::applyActuatorDemand((uint8_t)selectedActuator,
                                         constrain(demandPct / 100.0f, 0.0f, 1.0f));
    } else if (ed.standbyOilFeedActive) {
        releaseOwnedPump();
        OT_DEBUG_PRINTF("[OT] Windmilling oil protection OFF (oil %.0f%%)\n", (double)ed.oilPumpPct);
    }
}

// ── General-purpose DI channel polling ───────────────────────
// Debounces each configured DI channel and fires role actions on rising edge.
// SysMode enum bit positions: STANDBY=0, STARTUP=1, RUNNING=2, SHUTDOWN=3, FAULT=4
static void checkGeneralDI() {
    auto& hw = HardwareConfig::instance();
    auto& ed = EngineData::instance();
    unsigned long now = millis();
    bool hasDiAbArm = false;
    bool diAbArmActive = false;
    bool hasManualLimpInput = false;
    bool manualLimpInputActive = false;
    bool manualLimpInputUnavailable = false;

    for (int i = 0; i < HardwareConfig::MAX_DI; i++) {
        if (hw.diCh[i].pin < 0) continue;

        bool rawActive = (digitalRead(hw.diCh[i].pin) == (hw.diCh[i].activeH ? HIGH : LOW));

        // Built-in 20 ms contact debounce; no user adjustment.
        if (rawActive != _diRawLast[i]) {
            _diLastChange[i] = now;
            _diRawLast[i]    = rawActive;
        }

        bool prevState = ed.diState[i];
        if ((now - _diLastChange[i]) >= SwitchDebounce::DelayMs) {
            ed.diState[i] = rawActive;
        }

        const char* roleForLevel = hw.diCh[i].role;
        uint8_t modeBitNow = (uint8_t)(1u << (int)ed.mode);
        const bool activeInMode = PressureSafety::oilSwitch(roleForLevel)
            ? PressureSafety::monitors(Config::oilSafetyModes,ed.mode)
            : (hw.diCh[i].activeModes & modeBitNow) != 0;
        if (strcmp(roleForLevel, "ab_arm") == 0 && activeInMode) {
            hasDiAbArm = true;
            if (ed.diState[i]) diAbArmActive = true;
        }
        if (strcmp(roleForLevel, "limp_mode") == 0 && activeInMode) {
            hasManualLimpInput = true;
            manualLimpInputActive |= ed.diState[i];
        }

        // Fault and E-Stop are LEVEL-sensitive while the engine operates:
        // an interlock already active when STARTUP begins must trip
        // immediately — edge-only handling missed a held-active input until
        // it was released and re-asserted. Still suppressed outside
        // STARTUP/RUNNING (noise in STANDBY must not block starts; firing in
        // FAULT would run the shutdown sequence and silently clear the
        // lockout). Triggering changes mode, so this fires once per event.
        const bool isFaultRole = strcmp(roleForLevel, "fault") == 0;
        const bool isEstopRole = strcmp(roleForLevel, "estop") == 0;
        const bool isLowOilSwitch = strcmp(roleForLevel, "low_oil_switch") == 0 && hw.safetyLowOil;
        const bool isOilZeroSwitch = strcmp(roleForLevel, "oil_zero_switch") == 0 && hw.safetyLowOil;
        const bool oilConfirmed=_oilSwitchConfirmation[i].update(
            (isLowOilSwitch||isOilZeroSwitch)&&PressureSafety::monitors(Config::oilSafetyModes,ed.mode)&&ed.diState[i]&&activeInMode&&
            (ed.mode==SysMode::STARTUP||ed.mode==SysMode::RUNNING),now,Config::lowOilConfirmMs);
        if ((isFaultRole || isEstopRole || oilConfirmed) && ed.diState[i] && activeInMode
            && (ed.mode == SysMode::STARTUP || ed.mode == SysMode::RUNNING)) {
            if (isFaultRole || isLowOilSwitch || isOilZeroSwitch) {
                // Replicate SafetyMonitor fault path:
                // set faultDescription with user message, then trigger shutdown
                if (hw.diCh[i].faultMsg[0]) {
                    strncpy(ed.faultDescription, hw.diCh[i].faultMsg,
                            sizeof(ed.faultDescription) - 1);
                    ed.faultDescription[sizeof(ed.faultDescription) - 1] = '\0';
                } else {
                    snprintf(ed.faultDescription, sizeof(ed.faultDescription),
                             (isLowOilSwitch || isOilZeroSwitch) ? "OIL_SWITCH: %s" : "INPUT_FAULT: %s",
                             hw.diCh[i].label[0] ? hw.diCh[i].label : roleForLevel);
                }
                // Inject the DI fault code into SafetyMonitor so that
                // enterFaultShutdown() reads the correct string via lastFault().
                // Without this, lastFault() returns null (or a stale code from a
                // previous safety fault), corrupting the event log and lastEvent.
                const char* diCode = isLowOilSwitch ? "LOW_OIL" :
                                     isOilZeroSwitch ? "OIL_ZERO" :
                                     (hw.diCh[i].faultCode[0] ? hw.diCh[i].faultCode : "DI_FAULT");
                g_safety.setExternalFault(diCode);
                Serial.printf("[DI] ch%d fault role triggered: %s\n", i, diCode);
                enterFaultShutdown();
            } else {
                strncpy(ed.lastEvent, "Emergency stop - DI channel", sizeof(ed.lastEvent) - 1);
                Serial.printf("[DI] ch%d estop role triggered\n", i);
                enterShutdown("input", hw.diCh[i].label);
            }
            continue;
        }

        // Rising edge: channel just became active
        if (ed.diState[i] && !prevState) {
            const char* role = hw.diCh[i].role;
            if (strcmp(role, "none") == 0 || strcmp(role, "sequence_gate") == 0) continue;

            // Check activeModes bitmask
            uint8_t modeBit = (uint8_t)(1u << (int)ed.mode);
            if (!(hw.diCh[i].activeModes & modeBit)) continue;

            if (strcmp(role, "ab_arm") == 0) {
                ed.abArmSwitchOn = true;
                OT_DEBUG_PRINTF("[DI] ch%d ab_arm active\n", i);

            } else if (strcmp(role, "limp_mode") == 0) {
                OT_DEBUG_PRINTF("[DI] ch%d limp_mode activated\n", i);

            } else if (strcmp(role, "ab_fire") == 0) {
                // Trigger AB fire — same effect as pressing AB FIRE button in the UI.
                // DI polling already runs on the ECU core, so avoid losing the
                // one-shot edge if the web command queue happens to be full.
                OT_DEBUG_PRINTF("[DI] ch%d ab_fire request active\n", i);
            }
            // "inhibit_start" role: state is stored in ed.diState[i] and checked in handleCommand(START)
        }

        // Falling edge: level-sensitive roles that clear on release
        if (!ed.diState[i] && prevState) {
            const char* role = hw.diCh[i].role;
            if (strcmp(role, "ab_arm") == 0) {
                ed.abArmSwitchOn = false;
                OT_DEBUG_PRINTF("[DI] ch%d ab_arm inactive\n", i);
            } else if (strcmp(role, "limp_mode") == 0) {
                OT_DEBUG_PRINTF("[DI] ch%d limp_mode deactivated\n", i);
            }
        }

    }

    // Registry digital channels (including TCA9554 inputs) use the same
    // turbine semantics as native DI channels. Safety interlocks fail closed:
    // a configured but disconnected safety input blocks START and faults an
    // operating engine instead of silently assuming the switch is clear.
    bool hasRegistryAbArm = false, registryAbArmActive = false;
    for (uint8_t i = 0; i < hw.channelRegistry.inputCount; ++i) {
        const auto& channel = hw.channelRegistry.inputs[i];
        if (!channel.installed) {
            _oilSwitchConfirmation[HardwareConfig::MAX_DI+i].reset();continue;
        }
        const char* role = strcmp(channel.purpose, "generic") ? channel.purpose : channel.role;
        const bool safetyRole = !strcmp(role, "fault") || !strcmp(role, "estop") ||
            (!strcmp(role, "low_oil_switch") && hw.safetyLowOil) ||
            (!strcmp(role, "oil_zero_switch") && hw.safetyLowOil);
        const bool healthy = ed.registryInputHealthy[i];
        const bool active = healthy && ed.registryInputValue[i] >= 0.5f;
        const bool oilRole=PressureSafety::oilSwitch(role);
        const bool monitoring = !oilRole || PressureSafety::monitors(Config::oilSafetyModes,ed.mode);
        const bool unavailableTrip = safetyRole && monitoring && !healthy;
        if (!strcmp(role, "ab_arm")) {
            hasRegistryAbArm = true;
            registryAbArmActive |= active;
        } else if (!strcmp(role, "limp_mode")) {
            hasManualLimpInput = true;
            manualLimpInputActive |= active;
            manualLimpInputUnavailable |= !healthy;
        }
        const bool oilConfirmed=_oilSwitchConfirmation[HardwareConfig::MAX_DI+i].update(
            safetyRole&&oilRole&&monitoring&&active&&(ed.mode==SysMode::STARTUP||ed.mode==SysMode::RUNNING),
            now,Config::lowOilConfirmMs);
        if (safetyRole && (unavailableTrip || (oilRole?oilConfirmed:active)) &&
            (ed.mode == SysMode::STARTUP || ed.mode == SysMode::RUNNING)) {
            const bool estop = !strcmp(role, "estop");
            if (estop && !unavailableTrip) {
                strncpy(ed.lastEvent, "Emergency stop - registry input", sizeof(ed.lastEvent) - 1);
                enterShutdown("input", channel.name[0] ? channel.name : channel.id);
            } else {
                const char* code = unavailableTrip ? "I2C_INTERLOCK_LOST" :
                    !strcmp(role, "low_oil_switch") ? "LOW_OIL" :
                    !strcmp(role, "oil_zero_switch") ? "OIL_ZERO" : "REGISTRY_FAULT";
                snprintf(ed.faultDescription, sizeof(ed.faultDescription),
                         unavailableTrip ? "INPUT_UNAVAILABLE: %s" :
                         oilRole ? "OIL_SWITCH: %s" : "INPUT_FAULT: %s",
                         channel.name[0] ? channel.name : channel.id);
                g_safety.setExternalFault(code);
                enterFaultShutdown();
            }
        }
    }

    // Physical limp inputs own the manual request as a level. The automatic
    // ECU latch is independent, so releasing a switch cannot cancel a
    // protection-triggered cap during the same run. An unavailable registry
    // switch also cannot silently clear a cap that it asserted while healthy;
    // a healthy inactive level is required to remove that manual request.
    if (hasManualLimpInput) {
        if (manualLimpInputActive) ed.manualLimpRequested = true;
        else if (!manualLimpInputUnavailable) ed.manualLimpRequested = false;
    }
    ed.limpMode = ed.manualLimpRequested || ed.automaticLimpLatched;

    // A lost TCA9554 cannot be commanded to its safe state and may physically
    // retain its last latch value. Treat loss of an engine-affecting expander
    // output as a control fault instead of pretending the command succeeded.
    if ((ed.mode == SysMode::STARTUP || ed.mode == SysMode::RUNNING) &&
        Hardware::unavailableRunningCriticalI2cOutput()) {
        const auto* channel = Hardware::unavailableRunningCriticalI2cOutput();
        snprintf(ed.faultDescription, sizeof(ed.faultDescription),
                 "I2C output %s is disconnected; its physical state cannot be guaranteed.",
                 channel->name[0] ? channel->name : channel->id);
        g_safety.setExternalFault("I2C_OUTPUT_LOST");
        enterFaultShutdown();
    }

    if (hasDiAbArm || hasRegistryAbArm) {
        bool dedicatedArmActive = false;
        if (hw.abRequiresArmSwitch && hw.abArmSwitchPin >= 0) {
            dedicatedArmActive = ed.abArmSwitchOn; // Hardware already applied 20 ms debounce.
        }
        ed.abArmSwitchOn = dedicatedArmActive || diAbArmActive || registryAbArmActive;
    }
}

// ── Afterburner state machine ─────────────────────────────────
// Separate parallel state machine running alongside main engine loop.
// AB can only run in RUNNING mode. Trigger sources: manual (web),
// throttle threshold, dedicated switch, or analog/RC input.

static bool _abInShutSeq = false;   // true while running ab shutdown sequence
static unsigned long _abArmingStartedMs = 0;
static float _abEgtBaselineSum = 0.0f;
static uint8_t _abEgtBaselineCount = 0;
static uint32_t _abEgtBaselineSeenSeq = 0;

static uint32_t primaryEgtSampleSeq(const EngineData& ed) {
    return Config::effectiveEgtSource() == 2 ? ed.titSampleSeq : ed.totSampleSeq;
}

static void setABReason(const char* reason) {
    auto& ed = EngineData::instance();
    snprintf(ed.abFaultReason, sizeof(ed.abFaultReason), "%s", reason ? reason : "");
}

static void beginABSequenceAfterArming() {
    auto& ed = EngineData::instance();
    if (!HardwareConfig::hasAfterburner) return;
    if (ed.mode != SysMode::RUNNING) return;
    if (ed.abMode != ABMode::Arming) return;

    ed.abMode = ABMode::Igniting;
    ed.abEvidenceValid = false;
    ed.abFuelStarted = false;
    ed.abFirstFuelMs = 0;
    ed.abFirstIgnitionMs = 0;
    ed.abConfirmedMs = 0;
    setABReason("");
    _abInShutSeq = false;
    FlightRecorder::logBlockEnter("AB_IGN_START");
    OT_DEBUG_PRINTLN("[AB] Entering ignition sequence");

    // Default sequence if nothing configured:
    //   ABCheckReady → ABSolOpen → ABPumpOn → ABIgnite(torch) → ABFlameConfirm → ABStabilize
    if (_abIgnCount == 0) {
        static IBlock* _defAbBlocks[] = {
            &g_blkABCheckReady, &g_blkABSolOpen, &g_blkABPumpOn,
            &g_blkABIgnite, &g_blkABFlameConfirm, &g_blkABStabilize
        };
        g_abSequencer.startSequence(_defAbBlocks, 6);
    } else {
        g_abSequencer.startSequence(_abIgnBlocks, _abIgnCount,
                                    HardwareConfig::abEnterActions,
                                    HardwareConfig::abExitActions);
    }
}

static void enterABIgniting();
static void continueABArming();

static void enterABShutdown() {
    auto& ed = EngineData::instance();
    if (ed.abMode == ABMode::Off || ed.abMode == ABMode::ShuttingDown) return;
    clearWetGlowSequenceComponents();
    ed.abMode     = ABMode::ShuttingDown;
    _abInShutSeq  = true;

    // Cut main fuel offset immediately — don't wait for the shutdown sequence
    ed.abFuelOffset = 0.0f;
    ed.abEvidenceValid = false;
    // Cut igniter immediately
    ed.igniter2On = false;
    // AB fuel is never left to configurable shutdown timing. The custom
    // sequence may still run purge/cooling actions after this hard boundary.
    ed.abSolOpen = false;
    ed.abPumpDemand = 0.0f;

    OT_DEBUG_PRINTLN("[AB] Entering shutdown sequence");
    if (_abShutCount == 0) {
        // Default: close solenoid then cut pump — AB flame dies immediately
        static IBlock* _defAbShut[] = { &g_blkABSolClose, &g_blkABPumpOff };
        g_abSequencer.startSequence(_defAbShut, 2);
    } else {
        g_abSequencer.startSequence(_abShutBlocks, _abShutCount,
                                    HardwareConfig::abShutEnterActions,
                                    HardwareConfig::abShutExitActions);
    }
}

// Called when AB ignition sequence completes (g_abSequencer done callback)
static void abSequenceDone(const char*, BlockResult) {
    auto& ed = EngineData::instance();
    clearWetGlowSequenceComponents();
    if (_abInShutSeq) {
        // Shutdown sequence done
        ed.abMode         = ABMode::Off;
        ed.abSolOpen      = false;
        ed.abPumpDemand = 0;
        ed.igniter2On     = false;
        _abInShutSeq      = false;
        OT_DEBUG_PRINTLN("[AB] Shutdown complete - AB Off");
    }
    // Promote only after every light-up block finishes and confirmation holds.
    else {
        bool explicitlyConfirmed = _abIgnCount == 0;
        for (int i = 0; i < _abIgnCount; ++i) {
            if (strcmp(_abIgnBlocks[i]->name(), "ABFlameConfirm") == 0) {
                explicitlyConfirmed = true;
                break;
            }
        }
        if (!explicitlyConfirmed || !ed.abEvidenceValid) {
            ed.abMode = ABMode::Fault;
            ed.abSolOpen = false;
            ed.abPumpDemand = 0.0f;
            ed.abFuelOffset = 0.0f;
            ed.igniter2On = false;
            setABReason(!explicitlyConfirmed
                ? "AB SEQUENCE NEEDS FLAME CONFIRMATION"
                : "AB FLAME EVIDENCE INVALID - RELEASE CONTROL TO RETRY");
            Serial.printf("[AB] Ignition sequence rejected: %s\n", ed.abFaultReason);
        } else if (ed.abMode == ABMode::Igniting) {
            ed.abMode = ABMode::Running;
            OT_DEBUG_PRINTLN("[AB] Ignition sequence complete - AB Running");
        }
    }
}

static void abSequenceAbort(const char*, BlockResult) {
    auto& ed = EngineData::instance();
    clearWetGlowSequenceComponents();
    ed.abSolOpen      = false;
    ed.abPumpDemand = 0;
    ed.abFuelOffset   = 0.0f;
    ed.igniter2On     = false;
    if (_abInShutSeq) {
        // Shutdown sequence aborted — treat as complete; AB is off
        ed.abMode    = ABMode::Off;
        _abInShutSeq = false;
        OT_DEBUG_PRINTLN("[AB] Shutdown sequence aborted - AB Off");
    } else {
        // Ignition sequence aborted (e.g. ABCheckReady conditions not met).
        // Set Fault rather than Off so checkABTrigger() doesn't immediately
        // re-enter the ignition sequence on the next tick while the trigger
        // is still asserted — which would create a rapid re-entry loop.
        // User must release and re-assert the trigger to retry.
        ed.abMode = ABMode::Fault;
        if (ed.abFaultReason[0] == '\0')
            setABReason("AB READINESS CHECK FAILED - RELEASE CONTROL TO RETRY");
        Serial.printf("[AB] Ignition sequence aborted: %s\n", ed.abFaultReason);
    }
}

static void abSequenceFault(const char* blockName, BlockResult) {
    auto& ed = EngineData::instance();
    clearWetGlowSequenceComponents();
    ed.abMode         = ABMode::Fault;
    ed.abEvidenceValid = false;
    ed.abSolOpen      = false;
    ed.abPumpDemand = 0;
    ed.abFuelOffset   = 0.0f;
    ed.igniter2On     = false;
    _abInShutSeq      = false;
    if (ed.abFaultReason[0] == '\0') {
        char reason[96];
        snprintf(reason, sizeof(reason), "AB FAILED AT %s - RELEASE CONTROL TO RETRY",
                 blockName ? blockName : "UNKNOWN STEP");
        setABReason(reason);
    }
    Serial.printf("[AB] Sequence FAULT: %s\n", ed.abFaultReason);
    // Don't fault the main engine; AB fault is non-critical
    // Leave abMode=Fault until next start attempt
}

static void faultABLightup(const char* block, const char* reason) {
    auto& ed = EngineData::instance();
    g_abSequencer.stopSequence();
    strlcpy(ed.abSeqLastResult, "fault", sizeof(ed.abSeqLastResult));
    strlcpy(ed.abSeqFaultBlock, block, sizeof(ed.abSeqFaultBlock));
    setABReason(reason);
    abSequenceFault(block, BlockResult::Fault);
    FlightRecorder::logAbort(block, reason);
}

static void checkABLightupFeedback() {
    const auto& ed = EngineData::instance();
    if (ed.mode != SysMode::RUNNING || ed.abMode != ABMode::Igniting || !ed.abEvidenceValid)
        return;
    const char* reason = nullptr;
    if ((Config::abFlameMode == 0 || Config::abFlameMode == 3) &&
        (!ed.abFlameHealthy || !ed.abFlameOn))
        reason = "AB FLAME LOST DURING LIGHT-UP - RELEASE CONTROL TO RETRY";
    else if (Config::abFlameMode == 1 && !Config::primaryEgtHealthy(ed))
        reason = "EGT INPUT LOST DURING AB LIGHT-UP - RELEASE CONTROL TO RETRY";
    if (reason)
        faultABLightup(g_abSequencer.currentBlockName(), reason);
}

// Inspect the final demand so Set Output cards, custom actions, controllers
// and local or remote AB hardware all use the same confirmation deadline.
static void checkABLightupFuel() {
    auto& ed = EngineData::instance();
    if (ed.mode != SysMode::RUNNING || ed.abMode != ABMode::Igniting ||
        ed.benchMode || ed.abEvidenceValid) return;

    const char* failure = nullptr;
    const uint32_t now = millis();
    if (ed.abFuelStarted) {
        if (now - ed.abFirstFuelMs > static_cast<uint32_t>(Config::abFlameTimeoutMs))
            failure = "AB FUEL CONFIRMATION TIMEOUT - RELEASE CONTROL TO RETRY";
    } else {
        const auto& hw = HardwareConfig::instance();
        bool hasDedicatedFuel = hw.hasAbPump || hw.hasAbSol;
        bool fuelRequested = (hw.hasAbPump && RelayDemand::requested(ed.abPumpDemand)) ||
                             (hw.hasAbSol && ed.abSolOpen);
        for (uint8_t i = 0; i < hw.channelRegistry.outputCount; ++i) {
            const auto& channel = hw.channelRegistry.outputs[i];
            if (!OutputActivity::hasPhysicalEndpoint(channel) || channel.mirrorOf[0]) continue;
            if (strcmp(channel.purpose, "ab_pump") && strcmp(channel.purpose, "ab_valve")) continue;
            hasDedicatedFuel = true;
            fuelRequested |= RelayDemand::requested(OutputActivity::logicalDemand(channel, i, ed));
        }
        // A torch-only installation has no separate AB fuel hardware. Its
        // positive main-fuel offset is the corresponding start of light-up.
        if (!hasDedicatedFuel && hw.hasThrottle && ed.abFuelOffset > 0.0f)
            fuelRequested = Config::effectiveMainFuelDemand(ed) > constrain(ed.throttleDemand, 0.0f, 1.0f);
        if (!fuelRequested) return;

        if (Config::abFlameMode == 0) {
            ed.abFlameOffObserved = ed.abFlameHealthy && ed.abFlameSampleSeq != 0 && !ed.abFlameOn;
            ed.abFlameOffSampleSeq = ed.abFlameSampleSeq;
            if (!ed.abFlameOffObserved)
                failure = "AB FLAME INPUT MUST BE HEALTHY AND OFF BEFORE FUEL - RELEASE CONTROL TO RETRY";
        } else if (Config::abFlameMode == 1) {
            if (!Config::primaryEgtHealthy(ed) || primaryEgtSampleSeq(ed) == 0) {
                failure = "PRE-FUEL EGT INPUT UNAVAILABLE - RELEASE CONTROL TO RETRY";
            } else if (primaryEgtSampleSeq(ed) != ed.abEgtBaselineSampleSeq) {
                // A custom step may keep the sequence waiting before fuel.
                // Refresh the baseline when newer pre-fuel EGT is available.
                ed.abEgtBaseline = Config::primaryEgtC(ed);
                ed.abEgtBaselineSampleSeq = primaryEgtSampleSeq(ed);
                ed.abEgtBaselineValid = true;
            }
        }
        if (!failure) {
            ed.abFirstFuelMs = now;
            ed.abFuelStarted = true;
        }
    }
    if (failure) faultABLightup("AB fuel confirmation", failure);
}

static void checkABTrigger() {
    if (!HardwareConfig::hasAfterburner) return;
    auto& ed  = EngineData::instance();
    auto& hw  = HardwareConfig::instance();
    static bool _abReleaseRequired = false;
    static bool _abConditionedTrigger = false;
    static bool _abConditioningCandidate = false;
    static unsigned long _abConditioningSinceMs = 0;
    static bool _abFlameLossArmed = false;
    static unsigned long _abFlameLossSinceMs = 0;

    if (ed.mode != SysMode::RUNNING || ed.abMode != ABMode::Running)
        _abFlameLossArmed = false;

    // ── Evaluate trigger ─────────────────────────────────────
    bool rawRequest = false;
    bool requestValid = false;
    float requestValue = 0.0f;
    float requestThreshold = 0.5f;
    float requestHysteresis = 0.0f;
    switch (hw.abTriggerSource) {
        case 0: // manual only — no automatic trigger polling
            break;

        case 1: // throttle threshold
            // Request follows the calibrated operator source, not a later
            // controller, rule, slew, or protection-owned fuel command.
            if (const int8_t idx = Hardware::registryPurposeInputIndex("throttle", "operator_throttle"); idx >= 0) {
                if (ed.registryInputHealthy[idx]) {
                    requestValid = true;
                    requestValue = constrain(ed.registryInputValue[idx], 0.0f, 1.0f);
                    const auto& c = hw.channelRegistry.inputs[idx];
                    requestHysteresis = 1.0f / fmaxf(1.0f, fabsf(c.maxValue - c.minValue));
                }
            } else if (hw.hasThrottleInput) {
                if (hw.throttleInputRcPwm && ed.rcThrottleValid) {
                    requestValid = true;
                    requestValue = constrain(ed.rcThrottleNorm, 0.0f, 1.0f);
                    requestHysteresis = 1.0f / fmaxf(1.0f,
                        fabsf((float)Config::throttleMaxRaw - Config::throttleMinRaw));
                } else if (!hw.throttleInputRcPwm && ed.throttleInputValid) {
                    const float signedSpan = (float)Config::throttleMaxRaw - Config::throttleMinRaw;
                    requestValid = fabsf(signedSpan) > 0.0f;
                    requestValue = requestValid
                        ? constrain((ed.throttleInputRaw - Config::throttleMinRaw) / signedSpan, 0.0f, 1.0f)
                        : 0.0f;
                    requestHysteresis = 1.0f / fmaxf(1.0f, fabsf(signedSpan));
                }
            } else {
                // Command-demand fallback is intentional only when no
                // physical operator-throttle source is fitted.
                requestValid = true;
                requestValue = constrain(ed.throttleDemand, 0.0f, 1.0f);
                requestHysteresis = 0.001f;
            }
            requestThreshold = Config::abThrottleThreshold;
            break;

        case 2: { // dedicated switch
            bool registryFound = false;
            bool registryHealthy = true;
            const auto& reg = hw.channelRegistry;
            for (uint8_t i = 0; i < reg.inputCount; ++i) {
                const auto& channel = reg.inputs[i];
                if (!channel.installed || strcmp(channel.purpose, "ab_fire")) continue;
                registryFound = true;
                registryHealthy &= ed.registryInputHealthy[i];
                rawRequest |= ed.registryInputHealthy[i] && ed.registryInputValue[i] >= 0.5f;
            }
            bool nativeFound = false;
            bool nativeActiveInMode = false;
            const uint8_t modeBit = (uint8_t)(1u << (int)ed.mode);
            for (int i = 0; i < HardwareConfig::MAX_DI; ++i) {
                if (hw.diCh[i].pin < 0 || strcmp(hw.diCh[i].role, "ab_fire")) continue;
                nativeFound = true;
                if (hw.diCh[i].activeModes & modeBit) {
                    nativeActiveInMode = true;
                    rawRequest |= ed.diState[i];
                }
            }
            requestValid = rawRequest || (registryHealthy && (registryFound || nativeActiveInMode));
            if (!registryFound && !nativeFound && hw.abSwitchPin >= 0) {
                static SwitchDebounce filter;static uint32_t sequence=0;
                rawRequest = filter.sample(digitalRead(hw.abSwitchPin) ==
                    (hw.abSwitchActiveH ? HIGH : LOW),++sequence,millis());
                requestValid = true;
            }
            break;
        }

        case 3: // analog / RC input
            requestValid = ed.abInputValid;
            requestValue = constrain(ed.abInputNorm, 0.0f, 1.0f);
            requestThreshold = hw.abInputThreshold / 4095.0f;
            requestHysteresis = 1.0f / 4095.0f;
            if (const int8_t inputIndex = Hardware::registryPurposeInputIndex("ab_command");
                inputIndex >= 0 && inputIndex < hw.channelRegistry.inputCount) {
                const auto& input = hw.channelRegistry.inputs[inputIndex];
                float calibratedSpan = 4095.0f;
                if (input.driver == ChannelRegistry::Analog ||
                    input.driver == ChannelRegistry::I2cAnalog ||
                    input.driver == ChannelRegistry::RcPwm)
                    calibratedSpan = fabsf(input.maxValue - input.minValue);
                // One real count/us across the selected calibrated channel,
                // bounded so a degenerate range cannot consume the trigger.
                if (calibratedSpan > 0.0f)
                    requestHysteresis = constrain(1.0f / calibratedSpan,
                                                  1.0f / 4095.0f, 0.05f);
            } else if (hw.abInputRcPwm) {
                const float pulseSpan = fabsf((float)hw.abInputMaxUs - hw.abInputMinUs);
                if (pulseSpan > 0.0f)
                    requestHysteresis = constrain(1.0f / pulseSpan,
                                                  1.0f / 4095.0f, 0.05f);
            }
            break;
    }

    const bool analogRequest = hw.abTriggerSource == 1 || hw.abTriggerSource == 3;
    if (analogRequest && requestValid) {
        const float halfBand = requestHysteresis * 0.5f;
        rawRequest = requestThreshold <= 0.0f ? requestValue > 0.0f :
            (_abConditionedTrigger
                ? requestValue > fmaxf(0.0f, requestThreshold - halfBand)
                : requestValue >= fminf(1.0f, requestThreshold + halfBand));
    }

    static OperatorAdc::RequestHold _abHold;
    // The throttle input already keeps its last good position.
    if (_abHold.update(requestValid, hw.abTriggerSource == 3 && _abConditionedTrigger, millis()))
        requestValid = rawRequest = true;

    // Analogue command thresholds retain their separate request conditioning.
    // Physical switch paths have already received the common 20 ms debounce.
    if (!analogRequest || !requestValid) {
        // Switch requests are already debounced. Inputs that stay invalid
        // clear both states and must qualify again on recovery.
        _abConditionedTrigger = rawRequest;
        _abConditioningCandidate = rawRequest;
    } else if (rawRequest != _abConditioningCandidate) {
        _abConditioningCandidate = rawRequest;
        _abConditioningSinceMs = millis();
    } else if (_abConditionedTrigger != _abConditioningCandidate &&
               millis() - _abConditioningSinceMs >= 75UL) {
        _abConditionedTrigger = _abConditioningCandidate;
    }
    const bool requestAsserted = _abConditionedTrigger;
    const bool armPermitted = !hw.abRequiresArmSwitch || ed.abArmSwitchOn;
    const bool basePermitted = ed.mode == SysMode::RUNNING && !ed.limpMode && armPermitted;
    const bool eligibleRequest = requestValid && requestAsserted && basePermitted;
    // Only a healthy release can rearm the automatic trigger. Permission
    // changes and a lost signal must never manufacture a new fire edge.
    if (!requestValid) _abReleaseRequired = true;
    else if (!rawRequest && !requestAsserted) _abReleaseRequired = false;
    const bool triggerRisingEdge = eligibleRequest && !_abReleaseRequired;
    if (requestAsserted) _abReleaseRequired = true;
    ed.abTriggerActive = requestAsserted;
    ed.abPermitted = eligibleRequest;
    snprintf(ed.abInhibitReason, sizeof(ed.abInhibitReason), "%s",
             !requestAsserted ? "" :
             ed.mode != SysMode::RUNNING ? "ENGINE NOT RUNNING" :
             ed.limpMode ? "REDUCED-POWER MODE ACTIVE" :
             !armPermitted ? "ARM SWITCH NOT ACTIVE" : "");
    ed.abExecutionActive = ed.abMode == ABMode::Igniting || ed.abMode == ABMode::Running;

    if (ed.mode != SysMode::RUNNING) {
        if (ed.abMode != ABMode::Off) {
            enterABShutdown();
        }
        return;
    }
    if (ed.limpMode) {
        if (ed.abMode != ABMode::Off && ed.abMode != ABMode::ShuttingDown)
            enterABShutdown();
        return;
    }

    // An enabled arm switch is a continuous permission, not merely a start
    // check. Apply it identically to manual and input-triggered operation.
    if (!armPermitted) {
        if (ed.abMode != ABMode::Off && ed.abMode != ABMode::ShuttingDown)
            enterABShutdown();
        return;
    }

    // ── State transitions ────────────────────────────────────
    switch (ed.abMode) {
        case ABMode::Off:
        case ABMode::Fault:
            if (triggerRisingEdge && hw.abTriggerSource != 0) {
                enterABIgniting();
            }
            break;

        case ABMode::Running:
            if ((Config::abFlameMode == 0 || Config::abFlameMode == 3) && HardwareConfig::hasAbFlame) {
                const bool flameLost = !ed.abFlameHealthy || !ed.abFlameOn;
                const unsigned long now = millis();
                if (flameLost) {
                    if (!_abFlameLossArmed) {
                        _abFlameLossArmed = true;
                        _abFlameLossSinceMs = now;
                    }
                    if (now - _abFlameLossSinceMs >=
                               (unsigned long)Config::abFlameLossDelayMs) {
                        Serial.println("[AB] Running flame lost - shutting down afterburner only");
                        _abFlameLossArmed = false;
                        enterABShutdown();
                        break;
                    }
                } else {
                    _abFlameLossArmed = false;
                }
            } else {
                _abFlameLossArmed = false;
            }
            // AB main fuel offset: stored in ed.abFuelOffset and applied at the
            // actuator write in Hardware::updateActuators().  Do NOT add it to
            // throttleDemand — that value is ThrottleSlew's input/output and
            // writing an inflated value there causes the slew to drift upward
            // (toward throttleDemand, which is already offset) every tick.
            ed.abFuelOffset = Config::abMainFuelOffsetPct / 100.0f;
            // A relay pump is simply energized while AB is running. Proportional
            // pumps may follow throttle/input or use their configured fixed demand.
            // Track the protected throttle demand when available.
            {
                float pct;
                if (hw.abPumpType == 2) {
                    pct = 100.0f;
                } else if (Config::abPumpControlMode == 1) {
                    float throttle = hw.hasThrottle ? g_ctrlThrottleSlew.currentDemand()
                                                        : ed.throttleDemand;
                    pct = Config::abPumpMinPct + (Config::abPumpMaxPct - Config::abPumpMinPct)
                          * throttle;
                } else if (Config::abPumpControlMode == 2) {
                    float command = ed.abInputValid ? ed.abInputNorm : 0.0f;
                    pct = Config::abPumpMinPct + (Config::abPumpMaxPct - Config::abPumpMinPct)
                          * command;
                } else {
                    pct = Config::abPumpMaxPct;
                }
                ed.abPumpDemand = constrain(pct / 100.0f, 0.0f, 1.0f);
            }
            // Shut down if trigger released
            if (!eligibleRequest && hw.abTriggerSource != 0) {
                enterABShutdown();
            }
            break;

        case ABMode::Arming:
            if (!eligibleRequest && hw.abTriggerSource != 0) {
                enterABShutdown();
            } else {
                continueABArming();
            }
            break;

        case ABMode::Igniting:
            // For hardware-triggered AB, releasing the trigger or losing the
            // arm gate during light-up must cut fuel promptly instead of
            // allowing the ignition sequence to finish.
            if (!eligibleRequest && hw.abTriggerSource != 0) {
                enterABShutdown();
            }
            break;

        case ABMode::ShuttingDown:
            break;  // sequencer is running — let it finish
    }

}

// START+STOP advances the active Cooldown step once per hold.
static void checkCooldownSkip() {
    static ConditionConfirmation hold;
    static bool consumed = false;
    auto& ed = EngineData::instance();
    const bool bothHeld = ed.startSwitchConfigured && ed.stopSwitchConfigured &&
        ed.startSwitchHealthy && ed.stopSwitchHealthy &&
        ed.startSwitchActive && ed.stopSwitchActive;
    if (!bothHeld) consumed = false;
    const bool cooling = ed.mode == SysMode::SHUTDOWN &&
        strcmp(g_sequencer.currentBlockName(), "CooldownSpin") == 0;
    if (hold.update(cooling && bothHeld && !consumed, millis(), Config::cooldownSkipHoldMs)) {
        consumed = true;
        g_blkCooldownSpin.requestSkip();
        strlcpy(ed.lastEvent, "Cooldown skipped by operator", sizeof(ed.lastEvent));
        OT_DEBUG_PRINTLN("[OT] Cooldown step skipped");
    }
}

// ── Mode transitions ──────────────────────────────────────────

static void enterRunning() {
    auto& ed = EngineData::instance();
    clearWetGlowSequenceComponents();
    ed.liveTuning         = false;  // each run has to be opened for tuning again
    ed.mode               = SysMode::RUNNING;
    RulesEngine::modeEntered(ed.mode);
    ed.thermallyLoaded    = true;
    ed.faultShutdownActive = false;
    // Dev mode and bench mode runs are not real engine starts — don't count toward run log
    if (!ed.benchMode && !ed.devMode) {
        ed.runCount = ed.runCount + 1;          // per-boot (kept for any internal use)
        Config::incRunCount();                  // persisted lifetime count (guarded RMW)
        Config::requestRuntimeStatsSave();
    }
    ed.relightArmed       = true;   // arm relight for this run
    ed.relightAttempts    = 0;      // reset attempt counter
    // Ensure flameout detection is armed regardless of which startup sequence was
    // used.  Spool::onEnter() normally sets this, but custom sequences that omit
    // Spool would silently leave flameMonitorActive=false and flameout would
    // never be detected in RUNNING mode.
    ed.flameMonitorActive = true;
    // Custom startup sequences may omit Spool/SafetyHold. Never enter RUNNING
    // with configured low-oil protection silently disarmed.
    if (HardwareConfig::safetyLowOil && HardwareConfig::hasOilPress)
        ed.oilMinBar = fmaxf(ed.oilMinBar, Config::oilRunningMin);
    ed.lastRunFlameAvg = 0;
    ed.lastRunFlameSamples = 0;
    ed.minOilPressure = -1.0f;
    ed.runStartMs      = millis();
    _runTimingActive   = true;
    strncpy(ed.lastEvent, "Startup sequence complete", sizeof(ed.lastEvent) - 1);
    _buzzerPattern = 2;  // startup OK beep
    Hardware::initControllers();
    FlightRecorder::logRunningEntry();
    OT_DEBUG_PRINTLN("[OT] RUNNING");
}

static void enterShutdown(const char* by, const char* name) {
    auto& ed = EngineData::instance();
    if (ed.mode == SysMode::SHUTDOWN) return;  // already shutting down
    ed.mode = SysMode::SHUTDOWN;
    RulesEngine::modeEntered(ed.mode);
    cutCombustionAndStarterNow();
    ed.faultShutdownActive = false;
    _buzzerPattern = 4; _buzzerStep = 0;  // single low beep: normal stop
    // Clear operator-hold states so igniter/flags don't persist into cooldown.
    // The manual relight target may be igniter2 or glow — cut it explicitly;
    // checkStartSwitch's cut path is skipped once the flag is cleared here.
    if (ed.manualRelightActive)
        commandConfiguredIgnitionOutput(Config::manualRelightOutputId, (uint8_t)Config::manualRelightIgnitionTarget, false);
    ed.manualRelightActive = false;
    ed.igniterOn           = false;
    if (HardwareConfig::hasAfterburner) enterABShutdown();
    strncpy(ed.lastEvent, "Normal shutdown commanded", sizeof(ed.lastEvent) - 1);
    FlightRecorder::logNormalShutdown(by, name);
    if (_shutdownCount == 0) {
        // A zero-block sequence never completes and never calls back — the
        // ECU would sit in SHUTDOWN forever with outputs untouched (fuel
        // included). Safe-stop directly instead.
        Serial.println("[OT] Empty shutdown, outputs off");
        enterStandby();  // zeroes demands + Hardware::allOff()
        return;
    }
    g_sequencer.startSequence(_shutdownBlocks, _shutdownCount,
                              HardwareConfig::shutdownEnterActions,
                              HardwareConfig::shutdownExitActions);
    OT_DEBUG_PRINTLN("[OT] SHUTDOWN");
}

static void enterFaultShutdown() {
    auto& ed = EngineData::instance();
    const char* fault = g_safety.lastFault();
    if (!fault || !fault[0]) fault = "UNKNOWN";
    ed.faultLatched = true;
    FlightRecorder::logFault(fault);
    snprintf(ed.lastEvent, sizeof(ed.lastEvent), "FAULT: %s", fault);
    if (ed.mode == SysMode::STANDBY) {
        // Cancel standby tests and priming without running the engine's
        // shutdown sequence or retaining a coastdown pump request.
        ed.dryOilStopActive = false;
        enterStandby();  // all-off, with the fault latched
        return;
    }
    if (ed.mode == SysMode::FAULT) return;
    if (ed.mode == SysMode::SHUTDOWN) {
        ed.faultShutdownActive = true;
        // Already shutting down — log the additional fault but keep the
        // running shutdown sequence. Restarting it from block 0 would
        // interrupt spindown/cooldown (and a deterministic fault would
        // restart it forever). Block faults raised BY the shutdown sequence
        // itself go through sequenceFaulted() instead.
        Serial.printf("[OT] FAULT during SHUTDOWN (sequence continues): %s\n", fault);
        return;
    }
    FlightRecorder::logFaultShutdown(fault);   // shutdown event record
    if (ed.dryOilStopActive) {
        const uint32_t pumpRunMs = ed.dryOilPumpUntilMs;
        ed.dryOilPumpUntilMs = deadlineAfter(millis(), pumpRunMs);
        if (g_sequencer.isRunning()) g_sequencer.stopSequence();
        if (g_abSequencer.isRunning()) g_abSequencer.stopSequence();
        cutCombustionAndStarterNow();
        ed.faultShutdownActive = true;
        _buzzerPattern = 1;
        enterStandby();
        Serial.printf("[OT] IMMEDIATE DRY-OIL STOP: %s; selected pump retained for %lu ms\n",
                      fault, (unsigned long)pumpRunMs);
        return;
    }
    ed.mode = SysMode::SHUTDOWN;
    RulesEngine::modeEntered(ed.mode);
    cutCombustionAndStarterNow();
    ed.faultShutdownActive = true;
    if (HardwareConfig::hasPropPitch) ed.propPitchDemand = 1.0f;
    // Synchronously stop any active AB sequence so igniter2, solenoid and
    // AB pump are cut immediately rather than waiting for the next
    // checkABTrigger() tick.
    if (HardwareConfig::hasAfterburner) enterABShutdown();
    _buzzerPattern = 1;  // rapid fault beep
    if (_shutdownCount == 0) {
        // Same rationale as enterShutdown(): a zero-block sequence would
        // leave the ECU in SHUTDOWN forever with fuel state untouched.
        Serial.printf("[OT] Fault %s: empty shutdown, outputs off\n", fault);
        enterStandby();  // zeroes demands + Hardware::allOff()
        return;
    }
    g_sequencer.startSequence(_shutdownBlocks, _shutdownCount,
                              HardwareConfig::shutdownEnterActions,
                              HardwareConfig::shutdownExitActions);
    Serial.printf("[OT] FAULT SHUTDOWN: %s\n", fault);
    if (HardwareConfig::hasMAVLink) {
        char buf[50];
        snprintf(buf, sizeof(buf), "FAULT: %s", fault ? fault : "?");
        g_mavlink.sendStatusText(buf);
    }
}

static void checkPcbPowerStageFault() {
    static FaultEpisodeLatch notification;
    auto& ed = EngineData::instance();
    const bool report = notification.shouldReport(PcbPowerStage::faulted(), ed.faultLatched);
    if (!report || ed.mode == SysMode::FAULT) return;
    g_safety.setExternalFault("PCB_OUTPUT_STAGE_FAULT");
    snprintf(ed.faultDescription, sizeof(ed.faultDescription),
             "PCB output stage: %s", PcbPowerStage::faultReason());
    enterFaultShutdown();
}

static void enterStandby() {
    auto& ed = EngineData::instance();
    const bool keepDryOilPump = ed.faultLatched && ed.dryOilStopActive &&
        (long)(ed.dryOilPumpUntilMs - millis()) > 0 &&
        ed.dryOilPumpIndex < HardwareConfig::channelRegistry.outputCount;
    const uint8_t dryPumpIndex = ed.dryOilPumpIndex;
    const float dryPumpDemand = constrain(ed.dryOilPumpDemand, 0.0f, 1.0f);
    // Stop any active block before an early transition so it cannot tick
    // again in STANDBY and
    // re-energize a side action, oil/scavenge pump, starter or cooling output.
    // sequenceComplete() reaches here with the sequencer already stopped, so
    // the normal completion path remains unchanged.
    if (g_sequencer.isRunning()) g_sequencer.stopSequence();
    SessionLogger::endSession();   // close session log for this run
    // Accumulate engine-on time (only if we actually entered RUNNING this session)
    if (_runTimingActive) {
        // Bench / dev mode runs are not real engine time — don't count toward total
        if (!ed.benchMode && !ed.devMode) {
            uint32_t elapsed = (millis() - ed.runStartMs) / 1000;
            Config::addRunSeconds(elapsed);     // guarded RMW
            // Runtime statistics are not engine configuration. Persist them
            // through NVS so stopping a run does not rewrite ecu_config.json.
            Config::requestRuntimeStatsSave();
        }
        _runTimingActive = false;
        ed.runStartMs = 0;   // stop the live hour meter; persisted total now reflects this run
    }
    _buzzerPattern = 0;  // silence any buzzer
    ed.mode               = ed.faultLatched ? SysMode::FAULT : SysMode::STANDBY;
    RulesEngine::modeEntered(ed.mode);
    ed.throttleDemand     = 0;
    ed.sequencerIdleDemand = 0;
    ed.mainFuelRequestedDemand = 0;
    ed.finalCoreFuelDemand = 0;
    ed.propPitchDemand    = Hardware::propPitchParkDemand();
    ed.abPumpDemand       = 0;
    ed.fuelPump2Demand    = 0;
    ed.oilTargetBar          = 0;
    ed.oilPumpPct       = 0;      // clear pump % — prevents stuck-at-failsafe in standby
    ed.standbyOilFeedActive = false;
    _standbyOilActuator = -1;
    _standbyOilOutputIndex = 255;
    _standbyOilLastMs = 0;
    ed.oilFailsafeActive  = false;
    ed.fuelSolOpen        = false;
    ed.igniterOn          = false;
    ed.starterDemand      = 0;
    strlcpy(ed.governorControllerState, "Off", sizeof(ed.governorControllerState));
    strlcpy(ed.idleControllerState, "Off", sizeof(ed.idleControllerState));
    ed.starterEnabled     = false;
    ed.manualRelightActive = false;
    ed.flameMonitorActive = false;
    ed.oilMinBar          = 0;
    ed.relightArmed       = false;
    ed.relightAttempts    = 0;
    ed.extraCooldownActive = false;
    ed.extraCooldownUntilMs  = 0;
    // STANDBY is the clean ownership boundary for all temporary Tools-page
    // actions.  A FAULT reset may enter here before a test timer naturally
    // expires; retaining any timer would leave outputs safely off but make
    // subsequent tests and START look busy until that hidden timer elapsed.
    _fuelPrimeUntilMs      = 0;
    _oilPrimeUntilMs       = 0;
    _oilCalibrationUntilMs = 0;
    _pressureCalibrationUntilMs = 0;
    _pressureCalibrationPump = -1;
    _ignTestUntilMs        = 0;
    _ign2TestUntilMs       = 0;
    _startTestUntilMs      = 0;
    _idleTestUntilMs       = 0;
    _fuelCalibrationUntilMs = 0;
    _oilScavTestUntilMs    = 0;
    _coolFanTestUntilMs    = 0;
    _airstarterTestUntilMs = 0;
    _bleedValveTestUntilMs = 0;
    _glowTestUntilMs       = 0;
    ed.glowTestSelection   = 0;
    _fuelPump2TestUntilMs  = 0;
    _abSolTestUntilMs      = 0;
    _abPumpTestUntilMs     = 0;
    _starterEnTestUntilMs  = 0;
    _propPitchTestUntilMs  = 0;
    _registryOutputTestUntilMs = 0;
    _registryOutputTestIndex = 255;
    ed.registryOutputTestIndex=255;
    _relightActive         = false;
    _relightBeginMs        = 0;
    _relightBeginEgt       = 0.0f;
    _manualOilPct          = 0.0f;
    ed.manualLimpRequested = false;
    ed.automaticLimpLatched = false;
    ed.limpMode           = false;
    ed.limpOverrideSensor = FeedbackRequirements::NONE;
    ed.fuelAdmitted       = false;
    ed.combustionAttempted = false;
    ed.thermallyLoaded    = false;
    ed.startupEgtBaseline = 0.0f;
    // AB cleanup
    if (g_abSequencer.isRunning()) g_abSequencer.stopSequence();
    ed.abMode          = ABMode::Off;
    ed.abSolOpen       = false;
    ed.abTriggerActive = false;
    _abInShutSeq       = false;
    if (ed.lastEvent[0] == 0) {
        strncpy(ed.lastEvent, "Ready", sizeof(ed.lastEvent) - 1);
    }
    // Keep any startup-abort or fault explanation visible after the ECU returns
    // to STANDBY. START clears it before a new attempt.
    Hardware::allOff();
    if (keepDryOilPump) {
        ed.dryOilStopActive = true;
        ed.dryOilPumpIndex = dryPumpIndex;
        ed.dryOilPumpDemand = dryPumpDemand;
        ed.registryOutputDemand[dryPumpIndex] = dryPumpDemand;
        if (HardwareConfig::channelRegistry.ownsCoreOutput(
                HardwareConfig::channelRegistry.outputs[dryPumpIndex]))
            ed.oilPumpPct = dryPumpDemand * 100.0f;
        ed.faultShutdownActive = true;
    } else {
        ed.dryOilStopActive = false;
        ed.dryOilPumpIndex = 255;
        ed.dryOilPumpDemand = 0.0f;
        ed.dryOilPumpUntilMs = 0;
        ed.faultShutdownActive = false;
    }
    OT_DEBUG_PRINTLN(ed.mode == SysMode::FAULT ? "[OT] FAULT LATCHED" : "[OT] STANDBY");
}

static void enterAbortStandby(const char* resultBlock, BlockResult result) {
    auto& ed = EngineData::instance();
    RulesEngine::cancelActivation();
    const char* blockName = resultBlock && resultBlock[0] ? resultBlock : "UNKNOWN";
    snprintf(ed.lastEvent, sizeof(ed.lastEvent), "Aborted at: %s", blockName);
    FlightRecorder::logAbort(blockName, "startup_abort");
    // Keep code/detail on the ECU; the matching web bundle adds repair guidance.
    if (result != BlockResult::WaitAbort)
        snprintf(ed.faultDescription, sizeof(ed.faultDescription), "STARTUP_ABORT: %s", blockName);
    _buzzerPattern = 1;  // rapid fault beep

    cutCombustionAndStarterNow();
    if (ed.combustionAttempted || ed.thermallyLoaded) {
        // An ignition attempt or observed heat warrants the configured shutdown sequence.
        // Run the full shutdown sequence (ImmediateCut → RPMDrop → CooldownSpin → FinalStop)
        // to keep bearings oiled through spindown and cool the turbine before standby.
        ed.mode = SysMode::SHUTDOWN;
        RulesEngine::modeEntered(ed.mode);
        cutCombustionAndStarterNow();
        ed.faultShutdownActive = true;
        RulesEngine::modeEntered(ed.mode);
        FlightRecorder::logFaultShutdown("STARTUP_ABORT");
        if (_shutdownCount == 0) {
            // Keep this recovery path identical to normal/fault shutdown. An
            // empty imported sequence cannot be allowed to strand the ECU in
            // SHUTDOWN after an ignition attempt.
            Serial.println("[OT] Startup aborted: empty shutdown, outputs off");
            enterStandby();
            return;
        }
        g_sequencer.startSequence(_shutdownBlocks, _shutdownCount,
                                  HardwareConfig::shutdownEnterActions,
                                  HardwareConfig::shutdownExitActions);
        Serial.printf("[OT] Startup abort (ignition attempt or heat recorded) -> SHUTDOWN\n");
    } else {
        // Aborted before any ignition attempt — safe to go directly to STANDBY.
        enterStandby();
    }
}

// ── Sequence complete dispatcher ──────────────────────────────
// The sequencer uses a single Complete callback for both startup and shutdown.
// We check current mode to decide which transition to make.
static void sequenceComplete(const char*, BlockResult) {
    if (EngineData::instance().mode == SysMode::STARTUP) {
        enterRunning();   // startup finished successfully → RUNNING
    } else {
        enterStandby();   // shutdown finished → STANDBY
    }
}

// ── Sequencer fault callback ──────────────────────────────────
// A block fault during startup runs the normal fault-shutdown path. A block
// fault raised BY the shutdown sequence itself must not restart the sequence
// from block 0 (a deterministic fault would loop forever, never reaching
// STANDBY and flooding the event log) — cut all outputs and land in STANDBY.
static void sequenceFaulted(const char* resultBlock, BlockResult result) {
    auto& ed = EngineData::instance();
    if (ed.mode != SysMode::SHUTDOWN) {
        const char* blockName = resultBlock && resultBlock[0] ? resultBlock : "UNKNOWN";
        if (result != BlockResult::WaitFault)
            snprintf(ed.faultDescription, sizeof(ed.faultDescription),
                 "Startup sequence fault at %s. Fuel, ignition, and starter were cut; inspect the sequence event log before retrying.",
                 blockName);
        g_safety.setExternalFault("STARTUP_SEQUENCE_FAULT");
        enterFaultShutdown();
        return;
    }
    const char* blockName = resultBlock && resultBlock[0] ? resultBlock : "UNKNOWN";
    FlightRecorder::logFault("SHUTDOWN_SEQ_FAULT");
    snprintf(ed.lastEvent, sizeof(ed.lastEvent), "Shutdown fault at: %s", blockName);
    _buzzerPattern = 1;  // rapid fault beep
    Serial.printf("[OT] Shutdown sequence FAULT at %s - fixed emergency cooling\n", blockName);
    if (g_sequencer.isRunning()) g_sequencer.stopSequence();
    cutCombustionAndStarterNow();
    ed.faultShutdownActive = true;
    _emergencyShutdownActive = true;
    _emergencyShutdownUntilMs = deadlineAfter(millis(), 10000UL);
    ResetRecovery::markActive();
}

static void enterABIgniting() {
    auto& ed = EngineData::instance();
    if (!HardwareConfig::hasAfterburner || ed.mode != SysMode::RUNNING) return;
    if (ed.abMode != ABMode::Off && ed.abMode != ABMode::Fault) return;

    ed.abMode = ABMode::Arming;
    ed.abEvidenceValid = false;
    ed.abFlameOffObserved = false;
    ed.abFlameOffSampleSeq = 0;
    ed.abEgtBaselineValid = false;
    ed.abEgtBaseline = 0.0f;
    ed.abEgtBaselineSampleSeq = 0;
    _abArmingStartedMs = millis();
    _abEgtBaselineSum = 0.0f;
    _abEgtBaselineCount = 0;
    _abEgtBaselineSeenSeq = primaryEgtSampleSeq(ed);
    setABReason("WAITING FOR PRE-IGNITION CHECK");
    OT_DEBUG_PRINTLN("[AB] Arming - collecting pre-fuel evidence");
}

static void continueABArming() {
    auto& ed = EngineData::instance();
    const unsigned long elapsed = millis() - _abArmingStartedMs;

    // Conditions before fuel or ignition are permissions, not failed light
    // attempts. Keep waiting while the request remains selected; faults after
    // the sequence starts still require release before another attempt.
    if (!ed.benchMode) {
        if ((g_blkABCheckReady.minN1 > 0.0f || g_blkABCheckReady.maxN1 > 0.0f) &&
            (!HardwareConfig::hasN1Rpm || !ed.n1Healthy)) {
            setABReason("WAITING FOR N1 FEEDBACK");
            return;
        }
        if (g_blkABCheckReady.minN1 > 0.0f && ed.n1Rpm < g_blkABCheckReady.minN1) {
            setABReason("WAITING FOR MINIMUM N1");
            return;
        }
        if (g_blkABCheckReady.maxN1 > 0.0f && ed.n1Rpm > g_blkABCheckReady.maxN1) {
            setABReason("WAITING FOR N1 TO REDUCE");
            return;
        }
        if (g_blkABCheckReady.maxTotForLight > 0.0f && !Config::primaryEgtHealthy(ed)) {
            setABReason("WAITING FOR EGT FEEDBACK");
            return;
        }
        if (g_blkABCheckReady.maxTotForLight > 0.0f &&
            Config::primaryEgtC(ed) > g_blkABCheckReady.maxTotForLight) {
            setABReason("WAITING FOR EGT TO COOL");
            return;
        }
        if (g_blkABCheckReady.throttleTooLow(ed)) {
            setABReason("WAITING FOR MINIMUM THROTTLE");
            return;
        }
    }

    const uint32_t egtSeq = primaryEgtSampleSeq(ed);
    if (Config::primaryEgtHealthy(ed) && egtSeq != 0 && egtSeq != _abEgtBaselineSeenSeq) {
        _abEgtBaselineSeenSeq = egtSeq;
        if (_abEgtBaselineCount < 20) {
            _abEgtBaselineSum += Config::primaryEgtC(ed);
            ++_abEgtBaselineCount;
        }
    }
    if (Config::abFlameMode == 0) {
        ed.abFlameOffObserved = ed.abFlameHealthy && ed.abFlameSampleSeq != 0 && !ed.abFlameOn;
        ed.abFlameOffSampleSeq = ed.abFlameSampleSeq;
    }

    const bool egtReady = Config::abFlameMode != 1 || _abEgtBaselineCount >= 2;
    const bool flameSensorMode = Config::abFlameMode == 0 || Config::abFlameMode == 3;
    const bool flameInputReady = !flameSensorMode || ed.abFlameHealthy;
    const bool flameEvidenceReady = Config::abFlameMode != 0 || ed.abFlameOffObserved;
    const bool flameReady = flameInputReady && flameEvidenceReady;
    if (elapsed >= 250UL && egtReady && flameReady) {
        if (_abEgtBaselineCount) {
            ed.abEgtBaseline = _abEgtBaselineSum / _abEgtBaselineCount;
            ed.abEgtBaselineValid = true;
            ed.abEgtBaselineSampleSeq = _abEgtBaselineSeenSeq;
        }
        beginABSequenceAfterArming();
        return;
    }
    if (!egtReady) setABReason("WAITING FOR FRESH EGT BASELINE");
    else if (!flameInputReady) setABReason("WAITING FOR FLAME FEEDBACK");
    else if (!flameEvidenceReady) setABReason("WAITING FOR FLAME INPUT OFF");
    else setABReason("PRE-IGNITION CHECK COMPLETE");
}

static void enforceEmergencyShutdownTerminal() {
    if (!_emergencyShutdownActive) return;
    auto& ed = EngineData::instance();
    // Physical outputs were cut when emergency shutdown was entered. Keep the
    // terminal demand invariant here without repeating I2C writes every tick.
    cutCombustionAndStarterNow(false);
    if ((long)(millis() - _emergencyShutdownUntilMs) < 0) {
        // Fixed, bounded bearing/cooling assistance. This path deliberately
        // does not execute editable sequence actions or indefinite waits.
        if (HardwareConfig::hasOilPump) ed.oilPumpPct = 30.0f;
        if (HardwareConfig::hasOilScavengePump) {
            ed.oilScavengeDemand = 1.0f;
        }
        if (HardwareConfig::hasCoolFan) {
            ed.coolFanDemand = 1.0f;
        }
        return;
    }
    Hardware::allOff();
    ed.mode = SysMode::FAULT;
    RulesEngine::modeEntered(ed.mode);
    ed.faultLatched = true;
    ed.recoveryLockout = true;
    ed.recoveryStopAcknowledged = false;
    ed.faultShutdownActive = false;
    _emergencyShutdownActive = false;
    strncpy(ed.lastEvent, "FAULT: shutdown sequence failed; emergency cooling complete",
            sizeof(ed.lastEvent) - 1);
}

// Immediate oil-system response: hazardous outputs stay cut while exactly the
// selected pump receives its bounded coastdown command. No sequence, rule,
// controller, STOP, or fault-safe output mapping may extend this timer.
static void enforceDryOilStop() {
    auto& ed = EngineData::instance();
    if (!ed.dryOilStopActive) return;
    cutCombustionAndStarterNow();
    ed.abPumpDemand = 0.0f;
    ed.fuelPump2Demand = 0.0f;
    ed.glowPlugDemand = 0.0f;
    ed.wetGlowFuelDemand = 0.0f;
    ed.airstarterOpen = false;
    ed.bleedValveDemand = 0.0f;
    ed.coolFanDemand = 0.0f;
    ed.oilScavengeDemand = 0.0f;
    ed.oilPumpPct = 0.0f;
    for (uint8_t i = 0; i < HardwareConfig::channelRegistry.outputCount; ++i)
        if (i != ed.dryOilPumpIndex) ed.registryOutputDemand[i] = 0.0f;
    ed.faultShutdownActive = true;
    const unsigned long now = millis();
    if (deadlineExpired(now, ed.dryOilPumpUntilMs)) {
        ed.dryOilStopActive = false;
        ed.dryOilPumpDemand = 0.0f;
        ed.dryOilPumpUntilMs = 0;
        ed.oilPumpPct = 0.0f;
        if (ed.dryOilPumpIndex < HardwareConfig::channelRegistry.outputCount)
            ed.registryOutputDemand[ed.dryOilPumpIndex] = 0.0f;
        ed.dryOilPumpIndex = 255;
        Hardware::allOff();
        ed.faultShutdownActive = false;
        strncpy(ed.lastEvent, "FAULT latched: dry-oil pump window complete",
                sizeof(ed.lastEvent) - 1);
        return;
    }
    if (ed.dryOilPumpIndex >= HardwareConfig::channelRegistry.outputCount) return;
    const auto& pump = HardwareConfig::channelRegistry.outputs[ed.dryOilPumpIndex];
    const float demand = constrain(ed.dryOilPumpDemand, 0.0f, 1.0f);
    ed.registryOutputDemand[ed.dryOilPumpIndex] = demand;
    if (HardwareConfig::channelRegistry.ownsCoreOutput(pump))
        ed.oilPumpPct = demand * 100.0f;
}

// ── Command handler (called from ECU loop on Core 1) ─────────

static void handleCommand(const OTPacket& pkt) {
    auto& ed = EngineData::instance();
    const bool startCommand = pkt.cmd == OTCommand::START || pkt.cmd == OTCommand::START_LIMITED;
    if(!CommandQueue::beginExecution(pkt,millis()))return;
    if ((startCommand||pkt.remote) && pkt.requestId)
        strncpy(ed.lastEvent, startCommand ? "START rejected at ECU core" : "Remote operation rejected at ECU core", sizeof(ed.lastEvent) - 1);
    bool remoteExecuted=false;
    struct StartResultReporter {
        const OTPacket& packet;
        EngineData& data;
        bool applies;
        const bool& remoteExecuted;
        ~StartResultReporter() {
            if (!applies || !packet.requestId) return;
            bool accepted = data.mode == SysMode::STARTUP;
            if(packet.remote) accepted=remoteExecuted;
            CommandQueue::completeResult(packet.requestId, accepted,
                accepted ? "" : (data.lastEvent[0] ? data.lastEvent : "START rejected at ECU core"));
        }
    } startResult{pkt, ed, startCommand||pkt.remote,remoteExecuted};
    // FAULT blocks START. Diagnostic tools remain available once any protected
    // dry-oil pump window has completed.
    const bool standbyLike = (ed.mode == SysMode::STANDBY || ed.mode == SysMode::FAULT);

    auto mayEnergizeOutput = [](OTCommand cmd) {
        switch (cmd) {
            case OTCommand::FUEL_PRIME:
            case OTCommand::OIL_PRIME:
            case OTCommand::IGN_TEST:
            case OTCommand::IGN2_TEST:
            case OTCommand::START_TEST:
            case OTCommand::FUEL_SOL_TEST:
            case OTCommand::IDLE_TEST:
            case OTCommand::PULSED_STARTER_ASSIST_TEST:
            case OTCommand::AB_FIRE:
            case OTCommand::OIL_SCAV_TEST:
            case OTCommand::COOL_FAN_TEST:
            case OTCommand::AIRSTARTER_TEST:
            case OTCommand::BLEED_VALVE_TEST:
            case OTCommand::GLOW_TEST:
            case OTCommand::FUEL_PUMP2_TEST:
            case OTCommand::AB_SOL_TEST:
            case OTCommand::AB_PUMP_TEST:
            case OTCommand::STARTER_EN_TEST:
            case OTCommand::PROP_PITCH_TEST:
            case OTCommand::REGISTRY_OUTPUT_TEST:
                return true;
            default:
                return false;
        }
    };
    // Turning an output off is never blocked.
    const bool energizing = pkt.cmd == OTCommand::EXTRA_COOLDOWN
        ? pkt.iParam > 0 : (pkt.cmd == OTCommand::SET_THROTTLE_PCT || pkt.cmd == OTCommand::SET_OIL_PCT)
        ? (pkt.fParam != 0.0f ? pkt.fParam : float(pkt.iParam)) > 0.0f
        : (pkt.cmd == OTCommand::SET_OIL_DEMAND || pkt.cmd == OTCommand::SET_OIL_CAL_PCT || pkt.cmd == OTCommand::PRESSURE_CAL_PUMP || pkt.cmd == OTCommand::SERVO_CAL_PULSE)
            ? pkt.fParam > 0.0f : mayEnergizeOutput(pkt.cmd);
    if (energizing &&
        (!Config::profileMatch || ed.configLocked || ed.configStorageFault)) {
        strncpy(ed.lastEvent, "Output blocked: repair configuration first", sizeof(ed.lastEvent) - 1);
        Serial.println("[OT] Output blocked: untrusted config");
        return;
    }

    if (ed.stopSwitchActive &&
        (energizing || pkt.cmd == OTCommand::START ||
         pkt.cmd == OTCommand::START_LIMITED)) {
        strncpy(ed.lastEvent, "Command blocked: STOP input is active", sizeof(ed.lastEvent) - 1);
        return;
    }
    if (ed.stopSwitchConfigured && !ed.stopSwitchHealthy &&
        (energizing || pkt.cmd == OTCommand::START ||
         pkt.cmd == OTCommand::START_LIMITED)) {
        strncpy(ed.lastEvent, "Command blocked: STOP input unavailable", sizeof(ed.lastEvent) - 1);
        return;
    }
    if (WebServer::otaInProgress() &&
        pkt.cmd != OTCommand::STOP && pkt.cmd != OTCommand::AB_STOP) {
        if (pkt.cmd == OTCommand::START || pkt.cmd == OTCommand::START_LIMITED) {
            strncpy(ed.lastEvent, "START blocked: maintenance upload in progress", sizeof(ed.lastEvent) - 1);
        }
        Serial.println("[OT] Command blocked: upload active");
        return;
    }

    // Web START is already preflight-rejected while an apply-reboot is
    // scheduled, but the physical START button and cluster serial queue
    // commands directly — without this gate they could start the engine
    // seconds before ESP.restart() fires.
    if (WebServer::rebootPending() &&
        pkt.cmd != OTCommand::STOP && pkt.cmd != OTCommand::AB_STOP) {
        if (pkt.cmd == OTCommand::START || pkt.cmd == OTCommand::START_LIMITED) {
            strncpy(ed.lastEvent, "START blocked: rebooting to apply saved configuration", sizeof(ed.lastEvent) - 1);
        }
        Serial.println("[OT] Command blocked: reboot pending");
        return;
    }

    struct StandbyOutputLease {
        bool held;
        ~StandbyOutputLease() { if (held) ConfigApplyGate::release(); }
    } outputLease{standbyLike && energizing && ConfigApplyGate::tryBeginStartTransition()};
    if (standbyLike && energizing &&
        (!outputLease.held || WebServer::otaInProgress() || WebServer::rebootPending())) {
        strncpy(ed.lastEvent, "Output blocked: ECU storage or configuration is busy", sizeof(ed.lastEvent) - 1);
        return;
    }

    if (ed.servoCalibrationOutput != 255 && energizing && pkt.cmd != OTCommand::SERVO_CAL_PULSE) return;

    switch (pkt.cmd) {
        case OTCommand::SERVO_CAL_PULSE: {
            const int index = pkt.iParam;
            if (index < 0 || index >= HardwareConfig::channelRegistry.outputCount) break;
            if (pkt.fParam == 0) {
                if (ed.servoCalibrationOutput == index) {
                    ServoCalibrationPulse::stop();
                    ed.servoCalibrationOutput = 255;
                }
                remoteExecuted = true;
                break;
            }
            const bool continuing = ed.servoCalibrationOutput == index;
            if (ed.mode != SysMode::STANDBY || !ed.hardwareReady || ed.faultLatched ||
                ed.extraCooldownActive || ed.dryOilStopActive || ed.recoveryLockout || ed.standbyOilFeedActive ||
                (!continuing && (anyToolTimerActive() || OutputActivity::anyPhysicalDemand(false))) ||
                !(pkt.fParam >= 500 && pkt.fParam <= 2500)) break;
            const auto& c = HardwareConfig::channelRegistry.outputs[index];
            if (Hardware::sendServoCalibrationPulse(c, (uint16_t)pkt.fParam)) {
                ed.servoCalibrationOutput = index;
                // Only a successfully applied calibration pulse renews the hold.
                _servoCalibrationUntilMs = deadlineAfter(millis(), 60000);
                remoteExecuted = true;
            }
            break;
        }
        case OTCommand::START:
        case OTCommand::START_LIMITED: {
            const bool limited = pkt.cmd == OTCommand::START_LIMITED;
            uint32_t overrideSensor = FeedbackRequirements::NONE;
            if (limited && ed.mode == SysMode::STANDBY) {
                overrideSensor =
                    FeedbackRequirements::eligibleStartOverride(ed, millis());
            }
            if (limited && (!overrideSensor || overrideSensor != (uint32_t)pkt.iParam)) {
                strncpy(ed.lastEvent,
                        "Feedback changed. Review START again.",
                        sizeof(ed.lastEvent) - 1);
                break;
            }
            if (ed.mode == SysMode::FAULT) {
                // faultDescription still carries the boot-time reason
                strncpy(ed.lastEvent, "START blocked: ECU is in FAULT state", sizeof(ed.lastEvent) - 1);
                Serial.println("[OT] START blocked: FAULT state - fix config/profile and reboot");
                break;
            }
            if (ed.mode == SysMode::STANDBY &&
                Config::profileMatch && !ed.configLocked) {
                if (ed.startSwitchConfigured &&
                    (!ed.startSwitchHealthy || !ed.startSwitchReady)) {
                    strncpy(ed.lastEvent,
                            !ed.startSwitchHealthy
                                ? "START blocked: START input unavailable"
                                : "START blocked: release START input",
                            sizeof(ed.lastEvent) - 1);
                    break;
                }
                if (ed.recoveryLockout && !ed.skipSafetyChecks) {
                    strncpy(ed.lastEvent, "START blocked: abnormal-reset recovery", sizeof(ed.lastEvent) - 1);
                    break;
                }
                // Expander readiness is transient and already guarded by the
                // common recheck window. A device that has recovered before a
                // new START must not require an ECU reboot; never clear any
                // unrelated local/sensor initialization fault here.
                if (!ed.hardwareReady &&
                    strstr(ed.hardwareFault, "I2C output unavailable") &&
                    Hardware::unavailableEngineI2cOutput() == nullptr) {
                    ed.hardwareReady = true;
                    ed.hardwareFault[0] = '\0';
                }
                if ((!ed.hardwareReady || !ed.watchdogReady) && !ed.skipSafetyChecks) {
                    snprintf(ed.lastEvent, sizeof(ed.lastEvent), "START blocked: hardware readiness fault");
                    snprintf(ed.faultDescription, sizeof(ed.faultDescription), "Cannot start: %s%s",
                             !ed.watchdogReady ? "control watchdog is not ready" : ed.hardwareFault,
                             ". Enable the explicit safety-check override only for controlled diagnostics.");
                    break;
                }
                if (!ed.skipSafetyChecks && !ed.benchMode) {
                    unsigned long sn = millis();
                    const uint32_t failed =
                        FeedbackRequirements::requiredStartFailureMask(ed, sn);
                    if (failed != (limited ? overrideSensor : FeedbackRequirements::NONE)) {
                        strncpy(ed.lastEvent, "START blocked: critical feedback not fresh", sizeof(ed.lastEvent) - 1);
                        strncpy(ed.faultDescription,
                                "Cannot start: feedback used by configured control, safety, or startup logic is unhealthy or stale. Check wiring and calibration.",
                                sizeof(ed.faultDescription) - 1);
                        break;
                    }
                    // This is a pre-start interlock, not a STARTUP running
                    // limit. Once fuel and ignition are active, the separate
                    // startup EGT hard limit in SafetyMonitor takes over.
                    if (HardwareConfig::safetyHotStart
                        && Config::preStartEgtLimitC > 0.0f
                        && Config::primaryEgtHealthy(ed)
                        && Config::primaryEgtC(ed) > Config::preStartEgtLimitC) {
                        snprintf(ed.lastEvent, sizeof(ed.lastEvent),
                                 "START blocked: selected EGT above pre-start limit");
                        snprintf(ed.faultDescription, sizeof(ed.faultDescription),
                                "Hot-start prevention: selected engine temperature is %.0f C, above the %.0f C pre-start limit. "
                                 "Wait for the turbine section to cool before trying again.",
                                 (double)Config::primaryEgtC(ed), (double)Config::preStartEgtLimitC);
                        Serial.println("[OT] START blocked: pre-start EGT too high");
                        break;
                    }
                }
                if (ed.stopSwitchActive) {
                    snprintf(ed.lastEvent, sizeof(ed.lastEvent), "START blocked: stop switch active");
                    snprintf(ed.faultDescription, sizeof(ed.faultDescription),
                             "Cannot start: STOP switch is active. Release STOP before pressing START.");
                    Serial.println("[OT] START blocked: stop switch active");
                    break;
                }
                // Extra cooldown owns the configured CooldownSpin actuators. Starting now
                // would race its cancel path: checkExtraCooldown() zeroes
                // actuator demands AFTER the first startup block's
                // onEnter() ran — on builds without an oil pressure sensor,
                // OilPrime's fixed pump duty is wiped and the prime runs to
                // "Complete" having delivered no oil.
                if (ed.extraCooldownActive) {
                    snprintf(ed.lastEvent, sizeof(ed.lastEvent), "START blocked: extra cooldown active");
                    snprintf(ed.faultDescription, sizeof(ed.faultDescription),
                             "Cannot start: Extra Cooldown is running. Stop it on the Tools page "
                             "or wait for it to finish before starting the engine.");
                    Serial.println("[OT] START blocked: extra cooldown active");
                    break;
                }
                if (anyToolTimerActive()) {
                    snprintf(ed.lastEvent, sizeof(ed.lastEvent), "START blocked: actuator tool active");
                    snprintf(ed.faultDescription, sizeof(ed.faultDescription),
                             "Cannot start: an actuator test or prime tool is still active. "
                             "Wait for the Tools page action to finish before starting.");
                    Serial.println("[OT] START blocked: actuator tool active");
                    break;
                }
                // Check every native safety DI that applies during STARTUP.
                // Use the physical level here rather than the debounced
                // standby snapshot: an asserted interlock must never create a
                // START acceptance window.
                {
                    auto& hwi = HardwareConfig::instance();
                    bool inhibited = false;
                    for (int _i = 0; _i < HardwareConfig::MAX_DI; _i++) {
                        const auto& channel = hwi.diCh[_i];
                        if (channel.pin < 0 ||
                            !(channel.activeModes & (1u << (int)SysMode::STARTUP))) continue;
                        const bool active = digitalRead(channel.pin) ==
                            (channel.activeH ? HIGH : LOW);
                        if (PressureSafety::blocksStart(channel.role, true, active, hwi.safetyLowOil)) {
                            const char* label = channel.label[0] ? channel.label : channel.role;
                            snprintf(ed.lastEvent, sizeof(ed.lastEvent), "START blocked: safety input active");
                            snprintf(ed.faultDescription, sizeof(ed.faultDescription),
                                     "Cannot start: safety input is active on DI channel %d (%s). "
                                     "Release that switch or fix the input wiring before pressing START.",
                                     _i + 1, label);
                            Serial.printf("[OT] START blocked by DI ch%d (%s)\n", _i, label);
                            inhibited = true;
                            break;
                        }
                    }
                    for (uint8_t _i = 0; !inhibited && _i < hwi.channelRegistry.inputCount; ++_i) {
                        const auto& channel = hwi.channelRegistry.inputs[_i];
                        if (!channel.installed) continue;
                        const char* role = strcmp(channel.purpose,"generic") ? channel.purpose : channel.role;
                        const bool unavailable = !ed.registryInputHealthy[_i];
                        const bool active = !unavailable && ed.registryInputValue[_i] >= 0.5f;
                        if (PressureSafety::blocksStart(role, !unavailable, active, hwi.safetyLowOil)) {
                            snprintf(ed.lastEvent, sizeof(ed.lastEvent),
                                     "START blocked: registry interlock");
                            snprintf(ed.faultDescription, sizeof(ed.faultDescription),
                                     unavailable ? "Cannot start: safety input %s is disconnected or stale." :
                                                   "Cannot start: safety input %s is active.",
                                     channel.name[0] ? channel.name : channel.id);
                            inhibited = true;
                        }
                    }
                if (inhibited) break;
                }
                if (PcbProfileManager::active()) {
                    const auto* catalog = PcbProfileManager::catalog();
                    const PcbProfileManager::Device* missing = nullptr;
                    if (catalog) {
                        for (uint8_t i = 0; i < catalog->deviceCount; ++i) {
                            const auto& device = catalog->devices[i];
                            if (!device.expected) continue;
                            uint8_t driver = 255;
                            if (!strcmp(device.driver, "tca9554") || !strcmp(device.driver,"tca9534")) driver = ChannelRegistry::I2cDigital;
                            else if (!strcmp(device.driver, "tla2528")) driver = ChannelRegistry::I2cAnalog;
                            else if (!strcmp(device.driver, "nau7802")) driver = ChannelRegistry::I2cLoadCell;
                            else continue;
                            if (!I2CDeviceManager::assignmentAvailable(driver, device.address)) {
                                missing = &device;
                                break;
                            }
                        }
                    }
                    if (missing) {
                        strncpy(ed.lastEvent, "START blocked: fitted PCB device missing",
                                sizeof(ed.lastEvent) - 1);
                        snprintf(ed.faultDescription, sizeof(ed.faultDescription),
                                 "Cannot start: fitted PCB device %s (%s at I2C 0x%02X) is not responding. Check PCB power, wiring, and the shared bus.",
                                 missing->id, missing->driver, missing->address);
                        break;
                    }
                }
                if (const auto* channel = Hardware::unavailableEngineI2cOutput()) {
                    strncpy(ed.lastEvent, "START blocked: I2C output unavailable",
                            sizeof(ed.lastEvent) - 1);
                    snprintf(ed.faultDescription, sizeof(ed.faultDescription),
                             "Cannot start: I2C output %s is disconnected. Its physical state cannot be guaranteed.",
                             channel->name[0] ? channel->name : channel->id);
                    break;
                }
                // Never allow a START to proceed with an invalid imported
                // registry. POST validation rejects this too, but this guard
                // protects restored/corrupt files and stale in-memory state.
                if (!HardwareConfig::channelRegistry.validate()) {
                    strncpy(ed.lastEvent, "START blocked: invalid channel registry", sizeof(ed.lastEvent) - 1);
                    snprintf(ed.faultDescription, sizeof(ed.faultDescription),
                             "Cannot start: %s",
                             ChannelRegistry::validationError()[0]
                                ? ChannelRegistry::validationError()
                                : "hardware channel inventory has invalid IDs, pins, bindings, or safe demands. Fix it on the Hardware page.");
                    ed.lastEvent[sizeof(ed.lastEvent) - 1] = '\0';
                    ed.faultDescription[sizeof(ed.faultDescription) - 1] = '\0';
                    Serial.println("[OT] START blocked: invalid channel registry");
                    break;
                }
                if (const char* featureReject = HardwareCapabilities::enabledFeatureRejectReason()) {
                    strncpy(ed.lastEvent, "START blocked: missing hardware dependency", sizeof(ed.lastEvent) - 1);
                    snprintf(ed.faultDescription, sizeof(ed.faultDescription),
                             "Cannot start: %s. Fix the Hardware page inventory or disable that feature.",
                             featureReject);
                    ed.lastEvent[sizeof(ed.lastEvent) - 1] = '\0';
                    ed.faultDescription[sizeof(ed.faultDescription) - 1] = '\0';
                    Serial.printf("[OT] START blocked: %s\n", featureReject);
                    break;
                }
                // Block structural sequence errors in every mode. Bench mode can
                // bypass missing hardware for dry testing, but it must not hide
                // imported/unknown block names that buildSequences() skipped.
                if (ed.seqHasStructuralErrors || (ed.seqHasErrors && !ed.benchMode)) {
                    if (ed.seqHasStructuralErrors) {
                        Serial.println("[OT] START blocked: sequence contains unknown blocks");
                        strncpy(ed.faultDescription,
                                "Cannot start: sequence setup needs repair. Open Sequence and resolve its errors.",
                                sizeof(ed.faultDescription) - 1);
                    } else {
                        Serial.println("[OT] START blocked: sequence has hardware errors - enable bench mode to override");
                        strncpy(ed.faultDescription,
                                "Cannot start: sequence requires hardware that is not configured. "
                                "Check Sequence page for details, or enable Bench Mode to override.",
                                sizeof(ed.faultDescription) - 1);
                    }
                    ed.faultDescription[sizeof(ed.faultDescription) - 1] = '\0';
                    break;
                }
                // This is the final transition point. Claim it atomically
                // against Core 0 configuration replacement, then publish the
                // non-STANDBY mode before releasing the gate.
                if (!ConfigApplyGate::tryBeginStartTransition()) {
                    strncpy(ed.lastEvent, ConfigApplyGate::state() == ConfigApplyGate::BackgroundStorage
                        ? "START blocked: ECU is saving to flash"
                        : "START blocked: configuration update in progress", sizeof(ed.lastEvent) - 1);
                    break;
                }
                if (ed.mode != SysMode::STANDBY || WebServer::otaInProgress() || WebServer::rebootPending()) {
                    strncpy(ed.lastEvent, "START blocked: ECU state changed", sizeof(ed.lastEvent) - 1);
                    ConfigApplyGate::release();
                    break;
                }
                RulesEngine::prepareStart();
                ed.mode = SysMode::STARTUP;
                RulesEngine::modeEntered(ed.mode);
                if (ed.mode != SysMode::STARTUP) { ConfigApplyGate::release(); break; }
                ed.sequencerIdleDemand = 0.0f;
                ed.fuelAdmitted = false;
                ed.combustionAttempted = false;
                ed.thermallyLoaded = false;
                ed.startupEgtBaseline = Config::primaryEgtHealthy(ed)
                    ? Config::primaryEgtC(ed) : 0.0f;
                ed.limpOverrideSensor = limited ? overrideSensor : FeedbackRequirements::NONE;
                ed.automaticLimpLatched = limited;
                ed.limpMode = ed.manualLimpRequested || ed.automaticLimpLatched;
                ConfigApplyGate::release();
                ResetRecovery::markActive();
                ed.faultShutdownActive = false;
                _buzzerPattern = 3; _buzzerStep = 0;  // double chirp: sequence starting
                ed.faultDescription[0] = '\0';  // clear previous fault/abort description
                strncpy(ed.lastEvent,
                        limited ? "Reduced-power restart"
                                : "Start sequence initiated",
                        sizeof(ed.lastEvent) - 1);
                Hardware::applyConfig();  // re-apply config before each start
                // A new run must not inherit integrators, slew targets, pitch
                // state, oil fallback timers, or learned idle state from the
                // previous run. begin() seeds bumplessly from the cleared
                // standby demands and the freshly configured oil prime.
                Hardware::initControllers();
                if (!ed.benchMode && !ed.devMode) {
                    Config::incStartAttemptCount(); // guarded RMW
                    Config::requestRuntimeStatsSave();
                }
                FlightRecorder::logStartAttempt(commandSource(pkt));
                SessionLogger::startSession();  // request a new session CSV on the web task
                g_sequencer.startSequence(_startupBlocks, _startupCount,
                                          HardwareConfig::startupEnterActions,
                                          HardwareConfig::startupExitActions);
                remoteExecuted=ed.mode==SysMode::STARTUP;
                if (limited) {
                    Serial.printf("[OT] REDUCED-POWER START: %s overridden, fuel cap %.0f%%\n",
                                  FeedbackRequirements::sensorName(overrideSensor),
                                  (double)Config::limpMaxThrottlePct);
                } else {
                    OT_DEBUG_PRINTLN("[OT] START commanded");
                }
            }
            break;
        }

        case OTCommand::STOP:
            remoteExecuted=true;
            if (ed.mode == SysMode::RUNNING || ed.mode == SysMode::STARTUP) {
                enterShutdown(commandSource(pkt));
            } else if (ed.mode == SysMode::SHUTDOWN) {
                // An automatic repeat must not end starter cooling.
                if (pkt.iParam) break;
                cutCombustionAndStarterNow();
                if (HardwareConfig::hasAfterburner) enterABShutdown();
            } else if (standbyLike) {
                // STOP is also the immediate escape from any timed/manual
                // maintenance output. This includes FAULT, where tools remain
                // available so the operator can diagnose and repair the ECU.
                cancelTemporaryOutputOwners();
                strncpy(ed.lastEvent, "STOP: temporary outputs cancelled",
                        sizeof(ed.lastEvent) - 1);
            }
            break;

        case OTCommand::TOGGLE_DYNAMIC_IDLE:
            if (!HardwareConfig::hasDynamicIdle)
                ed.dynamicIdleEnabled = false;   // feature absent — force off
            else if (standbyLike || ed.mode == SysMode::RUNNING)
                ed.dynamicIdleEnabled = !ed.dynamicIdleEnabled;
            // STARTUP/SHUTDOWN: ignore mid-transition (don't disturb the
            // current setting), matching the other toggle commands.
            break;

        case OTCommand::TOGGLE_LIMP_MODE:
            if (HardwareConfig::hasThrottle &&
                (standbyLike || ed.mode == SysMode::RUNNING)) {
                ed.manualLimpRequested = !ed.manualLimpRequested;
                ed.limpMode = ed.manualLimpRequested || ed.automaticLimpLatched;
            }
            break;

        case OTCommand::TOGGLE_SAFETY_CHECKS:
            if (ed.devMode && ed.benchMode && standbyLike)
                ed.skipSafetyChecks = !ed.skipSafetyChecks;
            break;

        case OTCommand::TOGGLE_DEV_MODE:
            // Intentional: beta builds keep a standby-only operator-gated dev path
            // for bench validation without reflashing. Bench/safety bypass controls
            // remain unavailable until this is explicitly enabled in STANDBY.
            if (standbyLike) {
                ed.devMode = !ed.devMode;
                if (!ed.devMode) {
                    ed.skipSafetyChecks = false;
                    ed.benchMode        = false;
                }
                OT_DEBUG_PRINTF("[OT] Dev mode %s\n", ed.devMode ? "ENABLED" : "disabled");
            }
            break;

        case OTCommand::SET_LIVE_TUNING:
            ed.liveTuning = ed.mode == SysMode::RUNNING && pkt.iParam != 0;
            break;

        case OTCommand::TOGGLE_BENCH_MODE:
            // Bench mode only active in dev mode and only changeable in STANDBY
            if (ed.devMode && standbyLike) {
                ed.benchMode = !ed.benchMode;
                if (!ed.benchMode) ed.skipSafetyChecks = false;
                OT_DEBUG_PRINTF("[OT] Bench mode %s\n", ed.benchMode ? "ENABLED - safety/sensor waits bypassed" : "disabled");
            }
            break;

        case OTCommand::SET_OIL_DEMAND:
            if (standbyLike) {
                ed.oilTargetBar = constrain(pkt.fParam, 0.0f, 20.0f);  // bar; 20 is well above any real turbine oil pressure
            }
            break;

        case OTCommand::SET_OIL_PCT:
            // Manual oil override is allowed only in STANDBY.
            if (standbyLike && !anyToolTimerActive()) {
                // fParam gives calibration tools fractional-percent control;
                // iParam remains as a fallback for older clients.
                ed.oilPumpPct = constrain((pkt.fParam != 0.0f) ? pkt.fParam : (float)pkt.iParam,
                                          0.0f, 100.0f);
                _manualOilPct = ed.oilPumpPct;  // restored when standby oil feed disengages
            }
            break;

        case OTCommand::PRESSURE_CAL_PUMP: {
            if (!energizing) {
                if (standbyLike && _pressureCalibrationPump == pkt.iParam) releasePressureCalibration();
                break;
            }
            const auto& registry = HardwareConfig::channelRegistry;
            if (ed.mode != SysMode::STANDBY || pkt.iParam < 0 || pkt.iParam >= registry.outputCount ||
                ed.standbyOilFeedActive || ed.dryOilStopActive || ed.recoveryLockout ||
                ed.faultShutdownActive) break;
            if (_pressureCalibrationPump != pkt.iParam &&
                (anyToolTimerActive() || OutputActivity::anyPhysicalDemand(false))) break;
            const auto& pump = registry.outputs[pkt.iParam];
            if (!ChannelRegistry::isPressureCalibrationPump(pump) ||
                (pump.driver == ChannelRegistry::I2cRelay && !I2CDeviceManager::channelAvailable(pump))) break;
            const int8_t actuator = registry.ownsCoreOutput(pump) || registry.boundToCoreOutput(pump)
                ? HardwareConfig::outputActuatorForId(pump.id)
                : int8_t(ChannelRegistry::OUTPUT_ACTUATOR_BASE + pkt.iParam);
            if (actuator < 0 || !RulesEngine::actuatorUsable(uint8_t(actuator))) break;
            _pressureCalibrationPump = pkt.iParam;
            _pressureCalibrationActuator = uint8_t(actuator);
            _pressureCalibrationDemand = ChannelRegistry::driverIsOnOffOutput(pump.driver)
                ? 1.0f : constrain(pkt.fParam, 0.0f, 1.0f);
            _pressureCalibrationUntilMs = deadlineAfter(millis(), 3000UL);
            break;
        }

        case OTCommand::SET_OIL_CAL_PCT: {
            // Refresh only this calibration's timer. The other temporary
            // output owners and the normal standby oil feed keep their rules.
            const unsigned long previousDeadline = _oilCalibrationUntilMs;
            _oilCalibrationUntilMs = 0;
            if (HardwareConfig::hasOilPump && standbyLike && !anyToolTimerActive()) {
                _manualOilPct = constrain(pkt.fParam, 0.0f, 100.0f);
                if (!ed.standbyOilFeedActive || _standbyOilActuator != RulesEngine::OIL_PUMP)
                    ed.oilPumpPct = _manualOilPct;
                _oilCalibrationUntilMs = _manualOilPct > 0.0f
                    ? deadlineAfter(millis(), 6000UL) : 0;
            } else {
                _oilCalibrationUntilMs = previousDeadline;
            }
            break;
        }

        case OTCommand::SET_THROTTLE_PCT: {
            // Calibration refreshes every two seconds. Give it its own three-second
            // timeout so the duration of the separate Tools test remains independent.
            const float demand = constrain(
                pkt.fParam != 0.0f ? pkt.fParam : (float)pkt.iParam, 0.0f, 100.0f) / 100.0f;
            if (!HardwareConfig::hasThrottle || !standbyLike) break;
            if (demand <= 0.0f) {
                if (_fuelCalibrationUntilMs) {
                    ed.throttleDemand = 0.0f;
                    _fuelCalibrationUntilMs = 0;
                }
                break;
            }
            const unsigned long previousDeadline = _fuelCalibrationUntilMs;
            _fuelCalibrationUntilMs = 0;
            if (anyToolTimerActive()) {
                _fuelCalibrationUntilMs = previousDeadline;
                break;
            }
            ed.throttleDemand = demand;
            _fuelCalibrationUntilMs = deadlineAfter(millis(), 3000UL);
            break;
        }

        case OTCommand::FUEL_PRIME:
            if (HardwareConfig::hasFuelSol && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.fuelSolOpen    = true;
                _fuelPrimeUntilMs = deadlineAfter(millis(), Config::toolFuelPrimeMs);
            }
            break;

        case OTCommand::OIL_PRIME:
            if (HardwareConfig::hasOilPump && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.oilPumpPct = HardwareConfig::oilPumpType == 2 ? 100.0f : Config::toolOilPrimePct;
                _oilPrimeUntilMs = deadlineAfter(millis(), Config::toolOilPrimeMs);
            }
            break;

        case OTCommand::IGN_TEST:
            if (HardwareConfig::hasIgniter && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.igniterOn     = true;
                _ignTestUntilMs  = deadlineAfter(millis(), Config::toolIgnTestMs);
            }
            break;

        case OTCommand::IGN2_TEST:
            if (HardwareConfig::hasIgniter2 && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.igniter2On    = true;
                _ign2TestUntilMs = deadlineAfter(millis(), Config::toolIgn2TestMs);
            }
            break;

        case OTCommand::START_TEST:
            if (HardwareConfig::hasStarter && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.starterEnabled  = true;
                ed.starterDemand   = HardwareConfig::starterType == 2 ? 1.0f
                    : constrain(Config::toolStartTestPct / 100.0f, 0.0f, 1.0f);
                // If a starter-enable output is configured, the starter motor
                // is intentionally gated until starterEnDelayMs has elapsed.
                // Keep the test active long enough that "starter test" always
                // produces a visible starter output after that hardware delay.
                _startTestUntilMs = deadlineAfter(
                    millis(), Config::toolStartTestMs +
                    (HardwareConfig::hasStarterEn
                         ? (unsigned long)HardwareConfig::starterEnDelayMs : 0UL));
            }
            break;

        case OTCommand::FUEL_SOL_TEST:
            // Brief solenoid pulse — audible click only, reuses fuel prime timer
            if (HardwareConfig::hasFuelSol && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.fuelSolOpen    = true;
                _fuelPrimeUntilMs = deadlineAfter(millis(), Config::toolFuelSolTestMs);
            }
            break;

        case OTCommand::IDLE_TEST:
            if (HardwareConfig::hasThrottle && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.throttleDemand = HardwareConfig::throttleType == 2 ? 1.0f : Config::toolMainFuelPct / 100.0f;
                _idleTestUntilMs  = deadlineAfter(millis(), Config::toolIdleTestMs);
            }
            break;

        case OTCommand::EXTRA_COOLDOWN:
            {
            const bool ecUseStarter = HardwareConfig::hasStarter && Config::extraStarterPct > 0;
            const bool ecUseOil = HardwareConfig::hasOilPump && Config::extraOilPct > 0;
            const bool ecUseScavenge = HardwareConfig::hasOilScavengePump && Config::extraScavengePct > 0;
            const bool ecUseFan = HardwareConfig::hasCoolFan && Config::extraFanPct > 0;
            if ((ecUseStarter || ecUseOil || ecUseScavenge || ecUseFan || ed.extraCooldownActive) && standbyLike) {
                if (pkt.iParam > 0 && !ed.extraCooldownActive) {
                    if (anyToolTimerActive()) break;
                    // iParam = duration in seconds from UI slider (60–300 s)
                    int seconds = constrain(pkt.iParam, 60, 300);
                    unsigned long durationMs  = (unsigned long)seconds * 1000UL;
                    ed.extraCooldownActive    = true;
                    ed.oilFailsafeActive      = false;  // take manual control
                    ed.starterEnabled         = ecUseStarter;
                    ed.starterDemand          = ecUseStarter
                        ? (HardwareConfig::starterType == 2 ? 1.0f : Config::extraStarterPct / 100.0f)
                        : 0.0f;
                    ed.oilPumpPct             = ecUseOil
                        ? (HardwareConfig::oilPumpType == 2 ? 100.0f : Config::extraOilPct)
                        : 0.0f;
                    ed.oilScavengeDemand      = ecUseScavenge
                        ? (HardwareConfig::oilScavPumpType == 2 ? 1.0f : Config::extraScavengePct / 100.0f) : 0.0f;
                    ed.coolFanDemand = ecUseFan
                        ? (HardwareConfig::coolFanType == 2 ? 1.0f : Config::extraFanPct / 100.0f) : 0.0f;
                    ed.extraCooldownUntilMs = deadlineAfter(millis(), durationMs);
                    OT_DEBUG_PRINTF("[OT] Extra cooldown started (%lu s)\n",
                        (unsigned long)seconds);
                } else if (pkt.iParam <= 0) {
                    // Only an explicit zero/negative command cancels. A
                    // repeated positive start is idempotent and must not turn
                    // an already-running cooldown off.
                    ed.extraCooldownActive = false;
                    ed.oilFailsafeActive   = false;
                    ed.starterDemand       = 0;
                    ed.starterEnabled      = false;
                    ed.oilPumpPct          = 0;
                    ed.oilScavengeDemand   = 0.0f;
                    ed.coolFanDemand       = 0.0f;
                    ed.extraCooldownUntilMs  = 0;
                    OT_DEBUG_PRINTLN("[OT] Extra cooldown cancelled");
                }
            }
            }
            break;

        case OTCommand::PULSED_STARTER_ASSIST_TEST:
            if (standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                // Exactly one bounded temporary output owner is allowed at a
                // time. STOP uses the common cancellation path.
                if (Config::starterAssistEnabled && HardwareConfig::hasStarter &&
                    HardwareConfig::starterType != 2 && HardwareConfig::hasN1Rpm) {
                    ed.starterEnabled = true;
                    ed.starterDemand = constrain(Config::starterAssistPwmPct / 100.0f, 0.0f, 1.0f);
                    _startTestUntilMs = deadlineAfter(
                        millis(), Config::starterAssistOnMs +
                        (HardwareConfig::hasStarterEn
                             ? (unsigned long)HardwareConfig::starterEnDelayMs : 0UL));
                }
            }
            break;

        case OTCommand::CLEAR_LOG:
            if (standbyLike) {
                FlightRecorder::requestClear();
            } else {
                Serial.println("[OT] CLEAR_LOG ignored: engine not in STANDBY");
            }
            break;

        case OTCommand::CLEAR_FAULT:
            if (ed.mode != SysMode::FAULT || !ed.faultLatched) {
                strncpy(ed.lastEvent, "No latched run fault to clear", sizeof(ed.lastEvent) - 1);
            } else if (ed.dryOilStopActive) {
                strncpy(ed.lastEvent, "Fault clear blocked: oil-pump coast window active", sizeof(ed.lastEvent) - 1);
            } else if (!ed.hardwareReady || !ed.watchdogReady || !Config::profileMatch || ed.configLocked) {
                strncpy(ed.lastEvent, "Fault clear blocked: ECU readiness fault remains", sizeof(ed.lastEvent) - 1);
            } else if (OutputActivity::anyPhysicalDemand(false)) {
                strncpy(ed.lastEvent, "Fault clear blocked: an output is still active", sizeof(ed.lastEvent) - 1);
            } else if (!PcbPowerStage::acknowledgeFault()) {
                strncpy(ed.lastEvent,"Fault clear blocked: PCB driver fault remains; inspect Hardware details",sizeof(ed.lastEvent)-1);
            } else {
                ed.faultLatched = false;
                ed.faultShutdownActive = false;
                ed.mode = SysMode::STANDBY;
                RulesEngine::modeEntered(ed.mode);
                ed.faultDescription[0] = '\0';
                strncpy(ed.lastEvent, "Fault acknowledged and cleared", sizeof(ed.lastEvent) - 1);
                g_safety.clearFault();
                remoteExecuted=true;
                _buzzerPattern = 0;
                OT_DEBUG_PRINTLN("[OT] Fault latch explicitly cleared");
            }
            break;

        case OTCommand::AB_FIRE:
            // Manual AB ignition — only allowed in RUNNING and if AB is off/fault
            if (HardwareConfig::hasAfterburner
                && HardwareConfig::abTriggerSource == 0
                && (HardwareConfig::hasAbSol || HardwareConfig::hasAbPump)
                && ed.mode == SysMode::RUNNING
                && !ed.limpMode
                && (!HardwareConfig::abRequiresArmSwitch || ed.abArmSwitchOn)
                && (ed.abMode == ABMode::Off || ed.abMode == ABMode::Fault))
            {
                OT_DEBUG_PRINTLN("[AB] Manual fire command received");
                enterABIgniting();
                remoteExecuted=ed.abMode==ABMode::Arming||ed.abMode==ABMode::Igniting||ed.abMode==ABMode::Running;
            }
            break;

        case OTCommand::AB_STOP:
            remoteExecuted=HardwareConfig::hasAfterburner&&(ed.abMode==ABMode::Off||ed.abMode==ABMode::ShuttingDown);
            // Manual AB shutdown
            if (HardwareConfig::hasAfterburner
                && ed.abMode != ABMode::Off
                && ed.abMode != ABMode::ShuttingDown)
            {
                OT_DEBUG_PRINTLN("[AB] Manual stop command received");
                enterABShutdown();
                remoteExecuted=true;
            }
            break;

        // ── Actuator tests (STANDBY only, auto-expire via checkToolTimers) ────
        case OTCommand::OIL_SCAV_TEST:
            if (HardwareConfig::hasOilScavengePump && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.oilScavengeDemand = HardwareConfig::oilScavPumpType == 2 ? 1.0f : Config::toolScavPct / 100.0f;
                _oilScavTestUntilMs = deadlineAfter(millis(), Config::toolOilScavTestMs);
            }
            break;

        case OTCommand::COOL_FAN_TEST:
            if (HardwareConfig::hasCoolFan && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.coolFanDemand = HardwareConfig::coolFanType == 2 ? 1.0f : Config::toolFanPct / 100.0f;
                _coolFanTestUntilMs = deadlineAfter(millis(), Config::toolCoolFanTestMs);
            }
            break;

        case OTCommand::AIRSTARTER_TEST:
            if (HardwareConfig::hasAirstarterSol && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.airstarterOpen       = true;
                _airstarterTestUntilMs = deadlineAfter(millis(), Config::toolAirstarterTestMs);
            }
            break;

        case OTCommand::BLEED_VALVE_TEST:
            if (HardwareConfig::hasBleedValve && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.bleedValveDemand = HardwareConfig::bleedValveType == 2 ? 1.0f : Config::toolBleedPct / 100.0f;
                _bleedValveTestUntilMs = deadlineAfter(millis(), Config::toolBleedValveTestMs);
            }
            break;

        case OTCommand::GLOW_TEST:
            if (HardwareConfig::hasGlowPlug && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive &&
                pkt.iParam >= 0 && pkt.iParam <= 2 &&
                (pkt.iParam != 2 || (HardwareConfig::glowPlugType == 2 && HardwareConfig::wetGlowFuelPin >= 0))) {
                ed.glowTestSelection = uint8_t(pkt.iParam);
                ed.glowPlugDemand = pkt.iParam == 2 ? 0.0f : 1.0f;
                Hardware::g_wetGlowActive = false;
                Hardware::g_wetGlowOnMs = 0;
                _glowTestUntilMs = deadlineAfter(millis(), Config::toolGlowTestMs);
            }
            break;

        case OTCommand::FUEL_PUMP2_TEST:
            if (HardwareConfig::hasFuelPump2 && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.fuelPump2Demand     = HardwareConfig::fuelPump2Type == 2 ? 1.0f
                    : constrain(Config::toolFuelPump2TestPct / 100.0f, 0.0f, 1.0f);
                _fuelPump2TestUntilMs = deadlineAfter(millis(), Config::toolFuelPump2TestMs);
            }
            break;

        case OTCommand::AB_SOL_TEST:
            if (HardwareConfig::hasAfterburner && HardwareConfig::hasAbSol &&
                standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.abSolOpen      = true;
                _abSolTestUntilMs = deadlineAfter(millis(), Config::toolAbSolTestMs);
            }
            break;

        case OTCommand::AB_PUMP_TEST:
            if (HardwareConfig::hasAfterburner && HardwareConfig::hasAbPump &&
                standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.abPumpDemand   = HardwareConfig::abPumpType == 2 ? 1.0f
                    : constrain(Config::toolAbPumpTestPct / 100.0f, 0.0f, 1.0f);
                _abPumpTestUntilMs = deadlineAfter(millis(), Config::toolAbPumpTestMs);
            }
            break;

        case OTCommand::STARTER_EN_TEST:
            if (HardwareConfig::hasStarterEn && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.starterEnabled      = true;
                _starterEnTestUntilMs = deadlineAfter(millis(), Config::toolStarterEnTestMs);
            }
            break;

        case OTCommand::PROP_PITCH_TEST:
            // Move prop pitch to mid-travel (0.5) for 3 s — verify servo range
            if (HardwareConfig::hasPropPitch && standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                ed.propPitchDemand = HardwareConfig::propPitchType == 2 ? 1.0f : Config::toolPropPitchTestPct / 100.0f;
                _propPitchTestUntilMs = deadlineAfter(millis(), Config::toolPropPitchTestMs);
            }
            break;

        case OTCommand::REGISTRY_OUTPUT_TEST:
            if (standbyLike && !anyToolTimerActive() && !ed.extraCooldownActive) {
                uint8_t idx = (uint8_t)constrain(pkt.iParam, 0, (int)ChannelRegistry::MAX_OUTPUT_CHANNELS - 1);
                if (idx < HardwareConfig::channelRegistry.outputCount &&
                    !HardwareConfig::channelRegistry.ownsCoreOutput(HardwareConfig::channelRegistry.outputs[idx]) &&
                    !HardwareConfig::channelRegistry.boundToCoreOutput(HardwareConfig::channelRegistry.outputs[idx])) {
                    ed.registryOutputDemand[idx] = constrain(pkt.fParam, 0.0f, 1.0f);
                    _registryOutputTestIndex = idx;ed.registryOutputTestIndex=idx;
                    const auto& output=HardwareConfig::channelRegistry.outputs[idx];
                    const bool status=!strcmp(output.purpose,"status_led"),fault=!strcmp(output.purpose,"fault_led");
                    const uint32_t duration=status?Config::toolStatusLedTestMs:fault?Config::toolFaultLedTestMs:Config::toolRegistryOutputTestMs;
                    _registryOutputTestUntilMs = deadlineAfter(millis(),duration);
                    if(status||fault)StatusLED::_writeRegistryIndicator(fault,pkt.fParam>0.5f);
                }
            }
            break;

        case OTCommand::RESET_PEAKS:
            ed.maxN1           = 0;
            ed.maxN2           = 0;
            ed.maxTot          = 0;
            ed.maxTit          = 0;
            ed.maxP1           = 0;
            ed.maxP2           = 0;
            ed.maxOilTemp      = 0;
            ed.maxBattVoltage  = 0;
            ed.maxFuelPressure = 0;
            ed.minOilPressure  = -1.0f;
            break;

        default:
            break;
    }
}

// ── Stop / Start switch polling ───────────────────────────────

// Registry Start/Stop states already have the same built-in debounce.
static constexpr unsigned long SWITCH_DEBOUNCE_MS = SwitchDebounce::DelayMs;

static bool registryControlInput(const char* purpose, bool& configured,
                                 bool& healthy, bool& activeHigh) {
    auto& hw = HardwareConfig::instance();
    auto& ed = EngineData::instance();
    configured = false;
    healthy = true;
    activeHigh = false;
    bool active = false;
    bool first = true;
    for (uint8_t i = 0; i < hw.channelRegistry.inputCount; ++i) {
        const auto& channel = hw.channelRegistry.inputs[i];
        if (!channel.installed || strcmp(channel.purpose, purpose)) continue;
        configured = true;
        if (first) { activeHigh = channel.activeHigh; first = false; }
        const bool channelHealthy = ed.registryInputHealthy[i];
        healthy = healthy && channelHealthy;
        active = active || (channelHealthy && ed.registryInputValue[i] >= 0.5f);
    }
    if (!configured) healthy = false;
    return configured && healthy && active;
}

static void checkStopSwitch() {
    auto& ed = EngineData::instance();
    auto& hc  = HardwareConfig::instance();
    bool registryConfigured = false, registryHealthy = false, registryActiveHigh = false;
    const bool registryRaw = registryControlInput("stop_switch",
                                                   registryConfigured,
                                                   registryHealthy,
                                                   registryActiveHigh);
    ed.stopSwitchConfigured = hc.stopPin >= 0 || registryConfigured;
    if (hc.stopPin < 0 && !registryConfigured) {
        ed.stopSwitchActive = false;
        ed.stopSwitchHealthy = false;
        return;
    }
    ed.stopSwitchHealthy = !registryConfigured || registryHealthy;
    static bool stopInputLossHandled = false;
    if (registryConfigured && !registryHealthy) {
        ed.stopSwitchActive = false;
        if (!stopInputLossHandled &&
            (ed.mode == SysMode::STARTUP || ed.mode == SysMode::RUNNING)) {
            stopInputLossHandled = true;
            strncpy(ed.lastEvent, "Fault shutdown: STOP input unavailable", sizeof(ed.lastEvent) - 1);
            strncpy(ed.faultDescription,
                    "STOP input device remained unavailable beyond the 500 ms recheck window. Fuel, ignition, and starter were cut.",
                    sizeof(ed.faultDescription) - 1);
            g_safety.setExternalFault("STOP_INPUT_LOST");
            enterFaultShutdown();
        }
        return;
    }
    stopInputLossHandled = false;
    const bool raw = registryConfigured
        ? registryRaw
        : (digitalRead(hc.stopPin) == (hc.stopActiveH ? HIGH : LOW));
    static bool          _rawLast    = false;
    static bool          _debounced  = false;
    static unsigned long _lastChange = 0;
    static bool          _wasDebounced = false;
    unsigned long now = millis();
    if (raw != _rawLast) { _lastChange = now; _rawLast = raw; }
    if (registryConfigured || now - _lastChange >= SWITCH_DEBOUNCE_MS) _debounced = raw;
    ed.stopSwitchActive = _debounced;
    if (_debounced && !_wasDebounced && ed.recoveryLockout && ed.startReleasedSinceBoot) {
        ed.recoveryStopAcknowledged = true;
        strncpy(ed.lastEvent, "Recovery acknowledgement received; verifying outputs off",
                sizeof(ed.lastEvent) - 1);
    }
    if (_debounced && !_wasDebounced) {
        OTPacket stop{OTCommand::STOP};
        stop.switchInput = true;
        handleCommand(stop);
        strncpy(ed.lastEvent, "Stop switch activated", sizeof(ed.lastEvent) - 1);
    }
    _wasDebounced = _debounced;
}

static void checkStartSwitch(bool stopHandled) {
    // Edge-detect: normalise to active-low convention (cur==LOW means "pressed")
    // so all downstream logic is unchanged regardless of startActiveH.
    auto& hca = HardwareConfig::instance();
    bool registryConfigured = false, registryHealthy = false, registryActiveHigh = false;
    const bool registryPressed = registryControlInput("start_switch",
                                                       registryConfigured,
                                                       registryHealthy,
                                                       registryActiveHigh);
    auto& ed = EngineData::instance();
    ed.startSwitchConfigured = hca.startPin >= 0 || registryConfigured;
    if (hca.startPin < 0 && !registryConfigured) {
        ed.startSwitchActive = false;
        ed.startSwitchHealthy = false;
        ed.startSwitchReady = true;
        ed.startReleasedSinceBoot = true;
        return;
    }
    if (registryConfigured && !registryHealthy) {
        ed.startSwitchActive = false;
        ed.startSwitchHealthy = false;
        ed.startSwitchReady = false;
        ed.startReleasedSinceBoot = false;
        if (ed.manualRelightActive) {
            commandConfiguredIgnitionOutput(Config::manualRelightOutputId, (uint8_t)Config::manualRelightIgnitionTarget, false);
            ed.manualRelightActive = false;
        }
        return;
    }
    ed.startSwitchHealthy = true;
    const int rawLevel = registryConfigured ? HIGH : digitalRead(hca.startPin);
    const bool rawPressed = registryConfigured
        ? registryPressed
        : (hca.startActiveH ? (rawLevel == HIGH) : (rawLevel == LOW));
    // Debounce the raw level first — the edge detect and the manual-relight
    // hold logic below both act on the debounced state.
    static bool          _rawLast    = false;
    static bool          _pressed    = false;
    static unsigned long _lastChange = 0;
    static bool          _initialized = false;
    unsigned long nowSw = millis();
    static int _last = HIGH;
    if (!_initialized) {
        _rawLast = rawPressed;
        _pressed = rawPressed;
        _lastChange = nowSw;
        _last = rawPressed ? LOW : HIGH;
        _initialized = true;
        ed.startSwitchActive = rawPressed;
        ed.startReleasedSinceBoot = !rawPressed;
        ed.startSwitchReady = !rawPressed;
        return;
    }
    if (rawPressed != _rawLast) { _lastChange = nowSw; _rawLast = rawPressed; }
    if (registryConfigured || nowSw - _lastChange >= SWITCH_DEBOUNCE_MS) _pressed = rawPressed;
    const bool pressed = _pressed;
    // Represent as a synthetic LOW/HIGH for the _last comparison below
    int cur = pressed ? LOW : HIGH;
    ed.startSwitchActive = pressed;
    if (!pressed) {
        ed.startReleasedSinceBoot = true;
        ed.startSwitchReady = true;
    }

    if (!stopHandled && ed.startSwitchReady && _last == HIGH && cur == LOW) {
        // Only send START command in STANDBY — in RUNNING the hold logic below handles it.
        // FAULT: push anyway so handleCommand reports the block reason on the dashboard.
        if (ed.mode == SysMode::STANDBY || ed.mode == SysMode::FAULT) {
            OTPacket start{OTCommand::START};
            start.switchInput = true;
            CommandQueue::push(start);
        }
    }

    // Manual relight: operator holds START while RUNNING → force igniter on
    // Controlled by Config::igniterOnStart (configurable in Misc section).
    // The cleanup path is gated only on mode == RUNNING (igniterOnStart is
    // checked inside) so that clearing igniterOnStart live while START is held
    // still releases the igniter instead of latching it on until the next stop.
    if (ed.mode == SysMode::RUNNING) {
        if (Config::igniterOnStart && cur == LOW) {
            if (!ed.manualRelightActive) {
                const uint8_t target = (uint8_t)Config::manualRelightIgnitionTarget;
                if (configuredIgnitionOutputAvailable(Config::manualRelightOutputId, target)) {
                    ed.manualRelightActive = true;
                    commandConfiguredIgnitionOutput(Config::manualRelightOutputId, target, true);
                    OT_DEBUG_PRINTF("[OT] Manual relight - START held (%s)\n",
                                  configuredIgnitionOutputName(Config::manualRelightOutputId, target));
                }
            }
        } else if (ed.manualRelightActive) {
            // START released, or manual relight disabled live → cut the igniter
            ed.manualRelightActive = false;
            commandConfiguredIgnitionOutput(Config::manualRelightOutputId, (uint8_t)Config::manualRelightIgnitionTarget, false);
            OT_DEBUG_PRINTLN("[OT] Manual relight - igniter cut");
        }
    } else {
        // Not RUNNING (fault, shutdown) — cut igniter immediately if it was lit
        // by manual relight.  ImmediateCut also clears it, but doing it here
        // avoids a one-frame gap.
        if (ed.manualRelightActive) {
            commandConfiguredIgnitionOutput(Config::manualRelightOutputId, (uint8_t)Config::manualRelightIgnitionTarget, false);
        }
        ed.manualRelightActive = false;
    }

    _last = cur;
}

// ── Web server task (Core 0) ──────────────────────────────────

static TaskHandle_t _deferredNetworkTask = nullptr;

static void webTask(void* deferNetworking) {
    if (deferNetworking) {
        // A stalled hardware boot still gets the repair UI after a short
        // timeout. Normal maintenance starts only once the control loop runs.
        const bool controllerStarted = ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(2000)) != 0;
        WebServer::startNetworking();
        if (!controllerStarted) ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    }
    for (;;) {
        WebServer::tick();
        const SysMode mode = EngineData::instance().mode;
        const bool engineActive = mode != SysMode::STANDBY && mode != SysMode::FAULT;
        vTaskDelay(pdMS_TO_TICKS(engineActive ? 20 : 5));
    }
}

static bool startWebTask(bool deferNetworking) {
    const auto result = xTaskCreatePinnedToCore(webTask, "web", 5120,
        deferNetworking ? &_deferredNetworkTask : nullptr, 8,
        deferNetworking ? &_deferredNetworkTask : nullptr, 0);
    if (result != pdPASS)
        Serial.println("[OT] Web task failed: controls and log drain offline");
    return result == pdPASS;
}

// ── Arduino entry points ──────────────────────────────────────

void setup() {
    // Classify the immutable flash-time PCB profile before touching any
    // compile-time generic pins. A valid profile parks all profile-owned
    // native outputs immediately; a damaged/wrong-target profile locks START
    // without driving either profile or generic pins.
    PcbProfileManager::begin();
    const bool deferNetworking = PcbPowerStage::active();
    PlatformInit::begin(PcbProfileManager::state() == PcbProfileManager::State::Absent,
                        !deferNetworking);

    // IDF diagnostics use newlib stdout rather than Arduino Serial. Force its
    // recursive lock to be allocated while boot heap is plentiful; otherwise
    // the first rare Wi-Fi/mDNS diagnostic can lazily allocate it during a
    // low-memory HTTP response and abort solely because the log lock is absent.
    printf("[OT] system diagnostics ready\n");
    fflush(stdout);

    // Load hardware topology FIRST (pins, feature flags, sequence order).
    // Must be called after LittleFS is mounted (PlatformInit::begin() does that).
    HardwareConfig::load();

    // Park the runtime-configured relay outputs inactive right away — the
    // config may remap them off the compile-time OT_* pins PlatformInit::begin()
    // already parked, leaving the real output floating until initActuators().
    Hardware::driveBootSafeStates();

    // Re-init stop/start GPIO with runtime pins from ecu_config.json.
    {
        auto& hcfg = HardwareConfig::instance();
        if (hcfg.stopPin >= 0)
            pinMode(hcfg.stopPin, GpioInputBias::safeMode(hcfg.stopPin,
                hcfg.stopPullup ? INPUT_PULLUP : (hcfg.stopPulldown ? INPUT_PULLDOWN : INPUT), INPUT));
        if (hcfg.startPin >= 0)
            pinMode(hcfg.startPin, GpioInputBias::safeMode(hcfg.startPin,
                hcfg.startPullup ? INPUT_PULLUP : (hcfg.startPulldown ? INPUT_PULLDOWN : INPUT), INPUT));
    }

    Config::load();
    Config::loadRuntimeStats();
    buildSequences();
    // Runtime toggle state must match the fitted controller after configuration
    // dependencies have been normalized by HardwareConfig::load().
    EngineData::instance().dynamicIdleEnabled = HardwareConfig::hasDynamicIdle;
    // Enter FAULT (light lockout) on a profile-ID mismatch or a hardware-config
    // load/validation failure. START is inhibited with a clear reason, but the
    // web UI, config/hardware uploads, tools and dev mode all keep working so
    // the user can fix the problem — uploading a corrected config reboots into
    // STANDBY via the normal save-and-restart path.
    {
        auto& edf = EngineData::instance();
        if (!Config::profileMatch || edf.configLocked) {
            edf.mode = SysMode::FAULT;
            RulesEngine::modeEntered(edf.mode);
            if (edf.faultDescription[0] == '\0') {
                strncpy(edf.faultDescription,
                        "Cannot start: the stored configuration failed to load or its "
                        "profile IDs do not match. Fix and re-save the config from the web UI.",
                        sizeof(edf.faultDescription) - 1);
                edf.faultDescription[sizeof(edf.faultDescription) - 1] = '\0';
            }
            snprintf(edf.lastEvent, sizeof(edf.lastEvent), "FAULT: %s",
                     !Config::profileMatch ? "config profile mismatch/load failure"
                                           : "hardware config invalid");
        }
    }
    if (EngineData::instance().mode == SysMode::FAULT) {
        Serial.println("[OT] FAULT: config/profile locks START, web and tools available");
        // Web server still starts so user can see the error and fix config
    }

    // Cross-check: hardware and settings sections in ecu_config.json share one profile_id.
    // A divergence means the file has mixed engine sections and START is inhibited.
    if (HardwareConfig::profileId[0] != '\0'
        && Config::profileId[0] != '\0'
        && strcmp(HardwareConfig::profileId, Config::profileId) != 0)
    {
        Serial.printf("[OT] WARNING: hardware profile_id (%s) differs from settings profile_id (%s)"
                      " - update both sections to the same value\n",
                      HardwareConfig::profileId, Config::profileId);
    }

    Hardware::applyConfig();

    FlightRecorder::begin();
    if (!SessionLogger::begin()) {
        Serial.println("[OT] CSV disabled: no queue memory");
    }
    const bool commandQueueReady = CommandQueue::begin();
    if (!commandQueueReady) {
        Serial.println("[OT] FATAL: no command queue, controls offline");
    }

    // A named PCB power stage needs a healthy control loop to resume its
    // heartbeat quickly after restart. Reserve the web workspace and finish
    // storage recovery now, then start Wi-Fi on the web task after driver setup.
    // Other profiles keep the early repair AP for user-configurable peripherals.
    const bool webServerReady = deferNetworking ? WebServer::prepare() : WebServer::begin();
    Serial.println(webServerReady ? "[OT] Web server ready"
                                  : "[OT] Web server unavailable - physical engine control remains available");
    const bool networkDeferred = deferNetworking && webServerReady && startWebTask(true);

    Hardware::initSensors();
    Hardware::initActuators();
    // The browser is a configuration/monitoring convenience, not an engine
    // control dependency. A failed web workspace must never revoke otherwise
    // valid hardware authority or prevent autonomous physical controls.
    if (!commandQueueReady) {
        auto& startupState = EngineData::instance();
        if (startupState.hardwareReady || startupState.hardwareFault[0] == '\0') {
            strlcpy(startupState.hardwareFault,
                    "Control command queue allocation failed",
                    sizeof(startupState.hardwareFault));
        }
        startupState.hardwareReady = false;
    }
    {
        bool hasConfiguredServo = false;
        for (uint8_t i = 0; i < HardwareConfig::channelRegistry.outputCount; ++i) {
            const auto& output = HardwareConfig::channelRegistry.outputs[i];
            if (output.installed && output.driver == ChannelRegistry::Servo) {
                hasConfiguredServo = true;
                break;
            }
        }
        const auto& startupState = EngineData::instance();
        PcbProfileManager::setServoOutputsEnabled(
            hasConfiguredServo && startupState.hardwareReady &&
            startupState.mode != SysMode::FAULT);
    }
    Hardware::initStatusLED();
    PcbProfileManager::setOutputsEnabled(EngineData::instance().hardwareReady);
    RCInput::begin();

    // ── DI pin mode + initial debounce state ──────────────────
    // Set pin mode for each configured DI channel and seed _diRawLast
    // from the actual current reading so the first loop() tick does not
    // produce a spurious rising-edge trigger on any channel that is
    // already active at power-up.
    {
        auto& hdi = HardwareConfig::instance();
        for (int i = 0; i < HardwareConfig::MAX_DI; i++) {
            if (hdi.diCh[i].pin < 0) continue;
            // Registry slots retain their explicit bias. Do not overwrite a
            // driven/external-biased input with the legacy active-low default.
            unsigned inputMode = hdi.diCh[i].activeH ? INPUT : INPUT_PULLUP;
            for (uint8_t j = 0; j < hdi.channelRegistry.inputCount; ++j) {
                const auto& channel = hdi.channelRegistry.inputs[j];
                if (registryMirrorsDigitalInput(channel, hdi.diCh[i].pin,
                        hdi.diCh[i].role, hdi.diCh[i].activeH)) {
                    inputMode = channel.pullup ? INPUT_PULLUP :
                        (channel.pulldown ? INPUT_PULLDOWN : INPUT);
                    break;
                }
            }
            pinMode(hdi.diCh[i].pin,
                GpioInputBias::safeMode(hdi.diCh[i].pin, inputMode, INPUT));
            bool state = (digitalRead(hdi.diCh[i].pin) ==
                          (hdi.diCh[i].activeH ? HIGH : LOW));
            _diRawLast[i]    = state;
            _diLastChange[i] = millis();
            // Also pre-seed EngineData so the first poll sees no change
            EngineData::instance().diState[i] = state;
            if (state && strcmp(hdi.diCh[i].role, "ab_arm") == 0) {
                EngineData::instance().abArmSwitchOn = true;
            } else if (state && strcmp(hdi.diCh[i].role, "limp_mode") == 0) {
                EngineData::instance().manualLimpRequested = true;
                EngineData::instance().limpMode = true;
            }
        }
    }

    g_sequencer.setCallbacks(sequenceComplete, enterAbortStandby, sequenceFaulted);
    g_abSequencer.setCallbacks(abSequenceDone, abSequenceAbort, abSequenceFault);
    g_abSequencer.setAfterburnerContext(true);
    g_safety.begin(enterFaultShutdown);
    RulesEngine::begin([](const char* controller) { enterShutdown("controller", controller); }, [](const char* code) {
        g_safety.setExternalFault(code);
        enterFaultShutdown();
    });
    // Safety thresholds are applied via Hardware::applyConfig() above

    // Relight callback — fires from the independent automatic-relight detector.
    // Igniter stays ON continuously; checkRelight() turns it off when done.
    g_safety.setRelightCallback([]() {
        auto& ed = EngineData::instance();
        if (!_relightActive) {
            // First call for this flameout event — start continuous ignition.
            // checkRelight() owns success, timeout, and fault shutdown.
            ed.relightAttempts = ed.relightAttempts + 1;
            _relightActive     = true;
            _relightBeginMs    = millis();
            // -1 sentinel: baseline set on first healthy reading in relightConfirmed()
            _relightBeginEgt   = Config::primaryEgtHealthy(ed) ? Config::primaryEgtC(ed) : -1.0f;
            _relightBeginN1    = ed.n1Rpm;
            _relightBeginN1Seq = ed.n1SampleSeq;
            _relightBeginEgtSeq = Config::effectiveEgtSource() == 2 ? ed.titSampleSeq : ed.totSampleSeq;
            _relightBeginFlameSeq = ed.flameSampleSeq;
            FlightRecorder::logRelight(ed.relightAttempts);
            OT_DEBUG_PRINTF("[OT] Relight started - N1=%.0f RPM\n", (double)ed.n1Rpm);
        }
        // Keep igniter on — checkRelight() clears this when flame returns or N1 drops
        commandConfiguredIgnitionOutput(Config::relightOutputId, (uint8_t)Config::relightIgnitionTarget, true);
    });

    // Keep filesystem/network maintenance on Core 0 with AsyncTCP. Its measured
    // working stack is below 4 KiB; 5 KiB retains measured margin while still
    // fitting after a maximum Classic PCB profile has been loaded.
    if (!networkDeferred) startWebTask(deferNetworking && webServerReady);

    FlightRecorder::logBoot();

    if (HardwareConfig::hasMAVLink && HardwareConfig::mavlinkTxPin >= 0) {
        _mavSerial.setTxBufferSize(512);  // must precede begin(); buffers fault STATUSTEXT bursts
        _mavSerial.begin(HardwareConfig::mavlinkBaud, SERIAL_8N1,
                         HardwareConfig::mavlinkRxPin, HardwareConfig::mavlinkTxPin);
        g_mavlink.begin(_mavSerial);
        OT_DEBUG_PRINTF("[OT] MAVLink TX on GPIO %d @ %d baud\n",
                      HardwareConfig::mavlinkTxPin, HardwareConfig::mavlinkBaud);
    }

    EngineData::instance().watchdogReady = Watchdog::begin();
    if (!EngineData::instance().watchdogReady)
        Serial.println("[OT] Watchdog init failed: START blocked");

    PcbPowerStage::begin(EngineData::instance().hardwareReady && EngineData::instance().watchdogReady &&
                         (!PcbPowerStage::active() || I2CDeviceManager::enabled()));
    OT_DEBUG_PRINTLN("[OT] Setup complete");
}

void loop() {
    const uint32_t loopStartUs = micros();
    static uint32_t lastLoopStartUs = 0;
    static uint32_t loopWindowStartMs = 0;
    static uint32_t loopWindowCycles = 0;
    static uint32_t loopWindowMaxUs = 0;
    static uint32_t loopWindowMaxPeriodUs = 0;
    static uint32_t loopWorstSensorsUs = 0;
    static uint32_t loopWorstSequencersUs = 0;
    static uint32_t loopWorstControllersUs = 0;
    static uint32_t loopWorstActuatorsUs = 0;
    static uint32_t loopWorstLoggingUs = 0;
    static uint32_t loopWorstLedUs = 0;
    static float loopExecAvgUs = 0.0f;
    if (!Watchdog::feed()) EngineData::instance().watchdogReady = false;
    const bool stopHandled = CommandQueue::drainEmergencyStop(handleCommand);

    // Core 0 has finished validating, persisting, and publishing a complete
    // settings document. Runtime-safe Config statics are already visible. A
    // full block/hardware copy is allowed only at the safe-output STANDBY/FAULT
    // boundary; Developer Mode may save while active, in which case the newest
    // copy remains queued.
    if (ConfigApplyGate::tryBeginCoreApply()) {
        static uint8_t configHeapRetryCount = 0;
        size_t candidateLen = 0;
        auto candidateKind = ConfigApplyGate::FullSettings;
        char* candidateJson = ConfigApplyGate::takeCandidate(candidateLen, candidateKind);
        const bool livePatchCandidate = candidateKind == ConfigApplyGate::DeveloperTuning;
        const bool standbyPatch = candidateKind == ConfigApplyGate::SavedStandbySettings;
        const bool rebuildSequence = ConfigApplyGate::takeSequenceRebuild();
        JsonDocument candidate;
        const bool hasCandidate = candidateLen > 0;
        DeserializationError candidateError = candidateJson && hasCandidate
            ? deserializeJson(candidate, candidateJson, candidateLen)
            : (hasCandidate ? DeserializationError::NoMemory : DeserializationError::Ok);
        bool candidateParsed = hasCandidate && candidateError == DeserializationError::Ok;
        if (candidateJson && hasCandidate && !candidateParsed) {
            Serial.printf("[OT] Config candidate parse failed: %s (bytes=%u heap=%u max=%u)\n",
                          candidateError.c_str(), (unsigned)candidateLen,
                          (unsigned)ESP.getFreeHeap(), (unsigned)ESP.getMaxAllocHeap());
        }
        // ArduinoJson uses zero-copy string storage for mutable input. Keep
        // the published buffer alive through validation and _fromDoc(); the
        // Classic ESP32 reuses this freed block quickly enough that releasing
        // it here corrupts profile_id/field names before applyJsonRuntimeOnly.
        // Hardware/calibration saves also use this gate while already in a
        // safe mode and intentionally have no settings candidate.
        const SysMode configMode = EngineData::instance().mode;
        const bool liveApply = configMode == SysMode::RUNNING && EngineData::instance().devMode;
        const uint32_t candidateGeneration = ConfigApplyGate::pendingGeneration();
        bool candidateApplied = !hasCandidate || (candidateParsed &&
            (standbyPatch ? (configMode == SysMode::STANDBY || configMode == SysMode::FAULT) &&
                            (Config::applyStandbySettingsPatch(candidate) ||
                             Config::applyJsonLivePatch(candidate))
             : livePatchCandidate
                ? Config::applyJsonLivePatch(candidate)
                : Config::applyJsonRuntimeOnly(candidate, liveApply)));
        if (!standbyPatch && !livePatchCandidate && hasCandidate && !candidateParsed &&
            candidateError == DeserializationError::NoMemory) {
            // A maximum Classic configuration may not fit beside both the
            // serialized transfer buffer and a second ArduinoJson tree. The
            // web core staged this exact validated candidate with the atomic
            // settings write. Release the text block, then stream that same
            // candidate into the document; never invoke the full boot loader
            // from inside an HTTP transaction.
            free(candidateJson);
            candidateJson = nullptr;
            candidate.clear();
            candidate.shrinkToFit();
            delay(0);
            candidateError = Config::loadStagedJsonCandidate(candidate);
            candidateParsed = candidateError == DeserializationError::Ok;
            candidateApplied = candidateParsed &&
                Config::applyJsonRuntimeOnly(candidate, liveApply);
            if (candidateError == DeserializationError::NoMemory) {
                ConfigApplyGate::retryStagedCandidate(candidateLen, 250);
                Serial.println("[OT] Config apply waiting for memory");
            }
        }
        if (candidateJson) free(candidateJson);
        const bool retryForHeap = !standbyPatch && !livePatchCandidate && hasCandidate && !candidateParsed &&
            candidateError == DeserializationError::NoMemory;
        if (retryForHeap) {
            if (configHeapRetryCount < 255) ++configHeapRetryCount;
        } else {
            configHeapRetryCount = 0;
        }
        if (!standbyPatch && !livePatchCandidate && hasCandidate && !retryForHeap)
            Config::clearStagedJsonCandidate();
        if (retryForHeap) {
            // Keep the transaction queued. Continue normal ECU processing;
            // retrying never blocks the real-time loop.
        } else if (!candidateApplied) {
            Serial.println("[OT] ERROR: config publish failed");
        } else if (standbyPatch) {
            // Recorders and bench test commands read these settings directly.
            // Tuning values are copied here and again by the next START.
            Hardware::applyLiveControllerTuning();
        } else if (configMode == SysMode::STANDBY || configMode == SysMode::FAULT) {
            if (livePatchCandidate) Config::requestSave();
            if (rebuildSequence) {
                Hardware::applyConfig();
                candidateApplied = buildSequences(false);
            } else {
                applyConfigOnEcuCore();
            }
            _configApplyDeferred = false;
        } else if (configMode == SysMode::RUNNING) {
            Hardware::applyLiveControllerTuning();
            if (livePatchCandidate) Config::requestSave();
            _configApplyDeferred = false;
            OT_DEBUG_PRINTLN("[OT] Developer tuning applied live; flash save deferred until safe");
        } else {
            if (livePatchCandidate) Config::requestSave();
            // Active non-running modes reject web settings writes. Retain this
            // guard for any future producer using the transaction gate.
            _configApplyDeferred = true;
            OT_DEBUG_PRINTLN("[OT] Config apply deferred until STANDBY");
        }
        if (retryForHeap && configHeapRetryCount >= 8) {
            // A failed live publication must neither reboot the ECU nor leave
            // START blocked behind a permanently busy transaction. Restore
            // the still-running configuration to disk and report this exact
            // generation as failed; the browser can retry after heap recovers.
            Config::clearStagedJsonCandidate();
            const bool rollbackSaved = Config::save();
            Serial.printf("[OT] Config apply abandoned without reboot; runtime rollback %s\n",
                          rollbackSaved ? "saved" : "could not be persisted");
            ConfigApplyGate::completeCoreApply(candidateGeneration, false);
            configHeapRetryCount = 0;
        } else if (!retryForHeap) {
            ConfigApplyGate::completeCoreApply(candidateGeneration, candidateApplied);
        }
    }

    // Claim the same transaction gate before consuming a deferred update. This
    // prevents a simultaneous web write or START transition from observing a
    // partly copied configuration.
    const SysMode deferredMode = EngineData::instance().mode;
    if (_configApplyDeferred &&
        (deferredMode == SysMode::STANDBY || deferredMode == SysMode::FAULT) &&
        ConfigApplyGate::tryBeginDeferredCoreApply()) {
        applyConfigOnEcuCore();
        _configApplyDeferred = false;
        ConfigApplyGate::release();
    }

    PcbPowerStage::checkDeadline();
    checkPcbPowerStageFault();
    checkStopSwitch();
    checkStartSwitch(stopHandled);

    // Release expired tool ownership before accepting the next queued tool
    // command. Otherwise a command arriving on the expiry loop is reported as
    // accepted by HTTP but handleCommand still sees the stale owner and drops
    // it before checkToolTimers() clears that owner later in the same loop.
    auto& calibrationData = EngineData::instance();
    if (calibrationData.servoCalibrationOutput != 255 &&
        (calibrationData.mode != SysMode::STANDBY || calibrationData.faultLatched || calibrationData.stopSwitchActive ||
         (calibrationData.stopSwitchConfigured && !calibrationData.stopSwitchHealthy) ||
         calibrationData.standbyOilFeedActive || deadlineExpired(millis(), _servoCalibrationUntilMs))) {
        ServoCalibrationPulse::stop();
        calibrationData.servoCalibrationOutput = 255;
    }
    checkToolTimers();
    // Receive and expire remote input before commands and controller evaluation.
    if (HardwareConfig::hasMAVLink) g_mavlink.tick();
    else EngineData::instance().mavlinkThrottleValid=false;
    if (!stopHandled) CommandQueue::drain(handleCommand);
    uint32_t afterCommandsUs = micros();

    Hardware::updateSensors();
    // One sample per second is enough for a useful last-run flame reference and
    // avoids spending control-loop time continuously accumulating statistics.
    static uint32_t lastFlameAverageMs = 0;
    auto& flameEd = EngineData::instance();
    if (flameEd.mode == SysMode::RUNNING && HardwareConfig::hasFlame &&
        millis() - lastFlameAverageMs >= 1000) {
        lastFlameAverageMs = millis();
        const uint32_t n = flameEd.lastRunFlameSamples;
        flameEd.lastRunFlameAvg = (flameEd.lastRunFlameAvg * n + flameEd.flameSensorRaw) / (n + 1);
        flameEd.lastRunFlameSamples = n + 1;
    }
    uint32_t afterSensorsUs = micros();

    // RC PWM input — updates rcIdle*/rcThrottle* and synthesises pot ADC values
    RCInput::tick();

    RulesEngine::releaseOwnedTargets(Config::profileMatch && !EngineData::instance().configLocked);
    g_safety.check();

    RulesEngine::modeEntered(EngineData::instance().mode);
    g_sequencer.tick();
    // Check confirmed feedback before a custom light-up block can complete.
    checkABLightupFeedback();
    g_abSequencer.tick();
    uint32_t afterSequencersUs = micros();

    Hardware::runControllers();
    {
        auto& ownerEd = EngineData::instance();
        const bool controllersMayOwn = ownerEd.mode == SysMode::STARTUP ||
                                       ownerEd.mode == SysMode::RUNNING;
        const char* phaseOwner = ownerEd.mode == SysMode::FAULT ? "Fault protection" :
            ownerEd.mode == SysMode::STANDBY ? "Standby / manual" :
            ownerEd.mode == SysMode::SHUTDOWN ? "Shutdown sequence" : "Sequencer / operator";
        strlcpy(ownerEd.throttleCommandOwner, phaseOwner, sizeof(ownerEd.throttleCommandOwner));
        strlcpy(ownerEd.propPitchCommandOwner, phaseOwner, sizeof(ownerEd.propPitchCommandOwner));
        strlcpy(ownerEd.oilCommandOwner, phaseOwner, sizeof(ownerEd.oilCommandOwner));
        if (controllersMayOwn && !strncmp(ownerEd.governorControllerState, "Active", 6)) {
            if (g_ctrlGovernor.usePropPitch)
                strlcpy(ownerEd.propPitchCommandOwner, "N2 governor", sizeof(ownerEd.propPitchCommandOwner));
            else
                strlcpy(ownerEd.throttleCommandOwner, "N2 governor", sizeof(ownerEd.throttleCommandOwner));
        }
        if (controllersMayOwn && !strncmp(ownerEd.idleControllerState, "Active", 6))
            strlcpy(ownerEd.throttleCommandOwner, "Automatic Idle", sizeof(ownerEd.throttleCommandOwner));
    }

    checkExtraCooldown();
    checkRelight();
    checkABTrigger();
    checkStandbyOilFeed();
    checkGeneralDI();
    buzzerTick();
    checkCooldownSkip();
    enforceDryOilStop();

    // Oil regulation uses the previous tick's final protected core-fuel
    // demand. Running it before rules preserves rule-final ownership of an
    // oil-pump target without creating an algebraic loop.
    // OilPrime deliberately hands ownership to the configured pressure loop
    // during STARTUP. Restricting registry oil loops to RUNNING leaves that
    // target with no consumer, so the pump stays off until the prime times
    // out. Other startup blocks also rely on maintained oil pressure.
    const auto controlMode = EngineData::instance().mode;
    if (controlMode == SysMode::STARTUP || controlMode == SysMode::RUNNING)
        Hardware::runOilLoops();

    // Rules may override ordinary demand targets; throttle still passes
    // through limp limits and slew/sensor safeguards before output.
    // A saved hardware/config generation is already committed once reboot is
    // pending. Do not let a new automation edge energize an output and create
    // an unrecoverable reboot-postponed state while configuration commands are
    // locked. Rule ownership was released above; turbine-owned windmilling oil
    // and other safety behavior still run and may legitimately delay reboot.
    if (!WebServer::rebootPending() && Config::profileMatch && !EngineData::instance().configLocked)
        RulesEngine::evaluate();
    updatePressureCalibration();
    enforceEmergencyShutdownTerminal();
    enforceDryOilStop();
    EngineData::instance().mainFuelRequestedDemand=constrain(EngineData::instance().throttleDemand,0.0f,1.0f);
    Hardware::applyThrottleProtection();
    EngineData::instance().finalCoreFuelDemand =
        constrain(EngineData::instance().throttleDemand, 0.0f, 1.0f);
    uint32_t afterControllersUs = micros();

    checkABLightupFuel();
    Hardware::updateActuators([]() {
        const auto& ed = EngineData::instance();
        // Main-engine relight may use the same igniter as AB. Restore only
        // the explicitly requested ignition outputs after the AB cut, and
        // keep engine-wide shutdown and oil protection authoritative.
        if (ed.mode == SysMode::RUNNING && !ed.faultShutdownActive &&
            !ed.dryOilStopActive && !_emergencyShutdownActive) {
            if (_relightActive)
                commandConfiguredIgnitionOutput(Config::relightOutputId, (uint8_t)Config::relightIgnitionTarget, true);
            if (ed.manualRelightActive)
                commandConfiguredIgnitionOutput(Config::manualRelightOutputId, (uint8_t)Config::manualRelightIgnitionTarget, true);
        }
        // START is also marked at its accepted transition, before the first
        // physical demand. Mark every settled demand before writing outputs.
        if (OutputActivity::anyPhysicalDemand(false)) ResetRecovery::markActive();
    });
    PcbPowerStage::service(EngineData::instance().watchdogReady);
    checkPcbPowerStageFault();
    if (_deferredNetworkTask && (PcbPowerStage::ready() || PcbPowerStage::faulted())) {
        xTaskNotifyGive(_deferredNetworkTask);
        _deferredNetworkTask = nullptr;
    }
    uint32_t afterActuatorsUs = micros();

    // Clear the retained active marker only after two complete ECU loops have
    // physically applied an all-off state. An unavailable engine I2C output
    // prevents proof because its latch state cannot be guaranteed.
    {
        static uint8_t stableSafeLoops = 0;
        auto& safeEd = EngineData::instance();
        const bool safeMode = safeEd.mode == SysMode::STANDBY || safeEd.mode == SysMode::FAULT;
        const bool recoveryAllowed = !safeEd.recoveryLockout || safeEd.recoveryStopAcknowledged;
        const bool safe = safeMode && recoveryAllowed &&
            !OutputActivity::anyPhysicalDemand(false) &&
            Hardware::unavailableEngineI2cOutput() == nullptr;
        stableSafeLoops = safe ? (stableSafeLoops < 2 ? stableSafeLoops + 1 : 2) : 0;
        if (stableSafeLoops >= 2) {
            ResetRecovery::markSafe();
            if (safeEd.recoveryLockout) {
                safeEd.recoveryLockout = false;
                safeEd.recoveryStopAcknowledged = false;
                safeEd.faultDescription[0] = '\0';
                strncpy(safeEd.lastEvent, "Recovery lockout cleared: outputs verified off",
                        sizeof(safeEd.lastEvent) - 1);
            }
        }
    }

    FlightRecorder::tick();
    SessionLogger::tick();
    uint32_t afterLoggingUs = micros();

    uint32_t afterTelemetryUs = micros();

    Hardware::tickStatusLED();
    uint32_t afterLedUs = micros();

    // Session peak tracking — health-gated so a failed sensor can't corrupt max values
    auto& edp = EngineData::instance();
    if (edp.n1Healthy        && edp.n1Rpm        > edp.maxN1)           edp.maxN1           = edp.n1Rpm;
    if (edp.n2Healthy        && edp.n2Rpm        > edp.maxN2)           edp.maxN2           = edp.n2Rpm;
    if (edp.totHealthy       && edp.tot          > edp.maxTot)          edp.maxTot          = edp.tot;
    if (edp.titHealthy       && edp.tit          > edp.maxTit)          edp.maxTit          = edp.tit;
    if (edp.fuelPressHealthy && edp.fuelPressure > edp.maxFuelPressure) edp.maxFuelPressure = edp.fuelPressure;
    if (HardwareConfig::hasP1         && edp.p1Healthy
                                       && edp.p1          > edp.maxP1)          edp.maxP1          = edp.p1;
    if (HardwareConfig::hasP2         && edp.p2Healthy
                                       && edp.p2          > edp.maxP2)          edp.maxP2          = edp.p2;
    if (HardwareConfig::hasOilTemp    && edp.oilTempHealthy
                                       && edp.oilTemp    > edp.maxOilTemp)     edp.maxOilTemp     = edp.oilTemp;
    if (HardwareConfig::hasBattVoltage && edp.battHealthy
                                       && edp.battVoltage > edp.maxBattVoltage) edp.maxBattVoltage = edp.battVoltage;
    if (edp.mode == SysMode::RUNNING && HardwareConfig::hasOilPress && edp.oilHealthy &&
        (edp.minOilPressure < 0.0f || edp.oilPressure < edp.minOilPressure))
        edp.minOilPressure = edp.oilPressure;

    const uint32_t loopEndUs = micros();
    const uint32_t execUs = loopEndUs - loopStartUs;
    if (execUs > loopWindowMaxUs) {
        loopWindowMaxUs = execUs;
        loopWorstSensorsUs = afterSensorsUs - afterCommandsUs;
        loopWorstSequencersUs = afterSequencersUs - afterSensorsUs;
        loopWorstControllersUs = afterControllersUs - afterSequencersUs;
        loopWorstActuatorsUs = afterActuatorsUs - afterControllersUs;
        loopWorstLoggingUs = afterLoggingUs - afterActuatorsUs;
        loopWorstLedUs = afterLedUs - afterTelemetryUs;
    }
    loopExecAvgUs = (loopExecAvgUs <= 0.0f)
        ? (float)execUs
        : (loopExecAvgUs * 0.92f + (float)execUs * 0.08f);

    edp.loopCounter = edp.loopCounter + 1;
    if (lastLoopStartUs != 0) {
        const uint32_t periodUs = loopStartUs - lastLoopStartUs;
        if (periodUs > 0) {
            edp.loopPeriodMs = (float)periodUs / 1000.0f;
            if (periodUs > loopWindowMaxPeriodUs) loopWindowMaxPeriodUs = periodUs;
        }
    }
    lastLoopStartUs = loopStartUs;

    const uint32_t nowMs = millis();
    if (loopWindowStartMs == 0) {
        loopWindowStartMs = nowMs;
        loopWindowCycles = 0;
    }
    loopWindowCycles++;
    if (nowMs - loopWindowStartMs >= 1000) {
        const uint32_t windowElapsedMs = nowMs - loopWindowStartMs;
        // Report useful sustained throughput rather than whichever single
        // start-to-start period happened immediately before an HTTP/log sample.
        // Worst-case latency remains independently visible in period_max.
        edp.loopHz = windowElapsedMs > 0
            ? (float)loopWindowCycles * 1000.0f / (float)windowElapsedMs : 0.0f;
        edp.loopPeriodMaxMs = (float)loopWindowMaxPeriodUs / 1000.0f;
        edp.loopExecMaxMs = (float)loopWindowMaxUs / 1000.0f;
        // Report the section breakdown from that same worst loop, rather than
        // unrelated values from whichever loop happened to end the window.
        edp.loopSensorsMs = (float)loopWorstSensorsUs / 1000.0f;
        edp.loopSequencerMs = (float)loopWorstSequencersUs / 1000.0f;
        edp.loopControllersMs = (float)loopWorstControllersUs / 1000.0f;
        edp.loopActuatorsMs = (float)loopWorstActuatorsUs / 1000.0f;
        edp.loopLoggingMs = (float)loopWorstLoggingUs / 1000.0f;
        edp.loopLedMs = (float)loopWorstLedUs / 1000.0f;
        loopWindowMaxUs = 0;
        loopWindowMaxPeriodUs = 0;
        loopWindowCycles = 0;
        loopWorstSensorsUs = loopWorstSequencersUs = loopWorstControllersUs = 0;
        loopWorstActuatorsUs = loopWorstLoggingUs = loopWorstLedUs = 0;
        loopWindowStartMs = nowMs;
    }
    edp.loopExecAvgMs = loopExecAvgUs / 1000.0f;
    edp.uptimeMs = nowMs;
    for (uint8_t i = 0; i < ControlVariables::Capacity; ++i)
        edp.internalVariableValues[i] = HardwareConfig::variables.read(ControlVariables::Base + i);
    edp.publishSnapshot(nowMs);

    const uint32_t loopElapsedUs = micros() - loopStartUs;
    const uint32_t targetHz = constrain((uint32_t)Config::controlLoopHz, 50u, 1000u);
    const uint32_t targetPeriodUs = 1000000u / targetHz;
    // Count only genuine body overruns, not harmless scheduler jitter in the
    // deliberate end-of-loop wait. The worst start-to-start period above
    // separately exposes all sources of a long control cycle.
    if (loopElapsedUs > targetPeriodUs) edp.loopOverrunCount = edp.loopOverrunCount + 1U;
    if (loopElapsedUs < targetPeriodUs) {
        uint32_t waitUs = targetPeriodUs - loopElapsedUs;
        if (waitUs >= 1000u) {
            delay(waitUs / 1000u);
            // A one-tick task delay may resume later than its nominal whole-
            // millisecond duration. Recalculate from the loop deadline rather
            // than always adding the old fractional remainder after waking.
            // This keeps the requested average rate without a needless extra
            // delay, while still yielding whenever at least one tick is free.
            const uint32_t elapsedAfterYieldUs = micros() - loopStartUs;
            waitUs = elapsedAfterYieldUs < targetPeriodUs
                ? targetPeriodUs - elapsedAfterYieldUs : 0u;
        }
        if (waitUs > 0u) delayMicroseconds(waitUs);
    }
}
