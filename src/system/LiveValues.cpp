#include "LiveValues.h"
#include "Config.h"
#include "FeedbackRequirements.h"
#include "HardwareConfig.h"
#include "RuleFields.h"
#include "RulesEngine.h"
#include <math.h>

namespace {

constexpr const char* INVALID = "A value was not accepted. Reload the page and try again.";

Config::Rule* findRule(uint16_t id) {
    for (int i = 0; id && i < Config::ruleCount; ++i)
        if (Config::rules[i].controllerId == id) return &Config::rules[i];
    return nullptr;
}

// Swapped ends would turn the response of a controller around.
bool reversed(float oldLow, float oldHigh, float low, float high) {
    return oldLow != oldHigh && (oldLow < oldHigh ? high <= low : high >= low);
}

const char* applyRule(JsonObjectConst change, bool commit) {
    Config::Rule* active = findRule(change["controller_id"] | uint16_t(0));
    if (!active) return INVALID;
    const bool running = EngineData::instance().mode == SysMode::RUNNING;
    if (running && (active->actuator == RulesEngine::REQUEST_SHUTDOWN || active->actuator == RulesEngine::REQUEST_FAULT))
        return "A controller that stops the engine cannot change while the engine runs.";
    Config::Rule next = *active;
    for (JsonPairConst value : change) {
        const char* key = value.key().c_str();
        if (!strcmp(key, "controller_id")) continue;
        if (!strcmp(key, "confirm_ms")) {
            if (!value.value().is<uint16_t>()) return INVALID;
            next.confirmMs = value.value().as<uint16_t>();
            continue;
        }
        const RuleFields::Field* match = nullptr;
        for (const auto& field : RuleFields::floats)
            if (!strcmp(key, field.key)) match = &field;
        if (!match || !value.value().is<float>()) return INVALID;
        next.*(match->member) = value.value().as<float>();
    }
    if (running && (reversed(active->inputMin, active->inputMax, next.inputMin, next.inputMax) ||
        reversed(active->targetInputMin, active->targetInputMax, next.targetInputMin, next.targetInputMax) ||
        reversed(active->targetLow, active->targetHigh, next.targetLow, next.targetHigh) ||
        reversed(active->outputMin, active->outputMax, next.outputMin, next.outputMax)))
        return "The low and high ends of a controller cannot swap while the engine runs.";
    if (commit) *active = next;
    return nullptr;
}

const char* applyOilLoop(JsonObjectConst change, bool commit) {
    using Loop = HardwareConfig::OilLoopDef;
    static constexpr struct { const char* key; uint16_t Loop::*member; float maximum; } fields[] = {
        {"target_bar", &Loop::targetCentiBar, 20.0f}, {"target_high_bar", &Loop::targetHighCentiBar, 20.0f},
        {"deadband_bar", &Loop::deadbandCentiBar, 5.0f}, {"response_gain", &Loop::adjustScaleCenti, 100.0f},
    };
    const char* id = change["id"] | "";
    for (uint8_t i = 0; i < HardwareConfig::oilLoopCount; ++i) {
        Loop& active = HardwareConfig::oilLoops[i];
        if (!id[0] || strcmp(active.id, id)) continue;
        Loop next = active;
        for (JsonPairConst value : change) {
            if (!strcmp(value.key().c_str(), "id")) continue;
            const float number = value.value() | -1.0f;
            bool known = false;
            for (const auto& field : fields) {
                if (strcmp(value.key().c_str(), field.key) || !(number >= 0.0f && number <= field.maximum)) continue;
                next.*(field.member) = lroundf(number * 100.0f);
                known = true;
            }
            if (!known) return INVALID;
        }
        if (next.lowPressureResponse != HardwareConfig::OilFaultDisabled &&
            (next.targetCentiBar <= next.lowPressureCentiBar ||
             (next.targetSource && next.targetHighCentiBar <= next.lowPressureCentiBar)))
            return "The oil pressure target must stay above the low-pressure limit.";
        if (commit) {
            active = next;
            Config::requestSave(true);
        }
        return nullptr;
    }
    return INVALID;
}

const char* applyCalibration(JsonObjectConst change, bool commit) {
    using Channel = ChannelRegistry::Channel;
    static constexpr struct { const char* key; float Channel::*member; bool output; } fields[] = {
        {"analog_zero_mv", &Channel::analogZeroMv, false}, {"analog_mv_per_unit", &Channel::analogMvPerUnit, false},
        {"pulses_per_unit", &Channel::pulsesPerUnit, false}, {"loadcell_n_per_count", &Channel::loadCellNPerCount, false},
        {"lever_arm_m", &Channel::leverArmM, false}, {"hx711_scale", &Channel::hx711Scale, false},
        {"phase_zero_deg", &Channel::phaseZeroDeg, false}, {"phase_deg_per_nm", &Channel::phaseDegPerNm, false},
        {"current_zero_v", &Channel::currentZeroV, true}, {"current_mv_a", &Channel::currentMvPerA, true},
    };
    const bool output = !strcmp(change["direction"] | "", "output");
    const Channel* found = HardwareConfig::channelRegistry.find(change["id"] | "",
        output ? ChannelRegistry::Output : ChannelRegistry::Input);
    if (!found) return INVALID;
    if (const char* blocked = LiveValues::calibrationBlocked(*found)) return blocked;
    Channel next = *found;
    for (JsonPairConst value : change) {
        const char* key = value.key().c_str();
        const JsonVariantConst number = value.value();
        if (!strcmp(key, "id") || !strcmp(key, "direction")) continue;
        if (!output && (!strcmp(key, "hx711_zero") || !strcmp(key, "loadcell_zero"))) {
            if (!number.is<int32_t>()) return INVALID;
            (key[0] == 'h' ? next.hx711Zero : next.loadCellZero) = number.as<int32_t>();
            continue;
        }
        if (!output && !strcmp(key, "calibration_points")) {
            const JsonArrayConst points = number.as<JsonArrayConst>();
            if (points.isNull() || points.size() > PiecewiseCalibration::MAX_POINTS) return INVALID;
            next.calibrationPointCount = 0;
            for (JsonObjectConst point : points) {
                const int raw = point["raw"] | -1;
                if (raw < 0 || raw > 4095 || !point["value"].is<float>()) return INVALID;
                next.calibrationRaw[next.calibrationPointCount] = raw;
                next.calibrationValue[next.calibrationPointCount++] = point["value"];
            }
            continue;
        }
        bool known = false;
        for (const auto& field : fields) {
            if (field.output != output || strcmp(key, field.key) || !number.is<float>()) continue;
            next.*(field.member) = number.as<float>();
            known = isfinite(next.*(field.member));
        }
        if (!known) return INVALID;
    }
    if (!ChannelRegistry::calibrationValid(next)) return INVALID;
    if (commit) {
        const_cast<Channel&>(*found) = next;
        Config::requestSave(true);
    }
    return nullptr;
}

const char* walk(JsonObjectConst live, bool commit) {
    for (JsonPairConst section : live) {
        const char* name = section.key().c_str();
        const JsonVariantConst value = section.value();
        const bool calibration = !strcmp(name, "calibration"), rules = !strcmp(name, "rules");
        if (calibration) {
            if (const char* refused = applyCalibration(value.as<JsonObjectConst>(), commit)) return refused;
            continue;
        }
        if ((!rules && strcmp(name, "oil_loops")) || !value.is<JsonArrayConst>()) return INVALID;
        for (JsonObjectConst change : value.as<JsonArrayConst>())
            if (const char* refused = rules ? applyRule(change, commit) : applyOilLoop(change, commit)) return refused;
    }
    return nullptr;
}

} // namespace

