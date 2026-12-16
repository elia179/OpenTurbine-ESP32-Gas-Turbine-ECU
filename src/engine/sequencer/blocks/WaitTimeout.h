#pragma once
#include "../IBlock.h"
#include "../../../system/HardwareConfig.h"

// Confirmation blocks are shared between placements. Only the current
// startup slot can opt into a different timeout outcome.
inline BlockResult startupWaitTimeout(const char* block, const char* reason,
                                      unsigned long ms, bool optionalInput = false) {
    auto& ed = EngineData::instance();
    const auto i = ed.seqBlockIdx;
    if (ed.mode != SysMode::STARTUP || i >= HardwareConfig::startupSeqLen ||
        strcmp(block, HardwareConfig::startupSeq[i])) return BlockResult::Abort;
    const auto action = HardwareConfig::startupWaitInputs[i].timeoutAction;
    if (optionalInput && action == 2) return BlockResult::TimeoutContinue;
    const bool fault = action == 1;
    snprintf(ed.faultDescription, sizeof(ed.faultDescription), "%s: %s\n%s after %.7g s.",
             fault ? "STARTUP_WAIT_FAULT" : "STARTUP_ABORT", block, reason, ms / 1000.0);
    return fault ? BlockResult::WaitFault : BlockResult::WaitAbort;
}
