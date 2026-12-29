#include <algorithm>
#include <cassert>
#include <cmath>
#include <iostream>
class Print;
#include <freertos/FreeRTOS.h>
using std::max;
using std::min;
#include "../../src/system/RulesEngine.h"
#include "../../src/engine/controllers/DynamicIdle.h"
#include "../../src/engine/sequencer/SequenceEngine.h"
#include "../../src/engine/sequencer/blocks/ABFlameConfirm.h"
#include "../../src/engine/sequencer/blocks/StarterSpin.h"
#include "../../src/engine/sequencer/blocks/ABCheckReady.h"

// Minimal storage/bindings; all demand and lifecycle logic below is production code.
EngineData& EngineData::instance() { static EngineData ed; return ed; }
int8_t HardwareConfig::outputActuatorForId(const char*) { return -1; }
int Config::effectiveEgtSource() { return 1; }
bool Config::primaryEgtHealthy(const EngineData& ed) { return ed.totHealthy; }
float Config::primaryEgtC(const EngineData& ed) { return ed.tot; }
#if defined(OT_PLATFORM_ESP32S3)
ChannelRegistry HardwareConfig::channelRegistry;
ChannelRegistry& registry = HardwareConfig::channelRegistry;
#else
ChannelRegistry registry;
ChannelRegistry& HardwareConfig::channelRegistry = registry;
#endif
HardwareConfig::SeqSideAction HardwareConfig::startupEnterActions[MAX_SEQ_BLOCKS][MAX_SEQ_SIDE_ACTIONS] = {};
HardwareConfig::SeqWaitInput HardwareConfig::startupWaitInputs[MAX_SEQ_BLOCKS] = {};
HardwareConfig::SeqSideAction HardwareConfig::shutdownEnterActions[MAX_SEQ_BLOCKS][MAX_SEQ_SIDE_ACTIONS] = {};
HardwareConfig::SeqWaitInput HardwareConfig::shutdownWaitInputs[MAX_SEQ_BLOCKS] = {};
HardwareConfig::SeqSideAction HardwareConfig::abEnterActions[MAX_SEQ_BLOCKS][MAX_SEQ_SIDE_ACTIONS] = {};
HardwareConfig::SeqWaitInput HardwareConfig::abWaitInputs[MAX_SEQ_BLOCKS] = {};
HardwareConfig::SeqSideAction HardwareConfig::abShutEnterActions[MAX_SEQ_BLOCKS][MAX_SEQ_SIDE_ACTIONS] = {};
HardwareConfig::SeqWaitInput HardwareConfig::abShutWaitInputs[MAX_SEQ_BLOCKS] = {};
HardwareConfig::DiChannel HardwareConfig::diCh[HardwareConfig::MAX_DI] = {};
Config::Rule Config::rules[Config::MAX_RULES] = {};
int Config::ruleCount = 0;
bool Config::safetyHoldTurnOffStarter = true;
namespace ConfigInternal { int8_t ruleSourceHandle(const char*) { return -1; } }
int HardwareConfig::abInputPin = {};
bool HardwareConfig::hasMAVLink=true;
int HardwareConfig::mavlinkRxPin=16;
bool HardwareConfig::hasAbFlame = {};
bool HardwareConfig::hasAbPump = {};
bool HardwareConfig::hasAbSol = {};
bool HardwareConfig::hasAfterburner = {};
bool HardwareConfig::hasAirstarterSol = {};
bool HardwareConfig::hasBattVoltage = {};
bool HardwareConfig::hasBleedValve = {};
bool HardwareConfig::hasCoolFan = {};
bool HardwareConfig::hasDynamicIdle = {};
bool HardwareConfig::hasFlame = {};
bool HardwareConfig::hasFuelFlow = {};
bool HardwareConfig::hasFuelPress = {};
bool HardwareConfig::hasFuelPump2 = {};
bool HardwareConfig::hasFuelSol = {};
bool HardwareConfig::hasGlowCurrentSensor = {};
bool HardwareConfig::hasGlowPlug = {};
int HardwareConfig::glowPlugType = 0;
int HardwareConfig::wetGlowFuelPin = -1;
bool HardwareConfig::hasIdleInput = {};
bool HardwareConfig::hasIgniter = {};
bool HardwareConfig::hasIgniter2 = {};
bool HardwareConfig::hasIgniter2CurrentSensor = {};
bool HardwareConfig::hasIgniterCurrentSensor = {};
bool HardwareConfig::hasN1Rpm = {};
bool HardwareConfig::hasN2Rpm = {};
bool HardwareConfig::hasOilPress = {};
bool HardwareConfig::hasOilPump = {};
bool HardwareConfig::hasOilPumpCurrentSensor = {};
bool HardwareConfig::hasOilScavengePump = {};
bool HardwareConfig::hasOilTemp = {};
bool HardwareConfig::hasP1 = {};
bool HardwareConfig::hasP2 = {};
bool HardwareConfig::hasPropPitch = {};
bool HardwareConfig::hasStarter = {};
bool HardwareConfig::hasStarterEn = {};
bool HardwareConfig::hasThrottle = {};
bool HardwareConfig::hasThrottleInput = {};
bool HardwareConfig::hasThrust = {};
bool HardwareConfig::hasTit = {};
bool HardwareConfig::hasTorque = {};
bool HardwareConfig::hasTot = {};
bool HardwareConfig::idleInputRcPwm = {};
bool HardwareConfig::throttleInputRcPwm = {};
float Config::fuelPumpMinPct = 0;
float Config::throttleIdleMaxPct = 50;
float Config::limpMaxThrottlePct = 50;
float Config::fuelIdleFixedPct = 0;
float Config::idleIGain = 0;
float Config::idleIMax = 0;
float Config::fuelIdleInputLow = 0;
float Config::fuelIdleInputHigh = 1;
char Config::fuelIdleInputId[21] = {};
int Config::fuelIdleMode = 1;
int Config::idleSource = 0;
float Config::idleTargetRpm = 44000;
int Config::idleMinRaw = 0;
int Config::idleMaxRaw = 4095;
int Config::throttleMinRaw = 0;
int Config::throttleMaxRaw = 4095;

