#pragma once
#include "IBlock.h"
#include "SequenceIgnition.h"
#include "../../hal/actuators/WetGlowControl.h"
#include "../EngineData.h"
#include "../../system/FlightRecorder.h"
#include "../../system/HardwareConfig.h"
#include "../../system/RulesEngine.h"
#include <stddef.h>
#include <stdio.h>   // snprintf

// ============================================================
//  SequenceEngine — runs an ordered array of IBlock*
//
//  One active sequence at a time (startup OR shutdown).
//  Called by Hardware::tick() via SequenceEngine::tick().
//
//  On each tick():
//    1. Call activeBlock->tick()
//    2. Route result: Complete → next, Abort → standby, Fault → shutdown
//    3. Call onExit() / onEnter() at transitions
//
//  No dynamic allocation — sequences are compiled-in pointer arrays.
// ============================================================

class SequenceEngine {
public:
    using ResultFn  = void(*)(const char* blockName, BlockResult result);
    using DoneFn    = ResultFn;   // called when sequence finishes normally
    using AbortFn   = ResultFn;   // called on BlockResult::Abort
    using FaultFn   = ResultFn;   // called on BlockResult::Fault

    void setCallbacks(DoneFn done, AbortFn abort, FaultFn fault) {
        _done  = done;
        _abort = abort;
        _fault = fault;
    }
    void setAfterburnerContext(bool afterburner) { _afterburner = afterburner; }

    void startSequence(IBlock** blocks, size_t count,
                       const HardwareConfig::SeqSideAction (*enterActions)[HardwareConfig::MAX_SEQ_SIDE_ACTIONS] = nullptr,
                       const HardwareConfig::SeqSideAction (*exitActions)[HardwareConfig::MAX_SEQ_SIDE_ACTIONS] = nullptr) {
        // If a sequence is already running, exit the current block cleanly so its
        // onExit() cleanup runs (e.g. ABIgnite restores pre-torch throttle).
        // Without this, interrupting mid-sequence (e.g. fault during AB ignition)
        // leaves actuators in whatever state the block had set them.
        // Replacement is ECU-owned cleanup. User success/timeout exit actions
        // must not run for a forced replacement.
        const uint32_t operation = ++_generation;
        _cancelStarterTransition();
        if (_running && _blocks && _idx < _count) {
            IBlock::setAfterburnerContext(_afterburner);
            if (!RulesEngine::inactiveControllerBlock(_blocks[_idx]->name())) _blocks[_idx]->onExit();
            if (_generation != operation) return;
        }
        _blocks  = blocks;
        _count   = count;
        _idx     = 0;
        _enterActions = enterActions;
        _exitActions  = exitActions;
        _running = count > 0;
        auto& ed = EngineData::instance();
        if (_afterburner) {
            ed.abSeqBlockTotal = (uint8_t)count; ed.abSeqBlockIdx = 0;
            ed.abSeqLastResult[0] = '\0';
            ed.abSeqFaultBlock[0] = '\0';
        } else {
            ed.seqBlockTotal = (uint8_t)count; ed.seqBlockIdx = 0;
            ed.seqLastResult[0] = '\0';
            ed.seqFaultBlock[0] = '\0';
        }
        if (_running) _enter(0);
    }

    void stopSequence() {
        const uint32_t operation = ++_generation;
        _cancelStarterTransition();
        if (_running && _idx < _count) {
            IBlock::setAfterburnerContext(_afterburner);
            if (!RulesEngine::inactiveControllerBlock(_blocks[_idx]->name())) _blocks[_idx]->onExit();
            if (_generation != operation) return;
        }
        _running = false;
        _blocks  = nullptr;
        _count   = 0;
        _idx     = 0;
        _enterActions = nullptr;
        _exitActions  = nullptr;
        auto& ed = EngineData::instance();
        if (_afterburner) {
            ed.abCurrentBlock[0] = '\0'; ed.abSeqBlockTotal = 0; ed.abSeqBlockIdx = 0;
            strncpy(ed.abSeqLastResult, "stopped", sizeof(ed.abSeqLastResult)-1);
            ed.abSeqLastResult[sizeof(ed.abSeqLastResult)-1] = '\0';
        } else {
            ed.currentBlock[0] = '\0'; ed.seqBlockTotal = 0; ed.seqBlockIdx = 0;
            strncpy(ed.seqLastResult, "stopped", sizeof(ed.seqLastResult)-1);
            ed.seqLastResult[sizeof(ed.seqLastResult)-1] = '\0';
        }
    }

