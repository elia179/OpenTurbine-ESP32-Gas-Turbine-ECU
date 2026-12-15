#pragma once

#include <Arduino.h>
#include "PcbPowerStage.h"

// Core 1 exclusively owns the temporary physical PWM override. Ordinary
// output writers keep their cached demand while the saved duty is held here.
namespace ServoCalibrationPulse {
    inline int8_t pin = -1;
    inline uint16_t previousDuty = 0;

    inline void stop() {
        if (pin < 0) return;
        ledcWrite(pin, PcbPowerStage::active() && !PcbPowerStage::ready() ? 0 : previousDuty);
        pin = -1;
    }
}
