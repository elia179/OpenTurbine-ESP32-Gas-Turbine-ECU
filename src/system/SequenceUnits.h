#pragma once
#include "HardwareConfig.h"

inline bool customSensorUsesPercent(uint8_t sensor) {
    if (sensor == 17 || sensor == 18 || sensor == 24 || sensor == 28) return true;
    if (!ChannelRegistry::isInputSensor(sensor)) return false;
    const auto& registry = HardwareConfig::channelRegistry;
    const uint8_t index = ChannelRegistry::inputIndexFromSensor(sensor);
    return index < registry.inputCount && !strcmp(registry.inputs[index].role, "operator");
}

inline float customThresholdToStored(uint8_t sensor, float value) {
    // A threshold relative to block entry can be a negative change.
    return customSensorUsesPercent(sensor) ? value / 100.0f : value;
}

inline float customThresholdToDisplay(uint8_t sensor, float value) {
    return customSensorUsesPercent(sensor) ? value * 100.0f : value;
}
