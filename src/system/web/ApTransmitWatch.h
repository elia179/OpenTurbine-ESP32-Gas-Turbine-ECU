#pragma once

#include <stdint.h>

// Decides when the Wi-Fi driver has stopped sending for good. After heavy
// traffic it can refuse every frame with "no memory" and never recover, while
// the access point stays visible. Pure logic, so host tests cover it.
class ApTransmitWatch {
public:
    static constexpr uint32_t STUCK_MS = 3000;
    static constexpr uint32_t RETRY_MS = 20000;

    // Call about once a second with the running totals of accepted and refused
    // frames. Returns true when the access point has to be restarted.
    bool stuck(uint32_t now, uint32_t accepted, uint32_t refused) {
        if (accepted != _accepted) {
            _accepted = accepted;
            _refusedAtAccept = refused;
            _failing = false;
            return false;
        }
        // Three refused frames in a row, so one busy moment never counts.
        if (refused - _refusedAtAccept < 3) return false;
        if (!_failing) {
            _failing = true;
            _failingSince = now;
        }
        if (now - _failingSince < STUCK_MS || (_restarted && now - _lastRestart < RETRY_MS)) return false;
        _restarted = true;
        _lastRestart = now;
        _failing = false;
        _refusedAtAccept = refused;
        return true;
    }

private:
    uint32_t _accepted = 0, _refusedAtAccept = 0, _failingSince = 0, _lastRestart = 0;
    bool _failing = false, _restarted = false;
};
