// Values that may change while the engine runs: accepted numbers reach only the
// named controller, oil loop or sensor, and nothing the control depends on.
#include <algorithm>
#include <cassert>
#include <cmath>
#include <iostream>
class Print;
#include <freertos/FreeRTOS.h>
using std::max;
using std::min;
#include "../../src/system/LiveValues.cpp"

EngineData& EngineData::instance() { static EngineData ed; return ed; }
#if defined(OT_PLATFORM_ESP32S3)
ChannelRegistry HardwareConfig::channelRegistry;
#else
static ChannelRegistry storage;
ChannelRegistry& HardwareConfig::channelRegistry = storage;
#endif
Config::Rule Config::rules[Config::MAX_RULES] = {};
int Config::ruleCount = 0;
HardwareConfig::OilLoopDef HardwareConfig::oilLoops[HardwareConfig::MAX_OIL_LOOPS];
uint8_t HardwareConfig::oilLoopCount = 0;
HardwareConfig::CustomBlockDef HardwareConfig::customBlocks[HardwareConfig::MAX_CUSTOM_BLOCKS];
int HardwareConfig::customBlockCount = 0;
bool HardwareConfig::hasTorque = true, HardwareConfig::hasP1 = false, HardwareConfig::hasP2 = false;
bool HardwareConfig::hasDynamicIdle = false, HardwareConfig::safetyFuelPressLow = false;
int Config::idleSource = 0;
#define PROTECTION(name, hard, soft, trip, limit) \
    bool Config::pullback##name##Enabled = false, Config::trip##Enabled = false; \
    float Config::pullback##name##hard = 0, Config::pullback##name##soft = 0, Config::limit = 0;
PROTECTION(P1, Hard, Soft, p1Trip, p1TripLimit)
PROTECTION(P2, Hard, Soft, p2Trip, p2TripLimit)
PROTECTION(Torque, Hard, Soft, torqueTrip, torqueTripLimit)
static bool near(float a, float b) { return fabsf(a - b) < 1e-5f; }
static int saves = 0;
void Config::requestSave(bool hardware) { saves += hardware; }

static const char* run(const char* json, bool commit = true) {
    JsonDocument doc;
    assert(!deserializeJson(doc, json));
    return LiveValues::apply(doc.as<JsonObjectConst>(), commit);
}

