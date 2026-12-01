#pragma once

#include <stdint.h>

// Keep the last pulse interval so a slow pulse train does not alternate
// between a spike and zero as it crosses the regular telemetry windows.
class PulseFlowTiming {
public:
    void edge(uint32_t nowUs) {
        if (_seen) _periodUs = nowUs - _lastUs;
        _lastUs = nowUs;
        _seen = true;
    }

    void countedWindow(uint32_t nowUs, uint32_t periodUs) {
        _lastUs = nowUs;
        _periodUs = periodUs;
        _seen = true;
    }

    uint32_t interval(uint32_t nowUs) {
        if (!_seen) return 0;
        const uint32_t age = nowUs - _lastUs;
        if (age > INT32_MAX || (_periodUs && age >= _periodUs && age - _periodUs >= _periodUs)) {
            _seen = false;
            _periodUs = 0;
        }
        if (!_periodUs) return 0;
        // A late edge lowers the estimate. After two missed periods, report zero.
        return age > _periodUs ? age : _periodUs;
    }

private:
    uint32_t _lastUs = 0;
    uint32_t _periodUs = 0;
    bool _seen = false;
};
