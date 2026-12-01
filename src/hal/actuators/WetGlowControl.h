#pragma once
#include <stdint.h>
#include <string.h>

namespace WetGlowControl {
    // GLOW_TEST iParam: preserve 0 as the original combined test.
    enum Selection : uint8_t { Combined = 0, HeaterOnly = 1, FuelOnly = 2 };
    enum SequenceMode : uint8_t { Automatic = 0, Separate = 1, SeparateFuelOn = 2, RestartAutomatic = 3 };

    inline Selection component(const char* target) {
        if (strcmp(target, "@wet_glow_heat") == 0) return HeaterOnly;
        if (strcmp(target, "@wet_glow_fuel") == 0) return FuelOnly;
        return Combined;
    }

    inline bool separate(uint8_t mode) {
        return mode == Separate || mode == SeparateFuelOn;
    }

    inline float fuelDemand(uint8_t selection, bool heaterOn, float demand,
                            uint32_t now, uint32_t delayMs,
                            bool& active, uint32_t& since) {
        if (selection != Combined || !heaterOn) {
            active = false;
            since = 0;
            return selection == FuelOnly ? demand : 0.0f;
        }
        if (!active) { active = true; since = now; }
        return uint32_t(now - since) >= delayMs ? demand : 0.0f;
    }

    inline float sequenceFuelDemand(uint8_t mode, bool heaterOn, float demand,
                                    uint32_t now, uint32_t delayMs, bool& active, uint32_t& since) {
        if (mode == RestartAutomatic) active = false;
        const Selection selection = mode == SeparateFuelOn ? FuelOnly : mode == Separate ? HeaterOnly : Combined;
        return fuelDemand(selection, heaterOn, demand, now, delayMs, active, since);
    }
}
