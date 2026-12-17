#pragma once
#include "../EngineData.h"
#include <stdio.h>   // snprintf
#include <string.h>  // strncpy

// ── Sequence block result ─────────────────────────────────────
enum class BlockResult {
    Running,    // still executing — call tick() next loop
    Complete,   // done cleanly — advance to next block
    TimeoutContinue, // optional condition timed out; log explicitly and continue
    Abort,      // abort startup, including shutdown after ignition or heat
    WaitAbort, WaitFault, // same routes with a captured wait diagnostic
    Fault       // trigger full shutdown sequence
};

// ── Block interface ───────────────────────────────────────────
// Every startup and shutdown block implements this.
// onEnter() / onExit() are optional; tick() is mandatory.
// SequenceEngine calls these — blocks never call each other.
class IBlock {
public:
    static void setAfterburnerContext(bool afterburner) { _afterburnerContext = afterburner; }
    virtual ~IBlock() = default;
    virtual const char* name()      = 0;
    virtual void        onEnter()   {}
    virtual BlockResult tick()      = 0;
    virtual void        onExit()    {}
    virtual int8_t outputTarget() const { return -1; }
    virtual bool controllerConflict() const { return false; }

protected:
    static void describeMissingSignal(unsigned long timeoutMs, unsigned long elapsed) {
        char text[72];
        snprintf(text, sizeof(text), "Signal unavailable - timeout in %lu s",
                 elapsed >= timeoutMs ? 0UL : 1UL + (timeoutMs - elapsed - 1UL) / 1000UL);
        setWaitReason(text);
    }

    static void setWaitReason(const char* reason) {
        auto& ed = EngineData::instance();
        char* target = _afterburnerContext ? ed.abSeqWaitReason : ed.seqWaitReason;
        const size_t size = _afterburnerContext ? sizeof(ed.abSeqWaitReason) : sizeof(ed.seqWaitReason);
        strncpy(target, reason, size - 1);
        target[size - 1] = '\0';
    }
    static void describeCooling(float target, unsigned long timeout, bool inclusive) {
        char text[76];
        snprintf(text, sizeof(text), "EGT %s %.1f C | Timeout %.2f s",
                 inclusive ? "<=" : "<", target, timeout / 1000.0);
        setWaitReason(text);
    }

    static void describeDelay(unsigned long ms) {
        char text[40];
        snprintf(text, sizeof(text), "%.9g s delay", ms / 1000.0);
        setWaitReason(text);
    }

    static void clearWaitReason() {
        auto& ed = EngineData::instance();
        (_afterburnerContext ? ed.abSeqWaitReason : ed.seqWaitReason)[0] = '\0';
    }

    static inline bool _afterburnerContext = false;
};
