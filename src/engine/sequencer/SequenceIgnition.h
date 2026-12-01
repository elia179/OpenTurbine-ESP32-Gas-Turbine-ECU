#pragma once

#include "../EngineData.h"
#include "../../system/HardwareConfig.h"
#include "../../system/RulesEngine.h"
#include "../../hal/actuators/WetGlowControl.h"

inline void setSequenceIgnitionTracked(int8_t outputIndex, bool active) {
    if (outputIndex < 0 || outputIndex >= ChannelRegistry::MAX_OUTPUT_CHANNELS) return;
    auto& ed = EngineData::instance();
    const uint16_t bit = (uint16_t)1U << outputIndex;
    if (active) ed.sequenceIgnitionMask |= bit;
    else ed.sequenceIgnitionMask &= (uint16_t)~bit;
}

inline void trackStartupIgnitionDemand(const char* targetId, uint8_t actuator, float demand) {
    if (EngineData::instance().mode != SysMode::STARTUP) return;
    const auto& registry = HardwareConfig::channelRegistry;
    for (uint8_t i = 0; i < registry.outputCount; ++i) {
        const auto& output = registry.outputs[i];
        if (strcmp(output.purpose, "igniter") && strcmp(output.purpose, "ab_igniter") &&
            strcmp(output.purpose, "glow_plug")) continue;
        if (targetId[0] ? strcmp(targetId, output.id) != 0 :
            HardwareConfig::outputActuatorForId(output.id) != actuator) continue;
        setSequenceIgnitionTracked(i, demand > 0.0f);
        return;
    }
}

inline void clearWetGlowSequenceComponents() {
    auto& ed = EngineData::instance();
    if (!WetGlowControl::separate(ed.wetGlowSequenceMode)) return;
    ed.glowPlugDemand = 0.0f;
    ed.wetGlowSequenceMode = WetGlowControl::Automatic;
}

inline void clearSequenceIgnitionOutputs() {
    auto& ed = EngineData::instance();
    clearWetGlowSequenceComponents();
    const uint16_t mask = ed.sequenceIgnitionMask;
    ed.sequenceIgnitionMask = 0;
    for (uint8_t i = 0; i < HardwareConfig::channelRegistry.outputCount && i < 16; ++i) {
        if (!(mask & ((uint16_t)1U << i))) continue;
        const auto& output = HardwareConfig::channelRegistry.outputs[i];
        // A core-owned registry channel is refreshed from its legacy demand
        // field at the actuator boundary. Clear that field with the exact
        // tracked device so it cannot reassert on the following tick.
        if (HardwareConfig::channelRegistry.ownsCoreOutput(output)) {
            if (!strcmp(output.purpose, "igniter")) ed.igniterOn = false;
            else if (!strcmp(output.purpose, "ab_igniter")) ed.igniter2On = false;
            else if (!strcmp(output.purpose, "glow_plug")) ed.glowPlugDemand = 0.0f;
        }
        const int8_t actuator = HardwareConfig::outputActuatorForId(output.id);
        if (actuator >= 0) RulesEngine::applyActuatorDemand((uint8_t)actuator, 0.0f);
    }
}

inline void applySequenceActuatorDemand(const char* target, uint8_t actuator, float demand) {
    const auto component = WetGlowControl::component(target);
    if (component == WetGlowControl::Combined) {
        if (RulesEngine::applyActuatorDemand(actuator, demand))
            trackStartupIgnitionDemand(target, actuator, demand);
        return;
    }
    if (actuator != RulesEngine::GLOW_PLUG || !HardwareConfig::hasGlowPlug ||
        HardwareConfig::glowPlugType != 2 || HardwareConfig::wetGlowFuelPin < 0) return;
    auto& ed = EngineData::instance();
    const auto mode = ed.wetGlowSequenceMode;
    const float heat = component == WetGlowControl::HeaterOnly ? demand : float(ed.glowPlugDemand);
    if (!RulesEngine::applyActuatorDemand(actuator, heat)) return;
    const bool fuel = component == WetGlowControl::FuelOnly ? demand > 0.0f : mode == WetGlowControl::SeparateFuelOn;
    ed.wetGlowSequenceMode = fuel ? WetGlowControl::SeparateFuelOn : WetGlowControl::Separate;
    trackStartupIgnitionDemand("", actuator, fuel ? 1.0f : heat);
}
