#pragma once
#include "../IBlock.h"
#include <Arduino.h>
#include "../../../system/HardwareConfig.h"

// General-purpose time delay between any two sequence steps.
// Each placed block receives its own dwellMs from the stored sequence slot.
// No actuator changes — just waits.
class TimedDelay : public IBlock {
public:
    unsigned long dwellMs : 24;
    unsigned long source : 8;
    TimedDelay():dwellMs(1000),source(0) {}

    const char* name() override { return "TimedDelay"; }

    void onEnter() override {
        _entryMs = millis();
        _duration = source ? lroundf(1000 * HardwareConfig::variables.bounded(
            ControlVariables::handle(source),dwellMs/1000.f,.1f,60)) : dwellMs;
        describeDelay(_duration);
    }

    BlockResult tick() override {
        if ((millis() - _entryMs) >= _duration) return BlockResult::Complete;
        return BlockResult::Running;
    }

    void onExit() override { clearWaitReason(); }

private:
    unsigned long _duration = 0;
    unsigned long _entryMs = 0;
};