    void tick() {
        _updateStarterTransition();
        if (!_running || !_blocks || _idx >= _count) return;
        const uint32_t operation = _generation;

        IBlock::setAfterburnerContext(_afterburner);
        if (_controllerConflict(_idx)) { _ownershipFault(); return; }
        BlockResult r = RulesEngine::inactiveControllerBlock(_blocks[_idx]->name()) ? BlockResult::Complete : _blocks[_idx]->tick();
        if (_generation != operation) return;

        switch (r) {
            case BlockResult::Running:
                break;

            case BlockResult::Complete:
            case BlockResult::TimeoutContinue:
                {
                const bool acceptedTimeout = r == BlockResult::TimeoutContinue;
                const char* completedBlock = _blocks[_idx]->name();
                FlightRecorder::logBlockExit(_blocks[_idx]->name(), acceptedTimeout ? "timeout_continue" : "ok");
                if (!RulesEngine::inactiveControllerBlock(_blocks[_idx]->name())) _blocks[_idx]->onExit();
                if (_starterTransitionActive && Config::safetyHoldTurnOffStarter &&
                    strcmp(completedBlock, "SafetyHold") == 0) _cancelStarterTransition();
                if (_generation != operation) return;
                _applyActions(_exitActions, _idx);
                if (_generation != operation) return;
                _idx++;
                if (_idx >= _count) {
                    _running = false;
                    _recordResult(acceptedTimeout ? "timeout_continue" : "complete");
                    if (_done) _done(completedBlock, r);
                } else {
                    _enter(_idx);
                }
                break;
                }

            case BlockResult::WaitAbort:
            case BlockResult::Abort:
                // In bench mode: treat abort as Complete so the full sequence still runs.
                // Real engines need the abort path; bench tests just need to step through.
                if (EngineData::instance().benchMode) {
                    FlightRecorder::logBlockExit(_blocks[_idx]->name(), "bench_mode_skip");
                    if (!RulesEngine::inactiveControllerBlock(_blocks[_idx]->name())) _blocks[_idx]->onExit();
                    _applyActions(_exitActions, _idx);
                    if (_generation != operation) return;
                    _idx++;
                    if (_idx >= _count) { _running = false; _recordResult("complete"); if (_done) _done(_blocks[_idx - 1]->name(), BlockResult::Complete); }
                    else { _enter(_idx); }
                    break;
                }
                FlightRecorder::logBlockExit(_blocks[_idx]->name(), r == BlockResult::WaitAbort ? "wait_abort" : "abort",
                    _afterburner ? EngineData::instance().abSeqWaitReason : EngineData::instance().seqWaitReason);
                _cancelStarterTransition();
                if (!RulesEngine::inactiveControllerBlock(_blocks[_idx]->name())) _blocks[_idx]->onExit();
                if (_generation != operation) return;
                _running = false;
                _recordResult("abort");
                if (_abort) _abort(_blocks[_idx]->name(), r);
                break;

            case BlockResult::WaitFault:
            case BlockResult::Fault:
                // Same: bench mode converts fault to Continue rather than shutdown.
                if (EngineData::instance().benchMode) {
                    FlightRecorder::logBlockExit(_blocks[_idx]->name(), "bench_mode_skip");
                    if (!RulesEngine::inactiveControllerBlock(_blocks[_idx]->name())) _blocks[_idx]->onExit();
                    _applyActions(_exitActions, _idx);
                    if (_generation != operation) return;
                    _idx++;
                    if (_idx >= _count) { _running = false; _recordResult("complete"); if (_done) _done(_blocks[_idx - 1]->name(), BlockResult::Complete); }
                    else { _enter(_idx); }
                    break;
                }
                FlightRecorder::logBlockExit(_blocks[_idx]->name(), r == BlockResult::WaitFault ? "wait_fault" : "fault",
                    _afterburner ? EngineData::instance().abSeqWaitReason : EngineData::instance().seqWaitReason);
                _cancelStarterTransition();
                _recordFaultBlock(_blocks[_idx]->name());
                if (!RulesEngine::inactiveControllerBlock(_blocks[_idx]->name())) _blocks[_idx]->onExit();
                if (_generation != operation) return;
                _running = false;
                _recordResult("fault");
                if (_fault) _fault(_blocks[_idx]->name(), r);
                break;
        }
    }