static std::string loggedCommand;
void FlightRecorder::logBlockEnter(const char*, const char* command) { loggedCommand = command ? command : ""; }
const char* HardwareConfig::customBlockLabel(const char*) { return nullptr; }
void FlightRecorder::logBlockExit(const char*,const char*,const char*) {}
static int sequenceFaults=0;
static void sequenceFault(const char*,BlockResult) { sequenceFaults++; }
class WriteBlock : public IBlock {
public:
    bool entered=false;
    const char* name() override { return "TestWrite"; }
    int8_t outputTarget() const override { return RulesEngine::THROTTLE; }
    void onEnter() override { entered=true;RulesEngine::applyActuatorDemand(RulesEngine::THROTTLE,.25f); }
    BlockResult tick() override { return BlockResult::Complete; }
};
class ProtectedCut : public IBlock {
public:
    bool entered=false;
    const char* name() override { return "ImmediateCut"; }
    int8_t outputTarget() const override { return RulesEngine::THROTTLE; }
    void onEnter() override { entered=true;RulesEngine::applyProtectedActuatorDemand(RulesEngine::THROTTLE,0); }
    BlockResult tick() override { return BlockResult::Complete; }
};
class DisabledControllerStep : public IBlock {
public:
    bool entered=false,exited=false,ticked=false;
    const char* name() override { return "ControllerOn_201"; }
    void onEnter() override { entered=true; }
    BlockResult tick() override { ticked=true;return BlockResult::Fault; }
    void onExit() override { exited=true; }
};
static void near(float actual,float expected) { assert(std::fabs(actual-expected)<.002f); }
static void testOutputCurrentSensor() {
    auto& ed = EngineData::instance();
    constexpr uint8_t index = ChannelRegistry::MAX_OUTPUT_CHANNELS - 1;
    constexpr uint8_t sensor = ChannelRegistry::OUTPUT_ACTUATOR_BASE + index;
    auto& output = registry.outputs[index];
    registry.outputCount = index + 1;
    output.installed = true;
    output.direction = ChannelRegistry::Output;
    output.driver = ChannelRegistry::Relay;
    output.pin = 25;
    output.hasCurrent = true;
    output.currentPin = 34;
    ed.registryOutputCurrentAmps[index] = 2.5f;
    float reading = 0.0f;
    assert(RulesEngine::supportedSensor(sensor));
    assert(!RulesEngine::sensorReading(sensor, reading));
    ed.registryOutputCurrentHealthy[index] = true;
    assert(RulesEngine::sensorReading(sensor, reading));
    near(reading, 2.5f);
    assert(RulesEngine::sensorConditionMet(sensor, RulesEngine::GT, 2.0f));
    assert(!RulesEngine::sensorConditionMet(sensor, RulesEngine::LT, 2.0f));
    output.currentPin = -1;
    assert(!RulesEngine::sensorConditionMet(sensor, RulesEngine::GT, 2.0f));
    output = {};
    ed.registryOutputCurrentHealthy[index] = false;
    registry.outputCount = 0;
}
static void testSpiTemperatureCondition() {
    JsonDocument doc;
    assert(!deserializeJson(doc, R"({"inputs":[{"id":"tot_main","name":"TOT","role":"temperature","purpose":"tot","driver":1,"pin":-1,"temp_interface":1,"spi_clk":5,"spi_cs":18,"spi_miso":19}]})"));
    assert(registry.fromJson(doc.as<JsonObjectConst>()));
    auto& ed = EngineData::instance();
    ed.registryInputValue[0] = 35.0f;
    assert(!RulesEngine::sensorConditionMet(ChannelRegistry::INPUT_SENSOR_BASE, RulesEngine::GTE, 30.0f));
    ed.registryInputHealthy[0] = true;
    assert(RulesEngine::sensorConditionMet(ChannelRegistry::INPUT_SENSOR_BASE, RulesEngine::GTE, 30.0f));
    assert(!RulesEngine::sensorConditionMet(ChannelRegistry::INPUT_SENSOR_BASE, RulesEngine::GTE, 40.0f));
    ed.registryInputHealthy[0] = false;
    ed.registryInputValue[0] = 0.0f;
    registry.inputs[0] = {};
    registry.inputCount = 0;
}

static int faultRequests=0;
static void requestFault(const char*) { ++faultRequests; }
static Config::Rule& rule(int index,uint16_t id,uint8_t actuator,uint8_t event,uint8_t stops) {
    auto& r=Config::rules[index];r={};r.enabled=true;r.controllerId=id;r.actuator=actuator;
    r.kind=3;r.onValue=.4f;r.activateEvents=1u<<event;r.deactivateEvents=stops;
    return r;
}
static void testStarterSpinHandoff() {
    auto& ed = EngineData::instance();
    StarterSpin spin;
    spin.rampPctPerSec = 20.0f;
    spin.assistEnabled = true;
    spin.assistDemand = .2f;
    ed.mode = SysMode::STARTUP;
    ed.n1Healthy = true;
    ed.n1Rpm = 0;
    ed.starterOutputReady = false;
    fakeMillisClock() = 1000;
    spin.onEnter();
    fakeMillisClock() = 2400;
    assert(spin.tick() == BlockResult::Running);
    near(ed.starterDemand, 0);
    ed.starterOutputReady = true;
    assert(spin.tick() == BlockResult::Running);
    near(ed.starterDemand, .2f);
    ed.effectiveStarterDemand = .2f;
    fakeMillisClock() = 2600;
    ed.n1Rpm = 1200;
    assert(spin.tick() == BlockResult::Running);
    near(ed.starterDemand, .2f);
    fakeMillisClock() = 3100;
    assert(spin.tick() == BlockResult::Running);
    near(ed.starterDemand, .3f);

    ed.n1Rpm = 0;
    spin.onEnter();
    assert(spin.tick() == BlockResult::Running);
    ed.effectiveStarterDemand = .2f;
    ed.n1Rpm = 5100;
    assert(spin.tick() == BlockResult::Complete);
    spin.onExit();
    near(ed.starterDemand, .2f);

    ed.n1Rpm = 0;
    spin.onEnter();
    assert(spin.tick() == BlockResult::Running);
    ed.n1Healthy = false;
    assert(spin.tick() == BlockResult::Running && !ed.starterEnabled);
    ed.n1Healthy = true;
    ed.n1Rpm = 5100;
    assert(spin.tick() == BlockResult::Running);
    near(ed.starterDemand, 0);

    spin.assistEnabled = false;
    ed.n1Rpm = 0;
    fakeMillisClock() = 4000;
    spin.onEnter();
    assert(spin.tick() == BlockResult::Running);
    fakeMillisClock() = 4500;
    assert(spin.tick() == BlockResult::Running);
    near(ed.starterDemand, .1f);

    spin.assistEnabled = true;
    ed.n1Healthy = false;
    ed.limpMode = true;
    ed.limpOverrideSensor = FeedbackRequirements::N1;
    fakeMillisClock() = 5000;
    spin.onEnter();
    assert(spin.tick() == BlockResult::Running);
    fakeMillisClock() = 5500;
    assert(spin.tick() == BlockResult::Running);
    near(ed.starterDemand, .1f);
    fakeMillisClock() = 13001;
    assert(spin.tick() == BlockResult::TimeoutContinue);
    spin.onExit();
    near(ed.starterDemand, .6f);
    ed.limpMode = false;
    ed.limpOverrideSensor = 0;
    std::cout << "StarterSpin qualifies output before pulsing, preserves the handoff, and retains authorized timed crank.\n";
}