const char* LiveValues::apply(JsonObjectConst live, bool commit) {
    const char* refused = walk(live, false);
    return !refused && commit ? walk(live, true) : refused;
}

bool LiveValues::mergeRules(JsonDocument& settings, JsonObjectConst live) {
    for (JsonObjectConst change : live["rules"].as<JsonArrayConst>()) {
        const uint16_t id = change["controller_id"] | uint16_t(0);
        const Config::Rule* active = findRule(id);
        if (!active) return false;
        // Older files have no controller IDs, but the stored order is the active order.
        JsonObject rule = settings["rules"][active - Config::rules];
        if (rule.isNull() || strcmp(rule["target"] | "", active->targetId) != 0 ||
            (rule["controller_id"] | id) != id) return false;
        for (JsonPairConst value : change)
            if (strcmp(value.key().c_str(), "controller_id")) rule[value.key()] = value.value();
    }
    return true;
}

const char* LiveValues::calibrationBlocked(const ChannelRegistry::Channel& c) {
    static constexpr const char* USED =
        "The engine control uses this sensor. Stop the engine to calibrate it.";
    const auto& registry = HardwareConfig::channelRegistry;
    uint8_t handle, legacy = 255;
    if (c.direction == ChannelRegistry::Output) {
        // Current measurements of igniters, glow plugs and core pumps take part in their control.
        if (!c.hasCurrent || c.currentMaxAmps > 0.0f || registry.ownsCoreOutput(c) ||
            strstr(c.purpose, "igniter") || !strcmp(c.purpose, "glow_plug")) return USED;
        handle = ChannelRegistry::OUTPUT_ACTUATOR_BASE + (&c - registry.outputs);
    } else {
        static constexpr struct { const char* purpose; uint8_t sensor; } sensors[] = {
            {"thrust", RulesEngine::THRUST}, {"torque", RulesEngine::TORQUE}, {"fuel_flow", RulesEngine::FUEL_FLOW},
            {"fuel_pressure", RulesEngine::FUEL_PRESS}, {"p1_pressure", RulesEngine::P1}, {"p2_pressure", RulesEngine::P2},
        };
        bool open = !strncmp(c.purpose, "general_", 8);
        for (const auto& sensor : sensors)
            if (!strcmp(c.purpose, sensor.purpose)) { open = true; legacy = sensor.sensor; }
        if (!open || (legacy == RulesEngine::TORQUE && FeedbackRequirements::torqueForProtectionOrControl()) ||
            (legacy == RulesEngine::P1 && FeedbackRequirements::p1ForProtectionOrControl()) ||
            (legacy == RulesEngine::P2 && FeedbackRequirements::p2ForProtectionOrControl()) ||
            (legacy == RulesEngine::FUEL_PRESS && HardwareConfig::safetyFuelPressLow)) return USED;
        handle = ChannelRegistry::INPUT_SENSOR_BASE + (&c - registry.inputs);
    }
    const auto uses = [&](uint8_t sensor) { return sensor == handle || (legacy != 255 && sensor == legacy); };
    for (int i = 0; i < Config::ruleCount; ++i) {
        const auto& rule = Config::rules[i];
        if (rule.enabled && ((rule.kind != 3 && uses(rule.sensor)) ||
            (rule.kind == 2 && rule.targetSourceType && uses(rule.targetSensor)))) return USED;
    }
    for (int i = 0; i < HardwareConfig::customBlockCount; ++i) {
        const auto& block = HardwareConfig::customBlocks[i];
        if (block.enabled && block.type && uses(block.sensor)) return USED;
    }
    return nullptr;
}
