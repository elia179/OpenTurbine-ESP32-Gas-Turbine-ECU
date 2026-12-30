#include "../../src/system/CommandQueue.h"
#include "../../src/system/ConfigApplyGate.h"
#include <cassert>
#include <cstring>
#include <iostream>
#include <vector>

static std::vector<OTCommand> handled;
static void capture(const OTPacket& packet) { handled.push_back(packet.cmd); }
static std::vector<int> repeats;
static void captureRepeat(const OTPacket& packet) { repeats.push_back(packet.iParam); }
static void refill(const OTPacket& packet) {
    capture(packet);
    assert(CommandQueue::push(packet));
}

int main() {
    assert(CommandQueue::begin());

    // Emergency STOP discards every older energizing request and is first.
    assert(CommandQueue::push({OTCommand::START}));
    assert(CommandQueue::push({OTCommand::FUEL_PRIME}));
    assert(CommandQueue::pushEmergencyStop({OTCommand::STOP}));
    CommandQueue::drain(capture);
    assert(handled.size() == 1 && handled[0] == OTCommand::STOP);

    // A STOP handler is also a barrier against work queued behind it.
    handled.clear();
    assert(CommandQueue::push({OTCommand::STOP}));
    assert(CommandQueue::push({OTCommand::START}));
    CommandQueue::drain(capture);
    assert(handled.size() == 1 && handled[0] == OTCommand::STOP);

    // AB_STOP uses the same cancellation contract; old AB_FIRE cannot survive.
    handled.clear();
    assert(CommandQueue::push({OTCommand::AB_FIRE}));
    assert(CommandQueue::pushEmergencyFront({OTCommand::AB_STOP}));
    CommandQueue::drain(capture);
    assert(handled.size() == 1 && handled[0] == OTCommand::AB_STOP);

    // Cancelling afterburner work cannot erase an already accepted engine STOP.
    handled.clear();
    assert(CommandQueue::pushEmergencyStop({OTCommand::STOP}));
    assert(CommandQueue::pushEmergencyFront({OTCommand::AB_STOP}));
    CommandQueue::drain(capture);
    assert(handled.size() == 1 && handled[0] == OTCommand::STOP);

    // Stop still preempts ordinary work when a producer keeps the FIFO busy.
    handled.clear();
    assert(CommandQueue::push({OTCommand::RESET_PEAKS}));
    CommandQueue::drain(refill);
    assert(handled.size() == CommandQueue::QUEUE_DEPTH);
    assert(CommandQueue::pushEmergencyStop({OTCommand::STOP}));
    CommandQueue::drain(capture);
    assert(handled.size() == CommandQueue::QUEUE_DEPTH + 1 && handled.back() == OTCommand::STOP);

    // An automatic repeat stops the engine, but never hides a pressed STOP.
    assert(CommandQueue::pushEmergencyStop({OTCommand::STOP, 0.0f, 1}));
    CommandQueue::drain(captureRepeat);
    assert(CommandQueue::pushEmergencyStop({OTCommand::STOP}));
    assert(CommandQueue::pushEmergencyStop({OTCommand::STOP, 0.0f, 1}));
    CommandQueue::drain(captureRepeat);
    assert(CommandQueue::pushEmergencyStop({OTCommand::STOP, 0.0f, 1}));
    assert(CommandQueue::pushEmergencyStop({OTCommand::STOP}));
    CommandQueue::drain(captureRepeat);
    assert((repeats == std::vector<int>{1, 0, 0}));

    // Background storage and the final START decision exclude each other.
    assert(ConfigApplyGate::tryBeginBackgroundStorage());
    assert(!ConfigApplyGate::tryBeginStartTransition());
    assert(!ConfigApplyGate::tryBeginWebWrite());
    ConfigApplyGate::release();
    assert(ConfigApplyGate::tryBeginStartTransition());
    assert(!ConfigApplyGate::tryBeginBackgroundStorage());
    ConfigApplyGate::release();
    assert(!ConfigApplyGate::busy());

    // Request decisions are correlated and preserve exact rejection text.
    const uint32_t id = CommandQueue::nextRequestId();
    CommandQueue::beginResult(id);
    assert(CommandQueue::claimPendingResult(id));
    assert(!CommandQueue::cancelPendingResult(id));
    CommandQueue::completeResult(id, false, "START blocked: STOP input is active");
    bool accepted = true;
    char reason[120] = {};
    assert(CommandQueue::waitResult(id, 10, accepted, reason, sizeof(reason)));
    assert(!accepted);
    assert(std::strcmp(reason, "START blocked: STOP input is active") == 0);

    // A web timeout can cancel only an unclaimed START. A canceled request
    // cannot later be claimed by the ECU, and a stale completion is ignored.
    const uint32_t canceledId = CommandQueue::nextRequestId();
    CommandQueue::beginResult(canceledId);
    assert(CommandQueue::cancelPendingResult(canceledId));
    assert(!CommandQueue::claimPendingResult(canceledId));
    CommandQueue::completeResult(canceledId, true, "");
    accepted = true;
    assert(!CommandQueue::waitResult(canceledId, 2, accepted, reason, sizeof(reason)));

    OTPacket remote{OTCommand::START};remote.remote=true;
    remote.requestId=CommandQueue::nextRequestId();remote.expiresAtMs=200;
    CommandQueue::beginResult(remote.requestId);
    assert(!CommandQueue::beginExecution(remote,200));
    assert(CommandQueue::pollResult(remote.requestId,accepted,reason,sizeof(reason))&&!accepted);
    remote.requestId=CommandQueue::nextRequestId();remote.expiresAtMs=0;
    CommandQueue::beginResult(remote.requestId);
    CommandQueue::beginResult(remote.requestId+8); // overwrite the bounded slot
    assert(!CommandQueue::beginExecution(remote,100));
    remote.cmd=OTCommand::STOP;assert(CommandQueue::beginExecution(remote,100));
    remote.cmd=OTCommand::AB_STOP;assert(CommandQueue::beginExecution(remote,100));

    std::cout << "real CommandQueue behavior passed\n";
}
