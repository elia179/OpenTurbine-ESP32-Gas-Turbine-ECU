#pragma once
#include "../IBlock.h"
#include "../../EngineData.h"
#include "../../../system/Config.h"
#include "../../../system/FeedbackRequirements.h"
#include <Arduino.h>

// Hold until the selected engine temperature falls below the threshold.
// Device-targeted blocks formerly colocated here are now built by main.cpp.
class WaitTOTCool : public IBlock {
public:
    float         targetTot = 150.0f;
    unsigned long timeoutMs = 120000;

    const char* name() override { return "WaitTOTCool"; }

    void onEnter() override {
        _entryMs = millis();
        _lostFeedback = false;
        describeCooling(targetTot, timeoutMs, true);
    }

    BlockResult tick() override {
        auto& ed = EngineData::instance();

        if (!Config::primaryEgtHealthy(ed)) {
            _lostFeedback = true;
            setWaitReason("Selected EGT feedback unavailable");
            if ((millis() - _entryMs) > timeoutMs)
                return ed.mode == SysMode::STARTUP ? BlockResult::Abort : BlockResult::TimeoutContinue;
            return BlockResult::Running;
        }
        if (_lostFeedback) {
            _lostFeedback = false;
            describeCooling(targetTot, timeoutMs, true);
        }
        if (Config::primaryEgtC(ed) <= targetTot) return BlockResult::Complete;
        if ((millis() - _entryMs) > timeoutMs)
            return ed.mode == SysMode::STARTUP ? BlockResult::Abort : BlockResult::TimeoutContinue;
        return BlockResult::Running;
    }

    void onExit() override { clearWaitReason(); }

private:
    bool _lostFeedback = false;
    unsigned long _entryMs = 0;
};