int main() {
    auto& registry = HardwareConfig::channelRegistry;
    auto& ed = EngineData::instance();
    ed.mode = SysMode::RUNNING;

    // Controllers
    Config::ruleCount = 3;
    auto& fuel = Config::rules[0];
    fuel.controllerId = 7; fuel.enabled = true; fuel.kind = 1; fuel.actuator = RulesEngine::THROTTLE;
    fuel.sensor = RulesEngine::THROTTLE_INPUT;
    fuel.inputMin = 0; fuel.inputMax = 1; fuel.outputMin = .2f; fuel.outputMax = .8f;
    auto& fan = Config::rules[1];
    fan.controllerId = 8; fan.enabled = true; fan.kind = 0; fan.threshold = 60; fan.sensor = RulesEngine::OIL_TEMP;
    auto& stop = Config::rules[2];
    stop.controllerId = 9; stop.enabled = true; stop.actuator = RulesEngine::REQUEST_SHUTDOWN; stop.threshold = 100;
    strcpy(fuel.targetId, "main_fuel"); strcpy(fan.targetId, "fan");

    assert(!run(R"({"rules":[{"controller_id":7,"output_max":0.9},{"controller_id":8,"threshold":70,"confirm_ms":250}]})", false));
    assert(near(fuel.outputMax, .8f) && fan.threshold == 60);          // a check changes nothing
    assert(!run(R"({"rules":[{"controller_id":7,"output_max":0.9},{"controller_id":8,"threshold":70,"confirm_ms":250}]})"));
    assert(near(fuel.outputMax, .9f) && fuel.outputMin == .2f && fan.threshold == 70 && fan.confirmMs == 250);
    assert(run(R"({"rules":[{"controller_id":7,"output_max":0.1}]})"));                           // swapped ends
    assert(run(R"({"rules":[{"controller_id":8,"threshold":75},{"controller_id":7,"input_max":0}]})"));
    assert(near(fuel.outputMax, .9f) && fuel.inputMax == 1 && fan.threshold == 70);   // all or nothing
    assert(run(R"({"rules":[{"controller_id":9,"threshold":500}]})") && stop.threshold == 100);   // stops the engine
    for (const char* structural : {"source", "target", "kind", "enabled", "mode_mask", "op", "threshold_variable"}) {
        const std::string patch = std::string(R"({"rules":[{"controller_id":8,")") + structural + R"(":1}]})";
        assert(run(patch.c_str()));
    }
    assert(run(R"({"rules":[{"controller_id":99,"threshold":1}]})") && run(R"({"rules":[{"threshold":1}]})"));
    assert(run(R"({"rules":[{"controller_id":8,"threshold":"70"}]})") && run(R"({"other":[]})"));
    ed.mode = SysMode::STANDBY;                                    // the complete check of the settings decides there
    assert(!run(R"({"rules":[{"controller_id":9,"threshold":110}]})") && stop.threshold == 110);
    ed.mode = SysMode::RUNNING;

    // Stored settings: only the named numbers, and never a controller that moved.
    JsonDocument settings, patch;
    deserializeJson(settings, R"({"rules":[{"target":"main_fuel","output_max":0.8,"name":"Fuel"},{"controller_id":8,"target":"fan","threshold":60}]})");
    deserializeJson(patch, R"({"rules":[{"controller_id":7,"output_max":0.9},{"controller_id":8,"threshold":70}]})");
    assert(LiveValues::mergeRules(settings, patch.as<JsonObjectConst>()));
    assert(near(settings["rules"][0]["output_max"], .9f) && settings["rules"][0]["name"] == "Fuel" && settings["rules"][1]["threshold"] == 70);
    settings["rules"][1]["target"] = "pump";
    assert(!LiveValues::mergeRules(settings, patch.as<JsonObjectConst>()));

    // Oil pressure target
    HardwareConfig::oilLoopCount = 1;
    auto& oil = HardwareConfig::oilLoops[0];
    strcpy(oil.id, "oil1"); oil.enabled = true;                    // low-pressure limit 1.0 bar
    assert(!run(R"({"oil_loops":[{"id":"oil1","target_bar":3.2,"deadband_bar":0.1,"response_gain":2.5}]})"));
    assert(oil.targetCentiBar == 320 && oil.deadbandCentiBar == 10 && oil.adjustScaleCenti == 250 && saves == 1);
    assert(run(R"({"oil_loops":[{"id":"oil1","target_bar":0.9}]})") && oil.targetCentiBar == 320);
    assert(run(R"({"oil_loops":[{"id":"oil1","low_pressure_bar":0}]})") && run(R"({"oil_loops":[{"id":"oil1","target_bar":21}]})"));
    assert(run(R"({"oil_loops":[{"id":"oil2","target_bar":3}]})") && saves == 1);

    // Calibration
    auto add = [&](const char* id, const char* purpose, const char* role) -> ChannelRegistry::Channel& {
        auto& c = registry.inputs[registry.inputCount++];
        c.direction = ChannelRegistry::Input; c.driver = ChannelRegistry::Analog; c.pin = 4; c.maxValue = 4095;
        strcpy(c.id, id); strcpy(c.purpose, purpose); strcpy(c.role, role);
        return c;
    };
    auto& torque = add("torque_main", "torque", "torque");
    add("oil_main", "oil_pressure", "pressure");
    add("n1_main", "n1_speed", "speed");
    add("operator_throttle", "throttle", "operator");
    auto& extra = add("extra", "general_pressure", "pressure");
    assert(!run(R"({"calibration":{"id":"torque_main","analog_mv_per_unit":20,"analog_zero_mv":300,
        "calibration_points":[{"raw":400,"value":0},{"raw":2000,"value":50}]}})"));
    assert(torque.analogMvPerUnit == 20 && torque.calibrationPointCount == 2 && torque.calibrationRaw[1] == 2000 && saves == 2);
    for (const char* used : {"oil_main", "n1_main", "operator_throttle"}) {
        const std::string change = std::string(R"({"calibration":{"id":")") + used + R"(","analog_zero_mv":1}})";
        assert(run(change.c_str()));
    }
    assert(run(R"({"calibration":{"id":"torque_main","pin":5}})") && run(R"({"calibration":{"id":"torque_main","min":5}})"));
    assert(run(R"({"calibration":{"id":"torque_main","analog_mv_per_unit":0}})"));
    assert(run(R"({"calibration":{"id":"torque_main","calibration_points":[{"raw":5000,"value":1}]}})"));
    assert(torque.analogMvPerUnit == 20 && torque.pin == 4 && saves == 2);
    Config::torqueTripEnabled = true; Config::torqueTripLimit = 90;             // now a shutdown limit reads it
    assert(LiveValues::calibrationBlocked(torque) && run(R"({"calibration":{"id":"torque_main","analog_zero_mv":1}})"));
    Config::torqueTripEnabled = false;
    fan.sensor = RulesEngine::TORQUE;                                           // or a controller
    assert(LiveValues::calibrationBlocked(torque));
    fan.enabled = false;
    assert(!LiveValues::calibrationBlocked(torque) && !LiveValues::calibrationBlocked(extra));
    fuel.kind = 2; fuel.targetSourceType = 2; fuel.targetSensor = ChannelRegistry::INPUT_SENSOR_BASE + 4;
    assert(LiveValues::calibrationBlocked(extra));
    fuel.targetSourceType = 0;
    HardwareConfig::customBlockCount = 1;                                       // or a sequence step
    auto& block = HardwareConfig::customBlocks[0];
    block.enabled = true; block.type = 1; block.sensor = ChannelRegistry::INPUT_SENSOR_BASE + 4;
    assert(LiveValues::calibrationBlocked(extra));
    block.enabled = false;

    registry.outputCount = 1;
    auto& valve = registry.outputs[0];
    valve.direction = ChannelRegistry::Output; valve.driver = ChannelRegistry::Pwm; valve.pin = 6; valve.maxValue = 1;
    strcpy(valve.id, "fan"); strcpy(valve.purpose, "cooling_fan"); strcpy(valve.role, "fan");
    valve.hasCurrent = true; valve.currentPin = 7; valve.currentMaxAmps = 0; valve.currentTripDelayMs = 500;
    assert(!run(R"({"calibration":{"id":"fan","direction":"output","current_mv_a":66,"current_zero_v":1.6}})"));
    assert(valve.currentMvPerA == 66 && saves == 3);
    valve.currentMaxAmps = 12;
    assert(run(R"({"calibration":{"id":"fan","direction":"output","current_mv_a":50}})") && valve.currentMvPerA == 66);

    std::cout << "Live value behavior tests passed\n";
}
