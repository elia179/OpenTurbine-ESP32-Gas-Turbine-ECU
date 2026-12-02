#pragma once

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
}