    bool isRunning()         const { return _running; }
    int  currentBlockIndex() const { return (int)_idx; }
    const char* currentBlockName() const {
        if (_running && _blocks && _idx < _count) return _blocks[_idx]->name();
        return "IDLE";
    }

private:
    IBlock**  _blocks  = nullptr;
    size_t    _count   = 0;
    size_t    _idx     = 0;
    const HardwareConfig::SeqSideAction (*_enterActions)[HardwareConfig::MAX_SEQ_SIDE_ACTIONS] = nullptr;
    const HardwareConfig::SeqSideAction (*_exitActions)[HardwareConfig::MAX_SEQ_SIDE_ACTIONS] = nullptr;
    bool      _running = false;
    bool      _afterburner = false;
    uint32_t  _generation = 0;
    DoneFn    _done    = nullptr;
    AbortFn   _abort   = nullptr;
    FaultFn   _fault   = nullptr;
    bool      _starterTransitionActive = false;
    float     _starterTransitionFrom = 0.0f;
    float     _starterTransitionTo = 0.0f;
    uint32_t  _starterTransitionStartedMs = 0;
    uint32_t  _starterTransitionDurationMs = 0;

    bool _controllerConflict(size_t i) const {
        if (RulesEngine::inactiveControllerBlock(_blocks[i]->name())) return false;
        const auto* block = _blocks[i];
        const char* name = _blocks[i]->name();
        if (!strcmp(name,"ImmediateCut") || !strcmp(name,"FinalStop") ||
            !strcmp(name,"CooldownSpin") || !strcmp(name,"RPMDrop")) return false;
        const int8_t target = block->outputTarget();
        return block->controllerConflict() || (target >= 0
            ? RulesEngine::controllerOwner((uint8_t)target) >= 0
            : RulesEngine::sequenceBlockConflict(name));
    }

    void _ownershipFault() {
        const char* name = _blocks[_idx]->name();
        ++_generation; // Fault callbacks must invalidate the interrupted operation.
        _cancelStarterTransition();
        _running = false;
        _recordFaultBlock(name);
        _recordResult("controller conflict");
        if (_fault) _fault(name, BlockResult::Fault);
    }

    void _enter(size_t i) {
        if (_controllerConflict(i)) { _ownershipFault(); return; }
        const uint32_t operation = _generation;
        const char* bname = _blocks[i]->name();
        char display[40];RulesEngine::blockDisplayName(bname,display,sizeof(display));
        auto& ed = EngineData::instance();
        // Update last-event for dashboard display
        snprintf(ed.lastEvent, sizeof(ed.lastEvent), "Seq: %s", display);
        // Update sequence progress fields for web UI
        char* current = _afterburner ? ed.abCurrentBlock : ed.currentBlock;
        const size_t currentSize = _afterburner ? sizeof(ed.abCurrentBlock) : sizeof(ed.currentBlock);
        // Hardware checks the active key for ImmediateCut. Never let a custom label impersonate it.
        const char* active = strncmp(bname, "custom_", 7) == 0 ? bname : display;
        strncpy(current, active, currentSize - 1); current[currentSize - 1] = '\0';
        if (_afterburner) {
            ed.abSeqBlockIdx = (uint8_t)i;
        } else {
            ed.seqBlockIdx = (uint8_t)i;
            ed.seqStepStartedMs = millis();
        }
        // SetOutput stores its primary command in the first entry slot.
        // Keep the execution key intact. Only the recorded label changes.
        const char* command = nullptr;
        if (_enterActions && !strcmp(bname, "SetOutput") && _enterActions[i][0].enabled) {
            const auto& a = _enterActions[i][0];
            const auto* c = HardwareConfig::channelRegistry.find(a.targetId(), ChannelRegistry::Output);
            const auto part = WetGlowControl::component(a.targetId());
            const char* label = c && c->name[0] ? c->name :
                part == WetGlowControl::HeaterOnly ? "Heater" :
                part == WetGlowControl::FuelOnly ? "Pilot fuel" : a.targetId();
            if (const auto* variable = HardwareConfig::variables.definition(a.actuator)) {
                snprintf(display, sizeof(display), "%s %.5g", variable->name,
                         variable->minimum + a.command() * (variable->maximum - variable->minimum));
                command = display;
            } else if (*label) {
                if (c && ChannelRegistry::driverIsProportionalOutput(c->driver))
                    snprintf(display, sizeof(display), "%s %.4g%%", label, a.command() * 100.0);
                else
                    snprintf(display, sizeof(display), "%s %s", label, RelayDemand::requested(a.command()) ? "ON" : "OFF");
                command = display;
            }
        }
        FlightRecorder::logBlockEnter(bname, command);
        IBlock::setAfterburnerContext(_afterburner);
        if (prepareParameters && i<HardwareConfig::MAX_SEQ_BLOCKS) {
            using H=HardwareConfig;
            const auto* slots = _enterActions==H::startupEnterActions ? H::startupWaitInputs :
                _enterActions==H::shutdownEnterActions ? H::shutdownWaitInputs :
                _enterActions==H::abEnterActions ? H::abWaitInputs :
                _enterActions==H::abShutEnterActions ? H::abShutWaitInputs : nullptr;
            if (slots) prepareParameters(_blocks[i],slots[i]);
        }
        if (!RulesEngine::inactiveControllerBlock(bname)) _blocks[i]->onEnter();
        if (_generation != operation || !_running) return;
        _applyActions(_enterActions, i);
        if (_generation != operation || !_running) return;
        // A configurable side action must never be able to re-energize a
        // combustion or starter output in the hard-cut shutdown block.
        if (strcmp(bname, "ImmediateCut") == 0) {
            _cancelStarterTransition();
            if (!RulesEngine::inactiveControllerBlock(bname)) _blocks[i]->onEnter();
        }
    }

