#pragma once
#include <ArduinoJson.h>
#include "ChannelRegistry.h"

// Single values that may change while the engine runs, sent as the "live"
// section of a settings patch:
//   rules        [{controller_id, <numbers>}]  controller numbers
//   oil_loops    [{id, <numbers>}]             oil pressure target and response
//   calibration  {id, direction, <values>}     a sensor nothing else depends on
// Sources, outputs, methods, operating states and limits never change here.
namespace LiveValues {
    // Returns why the values cannot change now, or nullptr. With commit, a
    // completely accepted set is copied to the active configuration (Core 1).
    const char* apply(JsonObjectConst live, bool commit);
    // Copies the controller numbers into the stored settings document.
    bool mergeRules(JsonDocument& settings, JsonObjectConst live);
    // Why this channel cannot be calibrated while the engine runs, or nullptr.
    const char* calibrationBlocked(const ChannelRegistry::Channel& channel);
}