static void testAfterburnerConfirmation() {
    auto& ed = EngineData::instance();
    ABFlameConfirm verify;
    verify.flameMode = 0;
    ed.abFlameHealthy = ed.abFlameOffObserved = ed.abFlameOn = true;
    ed.abFlameOffSampleSeq = 1;
    ed.abFlameSampleSeq = 2;
    ed.abFlameSampleMs = 190;
    fakeMillisClock() = 200;
    verify.onEnter();
    assert(verify.tick() == BlockResult::Running && !ed.abEvidenceValid);
    ed.abFuelStarted = true;
    ed.abFirstFuelMs = 200;
    fakeMillisClock() = 210;
    assert(verify.tick() == BlockResult::Running);
    ed.abFlameSampleSeq = 3;
    ed.abFlameSampleMs = 215;
    fakeMillisClock() = 215;
    assert(verify.tick() == BlockResult::Running);
    fakeMillisClock() = 315;
    assert(verify.tick() == BlockResult::Running && !ed.abEvidenceValid);
    ed.abFlameSampleSeq = 4;
    ed.abFlameSampleMs = 315;
    assert(verify.tick() == BlockResult::Complete && ed.abEvidenceValid);

    ed.abEvidenceValid = false;
    ed.abEgtBaselineValid = ed.totHealthy = true;
    ed.abEgtBaselineSampleSeq = 2;
    ed.abEgtBaseline = 500;
    ed.tot = 600;
    ed.totSampleSeq = 3;
    ed.totSampleMs = 190;
    verify.flameMode = 1;
    verify.totRiseWindowMs = 200;
    fakeMillisClock() = 250;
    verify.onEnter();
    assert(verify.tick() == BlockResult::Running && !ed.abEvidenceValid);
    fakeMillisClock() = 401;
    ed.totSampleMs = 401;
    assert(verify.tick() == BlockResult::Fault && !ed.abEvidenceValid);
    fakeMillisClock() = 250;
    ed.totSampleMs = 250;
    verify.onEnter();
    assert(verify.tick() == BlockResult::Complete && ed.abEvidenceValid);

    ed.abEvidenceValid = false;
    ed.abFuelStarted = false;
    verify.flameMode = 2;
    verify.assumeIgnitedMs = 100;
    verify.flameTimeoutMs = 400;
    fakeMillisClock() = 1000;
    verify.onEnter();
    fakeMillisClock() = 1100;
    assert(verify.tick() == BlockResult::Running && !ed.abEvidenceValid);
    ed.abFuelStarted = true;
    ed.abFirstFuelMs = 1100;
    fakeMillisClock() = 1199;
    assert(verify.tick() == BlockResult::Running);
    fakeMillisClock() = 1200;
    assert(verify.tick() == BlockResult::Complete && ed.abEvidenceValid);

    ed.abEvidenceValid = false;
    fakeMillisClock() = 1501;
    verify.onEnter();
    assert(verify.tick() == BlockResult::Fault && !ed.abEvidenceValid);
    std::cout<<"Afterburner evidence rejects pre-fuel readings, a cached flame frame and late EGT. Timed confirmation and deadline use the fuel command.\n";
}

static void testSequenceWarnings() {
    auto& report = EngineData::instance();
    using Severity = EngineData::SeqIssueSeverity;
    for (int i = 0; i < EngineData::MAX_SEQ_ISSUES; ++i)
        assert(report.addSequenceIssue("TimedDelay", "Advisory", Severity::Warning));
    assert(!report.seqHasErrors && !report.seqHasStructuralErrors);
    assert(report.addSequenceIssue("FinalStop", "Missing timeout", Severity::Error));
    assert(report.seqIssueCount == EngineData::MAX_SEQ_ISSUES && report.seqHasErrors);
    assert(report.seqIssues[0].isError() && !strcmp(report.seqIssues[0].blockName, "FinalStop"));
    assert(!report.addSequenceIssue("Starter", "Advisory", Severity::Warning));
    for (int i = 1; i < EngineData::MAX_SEQ_ISSUES; ++i)
        assert(report.addSequenceIssue("WaitForInput", "Invalid input", Severity::Error));
    assert(!report.addSequenceIssue("Other", "Too many errors", Severity::Error));
    assert(report.addSequenceIssue("startup", "Empty sequence", Severity::Structural));
    assert(report.seqHasStructuralErrors && !strcmp(report.seqIssues[0].blockName, "startup"));
    assert(!strcmp(report.seqIssues[1].blockName, "FinalStop"));
    report.seqIssueCount = 0;
    report.seqHasErrors = report.seqHasStructuralErrors = false;

    HardwareConfig::hasThrottle = HardwareConfig::hasFuelPump2 = HardwareConfig::hasFuelSol = true;
    assert(RulesEngine::isFuelDeliveryCommand(RulesEngine::THROTTLE, .2f));
    assert(RulesEngine::isFuelDeliveryCommand(RulesEngine::FUEL_PUMP2, .002f));
    assert(!RulesEngine::isFuelDeliveryCommand(RulesEngine::THROTTLE, 0));
    assert(!RulesEngine::isFuelDeliveryCommand(RulesEngine::FUEL_SOL, .49f));
    assert(RulesEngine::isFuelDeliveryCommand(RulesEngine::FUEL_SOL, .5f));
    assert(!RulesEngine::isFuelDeliveryCommand(RulesEngine::GLOW_PLUG, 1));
    HardwareConfig::hasThrottle = HardwareConfig::hasFuelPump2 = HardwareConfig::hasFuelSol = false;
    assert(!RulesEngine::isFuelDeliveryCommand(RulesEngine::THROTTLE, 1));

    registry.outputCount = 2;
    auto& output = registry.outputs[0];
    output.direction = ChannelRegistry::Output;
    output.driver = ChannelRegistry::Pwm;
    output.pin = 25;
    output.installed = true;
    strcpy(output.id, "independent_output");
    const auto actuator = ChannelRegistry::OUTPUT_ACTUATOR_BASE;
    strcpy(output.purpose, "fuel_pump");
    auto& other = registry.outputs[1];
    other = output;
    other.pin = 26;
    strcpy(other.id, "other_output");
    assert(RulesEngine::isFuelDeliveryCommand(actuator, .2f));
    strcpy(output.purpose, "fuel_shutoff");
    strcpy(other.purpose, "fuel_shutoff");
    output.driver = ChannelRegistry::Relay;
    assert(RulesEngine::isFuelDeliveryCommand(actuator, .2f));
    assert(!RulesEngine::isFuelDeliveryCommand(actuator, 0));
    output.installed = false;
    assert(!RulesEngine::isFuelDeliveryCommand(actuator, 1));
    output.installed = true;
    strcpy(output.purpose, "pilot_fuel");
    assert(!RulesEngine::isFuelDeliveryCommand(actuator, 1));
    output = {};
    other = {};
    registry.outputCount = 0;
    std::cout << "Sequence blockers displace advisories. Startup fuel recognizes fitted metering and shutoff commands.\n";
}