    void _recordResult(const char* result) {
        auto& ed = EngineData::instance();
        char* target = _afterburner ? ed.abSeqLastResult : ed.seqLastResult;
        const size_t size = _afterburner ? sizeof(ed.abSeqLastResult) : sizeof(ed.seqLastResult);
        strncpy(target, result, size - 1); target[size - 1] = '\0';
        if (_afterburner) ed.abCurrentBlock[0] = '\0';
        else ed.currentBlock[0] = '\0';
    }

    void _recordFaultBlock(const char* blockName) {
        auto& ed = EngineData::instance();
        char* target = _afterburner ? ed.abSeqFaultBlock : ed.seqFaultBlock;
        const size_t size = _afterburner ? sizeof(ed.abSeqFaultBlock) : sizeof(ed.seqFaultBlock);
        RulesEngine::blockDisplayName(blockName ? blockName : "UNKNOWN", target, size);
    }

public:
    using EntryParameters = void (*)(IBlock*,const HardwareConfig::SeqWaitInput&);
    inline static EntryParameters prepareParameters = nullptr;
private:
    void _applyActions(const HardwareConfig::SeqSideAction (*actions)[HardwareConfig::MAX_SEQ_SIDE_ACTIONS], size_t i) {
        if (RulesEngine::inactiveControllerBlock(_blocks[i]->name())) return;
        if (!actions || i >= HardwareConfig::MAX_SEQ_BLOCKS) return;
        for (int j = 0; j < HardwareConfig::MAX_SEQ_SIDE_ACTIONS; j++) {
            const auto& a = actions[i][j];
            if (!a.enabled) continue;
            if (RulesEngine::controllerOwner(a.actuator) >= 0) { _ownershipFault(); return; }
            const auto ramp = a.rampSource ? uint16_t(lroundf(HardwareConfig::variables.bounded(
                ControlVariables::handle(a.rampSource),a.transitionMs/1000.f,0,60)*1000)) : a.transitionMs;
            if (a.actuator == RulesEngine::STARTER && ramp > 0) {
                auto& ed = EngineData::instance();
                _starterTransitionFrom = constrain(ed.starterDemand, 0.0f, 1.0f);
                _starterTransitionTo = constrain(a.command(), 0.0f, 1.0f);
                _starterTransitionStartedMs = millis();
                _starterTransitionDurationMs = ramp;
                _starterTransitionActive = true;
                _updateStarterTransition();
            } else {
                if (a.actuator == RulesEngine::STARTER) _cancelStarterTransition();
                applySequenceActuatorDemand(a.targetId(), a.actuator, a.command());
            }
        }
    }

    void _cancelStarterTransition() {
        _starterTransitionActive = false;
        _starterTransitionDurationMs = 0;
    }

    void _updateStarterTransition() {
        if (!_starterTransitionActive || _starterTransitionDurationMs == 0) return;
        const uint32_t elapsed = millis() - _starterTransitionStartedMs;
        if (elapsed >= _starterTransitionDurationMs) {
            RulesEngine::applyActuatorDemand(RulesEngine::STARTER, _starterTransitionTo);
            _cancelStarterTransition();
            return;
        }
        const float fraction = (float)elapsed / (float)_starterTransitionDurationMs;
        const float demand = _starterTransitionFrom +
                             (_starterTransitionTo - _starterTransitionFrom) * fraction;
        RulesEngine::applyActuatorDemand(RulesEngine::STARTER, demand);
    }
};
