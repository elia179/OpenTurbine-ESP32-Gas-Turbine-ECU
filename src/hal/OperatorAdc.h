#pragma once
#include <stdint.h>

namespace AnalogReading {
inline float smooth(float sample, float previous, bool wasHealthy, float alpha) {
    return wasHealthy ? previous + alpha * (sample - previous) : sample;
}
}

namespace OperatorAdc {
// Calibration insets the command range by 2%/1%. Those are command deadbands,
// not wiring faults: allow 5% beyond the calibrated range, as the legacy path
// does. Uncommissioned inputs still reject a short-to-high throttle.
inline bool healthy(int raw, float low, float high) {
    if (low <= 0.0f && high >= 4095.0f) return raw >= 0 && raw <= 4085;
    float margin = (high - low) / 20.0f;
    if (margin < 8.0f) margin = 8.0f;
    return raw >= 0 && raw <= 4095 && raw >= low - margin && raw <= high + margin;
}

// Match the short response of the dedicated ADC input's rolling average.
// Only continue from healthy history, and let a minimum command through immediately.
inline float position(float sample, float previous, bool wasHealthy) {
    return AnalogReading::smooth(sample, previous, wasHealthy && sample > 0.0f, 0.4f);
}

// A single rejected sample must not dip the fuel. Keep the last good position
// (its sample time is lastGoodMs) until the signal has been bad for 100 ms.
inline bool keepLast(bool wasHealthy, uint32_t now, uint32_t lastGoodMs) {
    return wasHealthy && now - lastGoodMs < 100U;
}

// Keeps an accepted request through a single bad sample near the end of the
// range. A signal that stays bad ends it after 100 ms.
struct RequestHold {
    uint32_t validMs = 0;
    bool update(bool valid, bool accepted, uint32_t now) {
        if (valid) validMs = now;
        return !valid && accepted && now - validMs < 100U;
    }
};
}