static void testInternalVariables() {
    JsonDocument doc;
    assert(!deserializeJson(doc, R"({"variables":[{"id":"$pressure","name":"Oil target","minimum":1,"maximum":6,"initial":4},{"id":"$switch","name":"Switch","minimum":0,"maximum":1,"initial":0,"reset_modes":13},{"id":"$retain","name":"Retain","minimum":0,"maximum":100,"initial":10,"reset_modes":0}]})"));
    auto& variables = HardwareConfig::variables;
    assert(variables.load(doc["variables"]));
    const auto handle = variables.resolve("$pressure");
    assert(handle == ControlVariables::Base);
    float value = 0;
    assert(RulesEngine::sensorReading(handle,value));
    near(value,4);
    assert(RulesEngine::applyActuatorDemand(handle,.36f));
    assert(RulesEngine::sensorConditionMet(handle,RulesEngine::LT,3));
    near(variables.read(handle),2.8f);
    RulesEngine::releaseOwnedTargets();
    near(variables.read(handle),2.8f);
    JsonDocument saved; variables.save(saved.to<JsonObject>());
    assert(saved["variables"][0]["initial"].as<float>()==4);
    assert(saved["variables"][0]["value"].isNull());
    assert(saved["variables"][0]["reset_modes"].as<uint8_t>() == 2);
    assert(saved["variables"][1]["reset_modes"].as<uint8_t>() == 13);
    assert(saved["variables"][2]["reset_modes"].as<uint8_t>() == 0);
    variables.resetForMode(SysMode::STARTUP);
    near(variables.read(handle),4);
    const auto selector = variables.resolve("$switch");
    assert(variables.writeDemand(selector,.3f));
    near(variables.read(selector),.3f);
    assert(variables.writeDemand(selector,.7f));
    near(variables.read(selector),.7f);
    auto& ed = EngineData::instance();
    const auto priorMode = ed.mode;
    ed.mode = SysMode::RUNNING;
    Config::ruleCount = 1;
    auto& rule = Config::rules[0];
    rule = {};
    rule.enabled = true;
    rule.kind = 0;
    rule.sensor = selector;
    rule.actuator = handle;
    rule.threshold = .5f;
    rule.onValue = .6f; // 4 bar
    rule.offValue = .36f; // 2.8 bar
    rule.modeMask = 1u << uint8_t(SysMode::RUNNING);
    RulesEngine::evaluate();
    near(variables.read(handle),4);
    RulesEngine::releaseOwnedTargets();
    assert(variables.writeDemand(selector,0));
    RulesEngine::evaluate();
    near(variables.read(handle),2.8f);
    RulesEngine::releaseOwnedTargets();
    Config::ruleCount = 0;
    rule = {};
    // Real mode-entry path: defaults preserve startup reset, explicit masks
    // are independent, and a repeated mode tick must not overwrite commands.
    const auto retain = variables.resolve("$retain");
    strcpy(HardwareConfig::idleLinks[2],"$retain");
    near(HardwareConfig::idleTarget(2,12),10);
    assert(variables.writeDemand(retain,.34f));
    near(HardwareConfig::idleTarget(2,12),34);
    HardwareConfig::idleLinks[2][0]=0;
    near(HardwareConfig::idleTarget(2,12),12);
    rule.enabled=true; rule.kind=1; rule.sensor=selector; rule.actuator=handle;
    rule.modeMask=1u<<uint8_t(SysMode::RUNNING);
    rule.inputMin=0;rule.inputMax=1;rule.outputMin=0;rule.outputMax=1;
    rule.bind(Config::Rule::Low,"$retain");
    Config::ruleCount=1;
    RulesEngine::evaluate(); near(variables.read(handle),2.7f);
    RulesEngine::releaseOwnedTargets();
    assert(variables.writeDemand(retain,.6f));
    RulesEngine::evaluate(); near(variables.read(handle),4);
    RulesEngine::releaseOwnedTargets();
    assert(variables.writeDemand(retain,.1f));
    Config::ruleCount=0;rule={};
    auto enter = [&](SysMode mode) { ed.mode = mode; RulesEngine::modeEntered(mode); };
    enter(SysMode::STANDBY);
    assert(variables.writeDemand(handle,.36f));
    assert(variables.writeDemand(selector,1));
    assert(variables.writeDemand(retain,.75f));
    RulesEngine::prepareStart();
    near(variables.read(handle),2.8f); // preparation is not a transition
    enter(SysMode::STARTUP);
    near(variables.read(handle),4);
    near(variables.read(selector),1);
    near(variables.read(retain),75);
    assert(variables.writeDemand(handle,.36f));
    enter(SysMode::STARTUP);
    near(variables.read(handle),2.8f);
    enter(SysMode::RUNNING);
    near(variables.read(handle),2.8f);
    near(variables.read(selector),0);
    assert(variables.writeDemand(selector,1));
    ed.faultLatched = true;
    enter(SysMode::SHUTDOWN);
    near(variables.read(selector),0); // fault-driven shutdown is still a transition
    assert(variables.writeDemand(selector,1));
    enter(SysMode::SHUTDOWN);
    near(variables.read(selector),1);
    enter(SysMode::FAULT);
    near(variables.read(selector),1);
    ed.faultLatched = false;
    enter(SysMode::STANDBY);
    near(variables.read(selector),0);
    near(variables.read(retain),75);
    enter(priorMode);
    RulesEngine::resetLatches();
    variables.resetForMode(SysMode::STARTUP);
    assert(!variables.writeDemand(handle,NAN));
    assert(variables.resolve("pressure")<0);
    doc["variables"][0]["reset_modes"] = 16;
    assert(!variables.load(doc["variables"]));
    doc["variables"][0].remove("reset_modes");
    doc["variables"][0]["maximum"]=0;
    assert(!variables.load(doc["variables"]));
    near(variables.read(handle),4);
    variables.clear();
    assert(!RulesEngine::sensorReading(handle,value));
}
int main() {
    testInternalVariables();
    {
        struct Output : IBlock {
            const char* name() override { return "SetOutput"; }
            BlockResult tick() override { return BlockResult::Complete; }
        } block;
        IBlock* steps[]={&block};
        auto& reg=HardwareConfig::channelRegistry;
        reg.outputCount=1;
        auto& c=reg.outputs[0];
        strcpy(c.id,"lamp"); strcpy(c.name,"Ignition"); c.driver=ChannelRegistry::Relay;
        HardwareConfig::SeqSideAction actions[1][HardwareConfig::MAX_SEQ_SIDE_ACTIONS]={};
        auto& a=actions[0][0]; a.enabled=true; a.actuator=RulesEngine::IGNITER; a.setTarget(c.id);
        SequenceEngine seq;
        auto check=[&](float value,const char* expected){
            a.value=value;seq.startSequence(steps,1,actions);seq.tick();assert(loggedCommand==expected);
        };
        check(1,"Ignition ON");check(0,"Ignition OFF");
        strcpy(c.name,"Fuel Pump");c.driver=ChannelRegistry::Pwm;
        check(.255f,"Fuel Pump 25.5%");
        a.setTarget("@wet_glow_heat");check(1,"Heater ON");
        a.setTarget("@wet_glow_fuel");check(0,"Pilot fuel OFF");
        reg.outputCount=0;c={};
    }
    testSequenceWarnings();
    testOutputCurrentSensor();
    testSpiTemperatureCondition();
    assert(RulesEngine::supportedSensor(RulesEngine::MAVLINK_THROTTLE));
    assert(RulesEngine::supportedSensor(ChannelRegistry::INPUT_SENSOR_BASE));
    assert(!RulesEngine::supportedSensor(29));
    auto& ed=EngineData::instance();
    HardwareConfig::hasThrottle=true;HardwareConfig::hasIdleInput=true;
    HardwareConfig::hasPropPitch=true;HardwareConfig::hasIgniter=true;
    ed.idleInputValid=true;ed.mode=SysMode::STARTUP;
    Config::ruleCount=2;
    auto& startup=rule(0,101,RulesEngine::THROTTLE,ControllerActivation::Sequence,21);
    startup.kind=1;startup.sensor=RulesEngine::IDLE_INPUT;startup.inputMin=0;startup.inputMax=1;
    startup.outputMin=.1f;startup.outputMax=.5f;
    rule(1,102,RulesEngine::THROTTLE,ControllerActivation::Running,24);
    RulesEngine::modeEntered(ed.mode);
    assert(RulesEngine::controllerCommand(101,true));
    ed.idleInputRaw=0;RulesEngine::evaluate();near(ed.throttleDemand,.1f);
    startup.useIdleAsMappingMinimum = true;
    Config::fuelIdleMode = 2; Config::fuelIdleFixedPct = 20;
    RulesEngine::evaluate(); near(ed.throttleDemand,.2f); near(ed.mainFuelMappingMinimum,.2f);
    assert(ed.mainFuelMappingControllerId == 101);
    Config::fuelIdleMode = 4;
    ed.automaticIdleMappingDemand = -1;
    RulesEngine::evaluate(); near(ed.throttleDemand,.1f);
    Config::fuelIdleMode = 1;
    startup.useIdleAsMappingMinimum = false;
    RulesEngine::releaseOwnedTargets();ed.idleInputRaw=2048;RulesEngine::evaluate();near(ed.throttleDemand,.3f);
    RulesEngine::releaseOwnedTargets();ed.idleInputRaw=4095;RulesEngine::evaluate();near(ed.throttleDemand,.5f);
    assert(!RulesEngine::applyActuatorDemand(RulesEngine::THROTTLE,.9f));near(ed.throttleDemand,.5f);
    assert(RulesEngine::controllerCommand(101,false));near(ed.throttleDemand,0);
    assert(RulesEngine::applyActuatorDemand(RulesEngine::THROTTLE,.62f));
    assert(RulesEngine::controllerCommand(101,false));near(ed.throttleDemand,.62f);
    assert(RulesEngine::controllerCommand(101,true));
    ed.mode=SysMode::RUNNING;RulesEngine::modeEntered(ed.mode);
    assert(!RulesEngine::lifecycleActive(0)&&RulesEngine::lifecycleActive(1));
    // Afterburner ignition adds to main fuel; it does not take the output.
    assert(!RulesEngine::sequenceBlockConflict("ABIgnite"));
    assert(RulesEngine::sequenceBlockConflict("FuelPumpIdle"));
    {
        // A throttle-triggered afterburner may light while that controller owns main fuel.
        ABCheckReady ready;
        ready.minN1 = 0; ready.minThrottle = .8f;
        const float fuel = ed.throttleDemand;
        ed.throttleDemand = 0;
        assert(ready.tick() == BlockResult::Complete);
        Config::rules[1].actuator = RulesEngine::AB_PUMP;
        assert(ready.tick() == BlockResult::Abort);
        ed.throttleDemand = .9f;
        assert(ready.tick() == BlockResult::Complete);
        ed.throttleDemand = fuel;
    }
    assert(RulesEngine::sequenceBlockConflict("ABIgnite"));
    Config::rules[1].actuator = RulesEngine::THROTTLE;
    RulesEngine::evaluate();near(ed.throttleDemand,.4f);
    auto& running = Config::rules[1];
    running.kind = 1; running.sensor = RulesEngine::IDLE_INPUT;
    running.inputMin = 0.0f; running.inputMax = 1.0f;
    running.outputMin = .1f; running.outputMax = .8f;
    running.safeDemand = .05f;
    running.useIdleAsMappingMinimum = true;
    Config::fuelIdleMode = 4;
    ed.dynamicIdleFloorDemand = ed.automaticIdleMappingDemand = .2f;
    ed.idleInputRaw = 0; RulesEngine::evaluate(); near(ed.throttleDemand,.2f);
    ed.idleInputRaw = 2048; RulesEngine::evaluate(); near(ed.throttleDemand,.5f);
    ed.dynamicIdleFloorDemand = 0; // Automatic Idle disengaged above its cutoff.
    RulesEngine::evaluate(); near(ed.throttleDemand,.5f);
    ed.automaticIdleMappingDemand = .3f;
    RulesEngine::evaluate(); near(ed.throttleDemand,.55f);
    ed.idleInputRaw = 4095; RulesEngine::evaluate(); near(ed.throttleDemand,.8f);
    ed.automaticIdleMappingDemand = .9f;
    ed.idleInputRaw = 0; RulesEngine::evaluate(); near(ed.throttleDemand,.8f);
    ed.automaticIdleMappingDemand = -1; // Feedback lost. Use the fixed fallback.
    RulesEngine::evaluate(); near(ed.throttleDemand,.1f);
    ed.idleInputValid = false; RulesEngine::evaluate(); near(ed.throttleDemand,.05f);
    assert(ed.mainFuelMappingMinimum < 0);
    ed.idleInputValid = true; ed.idleInputRaw = 4095;
    // Without the idle link, a chosen idle source is still the Running floor.
    running.useIdleAsMappingMinimum = false; ed.idleInputRaw = 0;
    ed.dynamicIdleFloorDemand = .25f; RulesEngine::evaluate(); near(ed.throttleDemand,.25f);
    ed.idleInputRaw = 4095; RulesEngine::evaluate(); near(ed.throttleDemand,.8f);
    ed.idleInputValid = false; RulesEngine::evaluate(); near(ed.throttleDemand,.05f);
    ed.idleInputValid = true; ed.idleInputRaw = 0;
    ed.dynamicIdleFloorDemand = 0; RulesEngine::evaluate(); near(ed.throttleDemand,.1f);
    // A file that only retains the startup idle keeps its fuel map.
    Config::fuelIdleMode = 0; ed.sequencerIdleDemand = .4f;
    const bool idleFitted = HardwareConfig::hasIdleInput, idleAutomatic = HardwareConfig::hasDynamicIdle;
    HardwareConfig::hasIdleInput = HardwareConfig::hasDynamicIdle = false;
    HardwareConfig::hasN1Rpm = ed.n1Healthy = true; ed.n1Rpm = 0; // N1 stands in as the mapped input.
    running.sensor = RulesEngine::N1_RPM;
    RulesEngine::evaluate(); near(ed.throttleDemand,.1f);
    Config::fuelIdleMode = 2; Config::fuelIdleFixedPct = 40;
    RulesEngine::evaluate(); near(ed.throttleDemand,.4f);
    running.sensor = RulesEngine::IDLE_INPUT;
    HardwareConfig::hasIdleInput = idleFitted; HardwareConfig::hasDynamicIdle = idleAutomatic;
    Config::fuelIdleMode = 4; ed.sequencerIdleDemand = 0;
    running.useIdleAsMappingMinimum = true; ed.idleInputRaw = 4095;
    HardwareConfig::hasN1Rpm = ed.n1Healthy = ed.dynamicIdleEnabled = true;
    Config::fuelPumpMinPct = 20;
    DynamicIdle automaticIdle;
    automaticIdle.begin();
    ed.n1Rpm = automaticIdle.targetRpm;
    automaticIdle.tick(); RulesEngine::evaluate(); near(ed.mainFuelMappingMinimum,.2f);
    ed.n1Rpm = automaticIdle.rpmLimit + 1;
    automaticIdle.tick(); RulesEngine::evaluate(); near(ed.mainFuelMappingMinimum,.2f);
    assert(ed.dynamicIdleFloorDemand == 0);
    ed.n1Rpm = automaticIdle.targetRpm;
    automaticIdle.tick(); RulesEngine::evaluate(); near(ed.mainFuelMappingMinimum,.2f);
    ed.n1Healthy = false;
    automaticIdle.tick(); RulesEngine::evaluate(); near(ed.mainFuelMappingMinimum,.1f);
    assert(ed.automaticIdleMappingDemand < 0);
    ed.limpMode = true;
    ed.sequencerIdleDemand = .28f;
    ed.limpOverrideSensor = FeedbackRequirements::N2;
    automaticIdle.tick(); assert(ed.automaticIdleMappingDemand < 0);
    HardwareConfig::hasN2Rpm = HardwareConfig::hasP1 = HardwareConfig::hasP2 = true;
    ed.n2Healthy = ed.p1Healthy = ed.p2Healthy = false;
    const FeedbackRequirements::Sensor channels[] = {
        FeedbackRequirements::N1, FeedbackRequirements::N2,
        FeedbackRequirements::P1, FeedbackRequirements::P2
    };
    for (int source = 0; source < 4; ++source) {
        automaticIdle.source = source;
        ed.limpOverrideSensor = channels[source];
        automaticIdle.tick();
        RulesEngine::evaluate();
        near(ed.mainFuelMappingMinimum,.28f);
    }
    HardwareConfig::hasN2Rpm = HardwareConfig::hasP1 = HardwareConfig::hasP2 = false;
    automaticIdle.source = 0;
    ed.limpOverrideSensor = FeedbackRequirements::N1;
    ed.n1Healthy = true;
    ed.n1SampleMs = millis() - 501;
    automaticIdle.tick(); near(ed.dynamicIdleFloorDemand,.28f);
    ed.n1SampleMs = millis();
    automaticIdle.tick(); near(ed.dynamicIdleFloorDemand,.2f);
    ed.n1Healthy = false;
    ed.sequencerIdleDemand = .6f;
    automaticIdle.tick(); assert(ed.automaticIdleMappingDemand < 0);
    ed.sequencerIdleDemand = 0;
    automaticIdle.tick(); assert(ed.automaticIdleMappingDemand < 0);
    ed.limpOverrideSensor = 0;
    ed.limpMode = false;
    Config::fuelPumpMinPct = 0;
    HardwareConfig::hasN1Rpm = ed.dynamicIdleEnabled = false;
    running.kind = 3; running.safeDemand = 0; running.useIdleAsMappingMinimum = false;
    Config::fuelIdleMode = 1;
    ed.mode=SysMode::SHUTDOWN;RulesEngine::modeEntered(ed.mode);near(ed.throttleDemand,0);
    assert(RulesEngine::applyActuatorDemand(RulesEngine::THROTTLE,.2f));near(ed.throttleDemand,.2f);
    ed.mode=SysMode::STARTUP;RulesEngine::modeEntered(ed.mode);RulesEngine::controllerCommand(101,true);
    RulesEngine::evaluate();RulesEngine::releaseForConfiguration();near(ed.throttleDemand,0);
    startup.enabled=false;RulesEngine::resetLatches();RulesEngine::modeEntered(ed.mode);RulesEngine::evaluate();
    assert(RulesEngine::controllerOwner(RulesEngine::THROTTLE)<0);near(ed.throttleDemand,0);
    startup.enabled=true;RulesEngine::modeEntered(ed.mode);assert(!RulesEngine::lifecycleActive(0));
    RulesEngine::controllerCommand(101,true);ed.mode=SysMode::FAULT;RulesEngine::modeEntered(ed.mode);
    near(ed.throttleDemand,0);assert(!RulesEngine::controllerCommand(101,true));
    Config::ruleCount=3;auto& pitch=rule(2,103,RulesEngine::PROP_PITCH,ControllerActivation::Startup,8);
    pitch.safeDemand=1;pitch.onValue=.3f;
    ed.mode=SysMode::STARTUP;RulesEngine::modeEntered(ed.mode);RulesEngine::evaluate();near(ed.propPitchDemand,.3f);
    ed.mode=SysMode::SHUTDOWN;RulesEngine::modeEntered(ed.mode);near(ed.propPitchDemand,1);
    Config::ruleCount=4;rule(3,104,RulesEngine::IGNITER,ControllerActivation::Startup,8).onValue=0;
    ed.mode=SysMode::STARTUP;RulesEngine::modeEntered(ed.mode);RulesEngine::evaluate();assert(!ed.igniterOn);
    assert(!RulesEngine::applyActuatorDemand(RulesEngine::IGNITER,1));
    RulesEngine::applyProtectedActuatorDemand(RulesEngine::IGNITER,1);assert(ed.igniterOn);
    RulesEngine::evaluate();assert(ed.igniterOn);
    RulesEngine::releaseOwnedTargets();RulesEngine::evaluate();assert(!ed.igniterOn);
    assert(RulesEngine::controllerCommand(101,true));
    WriteBlock write;IBlock* blocks[]={&write};SequenceEngine sequence;
    sequence.setCallbacks(nullptr,nullptr,sequenceFault);
    sequence.startSequence(blocks,1);
    assert(sequenceFaults==1&&!write.entered&&!sequence.isRunning());
    RulesEngine::controllerCommand(101,false);
    sequence.startSequence(blocks,1);sequence.tick();assert(write.entered);near(ed.throttleDemand,.25f);
    RulesEngine::controllerCommand(101,true);
    ProtectedCut cut;IBlock* protective[]={&cut};sequence.startSequence(protective,1);
    assert(cut.entered&&sequenceFaults==1);near(ed.throttleDemand,0);
    sequence.tick();
    ed.faultShutdownActive=true;RulesEngine::modeEntered(ed.mode);
    assert(!RulesEngine::lifecycleActive(0)&&!RulesEngine::controllerCommand(101,true));
    ed.faultShutdownActive=false;ed.mode=SysMode::STANDBY;RulesEngine::modeEntered(ed.mode);
    char display[40];strlcpy(Config::rules[0].name,"Main fuel <pot>",sizeof(Config::rules[0].name));
    RulesEngine::blockDisplayName("ControllerOn_101",display,sizeof(display));assert(!strcmp(display,"On: Main fuel <pot>"));
    RulesEngine::blockDisplayName("ImmediateCut",display,sizeof(display));assert(!strcmp(display,"ImmediateCut"));
    RulesEngine::releaseForConfiguration();Config::ruleCount=2;
    HardwareConfig::hasStarter=true;HardwareConfig::hasStarterEn=true;
    rule(0,201,RulesEngine::STARTER,ControllerActivation::Sequence,24);
    rule(1,202,RulesEngine::STARTER_ENABLE,ControllerActivation::Sequence,24);
    assert(RulesEngine::controllerCommand(201,true));
    assert(!RulesEngine::controllerCommand(202,true));
    assert(!RulesEngine::applyActuatorDemand(RulesEngine::STARTER_ENABLE,0));
    RulesEngine::controllerCommand(201,false); // Not a selected stop: inert.
    assert(RulesEngine::lifecycleActive(0));
    RulesEngine::releaseForConfiguration();
    ed.controllerInhibitMask=1;
    RulesEngine::prepareStart();
    assert(!RulesEngine::lifecycleActive(0));
    DisabledControllerStep skipped;IBlock* disabledSteps[]={&skipped};
    HardwareConfig::SeqSideAction actions[1][HardwareConfig::MAX_SEQ_SIDE_ACTIONS]={};
    actions[0][0].enabled=true;actions[0][0].actuator=RulesEngine::THROTTLE;actions[0][0].value=.9f;
    ed.throttleDemand=.17f;sequence.startSequence(disabledSteps,1,actions,actions);sequence.tick();
    assert(!sequence.isRunning()&&!skipped.entered&&!skipped.ticked&&!skipped.exited);
    near(ed.throttleDemand,.17f);
    assert(RulesEngine::controllerCommand(201,true)); // inhibited blocks are inert
    assert(!RulesEngine::lifecycleActive(0));
    assert(RulesEngine::controllerCommand(65535,true)); // removed controller is inert
    assert(RulesEngine::controllerCommand(202,true)); // unrelated controller still usable
    RulesEngine::evaluate();
    assert(!RulesEngine::lifecycleActive(0)&&RulesEngine::lifecycleActive(1));
    assert(Config::rules[0].enabled); // never persistently disabled
    ed.controllerInhibitMask=0;RulesEngine::prepareStart();
    RulesEngine::controllerCommand(202,false);RulesEngine::releaseForConfiguration();
    assert(RulesEngine::controllerCommand(201,true)); // repaired next run can engage
    RulesEngine::releaseForConfiguration();
    Config::ruleCount=1;rule(0,301,RulesEngine::STARTER,ControllerActivation::Standby,1);
    ed.controllerInhibitMask=1;ed.mode=SysMode::SHUTDOWN;RulesEngine::modeEntered(ed.mode);
    ed.mode=SysMode::STANDBY;RulesEngine::modeEntered(ed.mode);
    assert(!RulesEngine::lifecycleActive(0)); // bad Standby links cannot energize an output and block START
    ed.controllerInhibitMask=0;RulesEngine::prepareStart();
    assert(RulesEngine::controllerCommand(301,true));assert(!RulesEngine::lifecycleActive(0));
    RulesEngine::releaseForConfiguration();
    // Safety requests are independent actions, including simultaneous activation.
    ed.controllerInhibitMask=0;ed.faultShutdownActive=false;
    RulesEngine::releaseForConfiguration();Config::ruleCount=2;
    rule(0,401,RulesEngine::REQUEST_FAULT,ControllerActivation::Running,24);
    rule(1,402,RulesEngine::REQUEST_FAULT,ControllerActivation::Running,24);
    ed.mode=SysMode::STARTUP;RulesEngine::modeEntered(ed.mode);
    ed.mode=SysMode::RUNNING;RulesEngine::modeEntered(ed.mode);
    assert(RulesEngine::lifecycleActive(0)&&RulesEngine::lifecycleActive(1));
    assert(!(RulesEngine::controllerTarget(0)==RulesEngine::controllerTarget(1)));
    registry.inputCount=2;
    for(int i=0;i<2;++i){
        auto& input=registry.inputs[i];input={};input.installed=true;
        input.direction=ChannelRegistry::Input;input.driver=ChannelRegistry::Digital;input.pin=32+i;
        auto& r=Config::rules[i];r.kind=0;r.sensor=ChannelRegistry::INPUT_SENSOR_BASE+i;r.op=RulesEngine::GT;
        r.threshold=.5f;r.hysteresis=0;r.onValue=1;r.offValue=0;
        snprintf(r.name,sizeof(r.name),"Oil pressure %d",i+1);
        ed.registryInputHealthy[i]=true;ed.registryInputValue[i]=0;
    }
    RulesEngine::begin(nullptr,requestFault);
    RulesEngine::evaluate();assert(faultRequests==0);
    ed.registryInputValue[1]=1;RulesEngine::evaluate();
    assert(faultRequests==1&&strstr(ed.faultDescription,"Oil pressure 2"));
    ed.registryInputValue[1]=0;ed.registryInputValue[0]=1;RulesEngine::evaluate();
    assert(faultRequests==2&&strstr(ed.faultDescription,"Oil pressure 1"));
    Config::rules[0].op=RulesEngine::LT;ed.registryInputValue[0]=1;
    RulesEngine::evaluate();assert(faultRequests==2);
    ed.registryInputValue[0]=0;RulesEngine::evaluate();assert(faultRequests==3);
    RulesEngine::releaseForConfiguration();
    Config::ruleCount=1;Config::rules[0].op=RulesEngine::GT;Config::rules[0].confirmMs=100;
    ed.mode=SysMode::STARTUP;RulesEngine::modeEntered(ed.mode);
    ed.mode=SysMode::RUNNING;RulesEngine::modeEntered(ed.mode);
    fakeMillisClock()=100;ed.registryInputValue[0]=1;RulesEngine::evaluate();assert(faultRequests==3);
    fakeMillisClock()=199;RulesEngine::evaluate();assert(faultRequests==3);
    fakeMillisClock()=200;RulesEngine::evaluate();assert(faultRequests==4);
    fakeMillisClock()=210;ed.registryInputValue[0]=0;RulesEngine::evaluate();
    fakeMillisClock()=220;ed.registryInputValue[0]=1;RulesEngine::evaluate();
    fakeMillisClock()=270;ed.registryInputHealthy[0]=false;RulesEngine::evaluate();
    fakeMillisClock()=280;ed.registryInputHealthy[0]=true;RulesEngine::evaluate();assert(faultRequests==4);
    fakeMillisClock()=379;RulesEngine::evaluate();assert(faultRequests==4);
    fakeMillisClock()=380;RulesEngine::evaluate();assert(faultRequests==5);
    ed.mode=SysMode::SHUTDOWN;RulesEngine::modeEntered(ed.mode);
    ed.mode=SysMode::STARTUP;RulesEngine::modeEntered(ed.mode);
    ed.mode=SysMode::RUNNING;RulesEngine::modeEntered(ed.mode);
    fakeMillisClock()=400;RulesEngine::evaluate();assert(faultRequests==5);
    fakeMillisClock()=499;RulesEngine::evaluate();assert(faultRequests==5);
    fakeMillisClock()=500;RulesEngine::evaluate();assert(faultRequests==6);
    RulesEngine::releaseForConfiguration();
    // A selected virtual throttle uses exactly the same mapping and loss output.
    Config::ruleCount=1;auto& remote=Config::rules[0];remote={};remote.enabled=true;
    remote.kind=1;remote.sensor=RulesEngine::MAVLINK_THROTTLE;remote.actuator=RulesEngine::THROTTLE;
    remote.modeMask=4;remote.inputMin=0;remote.inputMax=1;remote.outputMin=.1f;remote.outputMax=.8f;remote.offValue=.05f;
    ed.mode=SysMode::RUNNING;ed.faultLatched=false;ed.faultShutdownActive=false;
    ed.mavlinkThrottleValid=true;ed.mavlinkThrottleDemand=.5f;
    RulesEngine::begin(nullptr,requestFault);RulesEngine::evaluate();near(ed.throttleDemand,.45f);
    ed.mavlinkThrottleValid=false;RulesEngine::releaseOwnedTargets();RulesEngine::evaluate();near(ed.throttleDemand,.05f);
    RulesEngine::releaseOwnedTargets(false);
    near(ed.throttleDemand,0.0f);
    RulesEngine::releaseForConfiguration();
    auto& governor = Config::rules[0]; governor = {};
    governor.enabled = true; governor.kind = 2; governor.modeMask = 7;
    governor.actuator = RulesEngine::PROP_PITCH; governor.sensor = RulesEngine::N2_RPM;
    governor.targetSourceType = 2; governor.targetSensor = RulesEngine::MAVLINK_THROTTLE;
    governor.targetInputMax = 1; governor.targetLow = 30000; governor.targetHigh = 60000;
    governor.outputMax = 1; governor.responseGain = .00001f; governor.offValue = .04f;
    governor.useIdleRpmAsTargetMinimum = true;
    Config::fuelIdleMode = 4; Config::idleSource = 1; Config::idleTargetRpm = 40000;
    HardwareConfig::hasDynamicIdle = HardwareConfig::hasN2Rpm = ed.n2Healthy = ed.mavlinkThrottleValid = true;
    ed.n2Rpm = 30000;
    auto testGovernor = [&](float lever, float expected) {
        RulesEngine::releaseForConfiguration();
        ed.propPitchDemand = 0;
        ed.mavlinkThrottleDemand = lever;
        RulesEngine::evaluate();
        near(ed.propPitchDemand, expected);
    };
    testGovernor(0, .1f); testGovernor(.5f, .2f); testGovernor(1, .3f);
    Config::idleTargetRpm = 45000; testGovernor(0, .15f); testGovernor(1, .3f);
    Config::idleTargetRpm = 70000; testGovernor(0, .3f);
    Config::idleTargetRpm = 40000;
    Config::idleSource = 0; testGovernor(0, 0); // N1 idle target does not feed the N2 governor.
    Config::idleSource = 1; ed.mode = SysMode::STARTUP; testGovernor(0, .1f);
    ed.mode = SysMode::RUNNING; ed.mavlinkThrottleValid = false; testGovernor(0, .04f);
    RulesEngine::releaseForConfiguration();
    Config::fuelIdleMode = 1;
    HardwareConfig::hasDynamicIdle = HardwareConfig::hasN2Rpm = ed.n2Healthy = false;
    std::cout<<"Production RulesEngine: continuous pot tracking, ownership, event handover, safe shutdown, inactive no-op, disable/re-enable, fault, servo park and protective ignition passed.\n";
    testAfterburnerConfirmation();
    testStarterSpinHandoff();
    class FinalCheckExit : public IBlock {
    public:
        const char* name() override { return "SafetyHold"; }
        BlockResult tick() override { return BlockResult::Complete; }
        void onExit() override { EngineData::instance().starterDemand = 0; }
    } finalCheck;
    Config::ruleCount = 0;
    ed.mode = SysMode::STARTUP;
    ed.starterDemand = 0;
    HardwareConfig::hasStarter = true;
    RulesEngine::modeEntered(ed.mode);
    HardwareConfig::SeqSideAction starterRamp[1][HardwareConfig::MAX_SEQ_SIDE_ACTIONS] = {};
    starterRamp[0][0].enabled = true;
    starterRamp[0][0].actuator = RulesEngine::STARTER;
    starterRamp[0][0].value = 1;
    starterRamp[0][0].transitionMs = 5000;
    IBlock* finalChecks[] = {&finalCheck};
    fakeMillisClock() = 100;
    sequence.startSequence(finalChecks, 1, starterRamp);
    fakeMillisClock() = 1000;
    sequence.tick();
    fakeMillisClock() = 2000;
    sequence.tick();
    near(ed.starterDemand, 0);
}
