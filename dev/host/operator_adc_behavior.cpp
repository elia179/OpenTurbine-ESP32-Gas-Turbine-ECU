#include "src/hal/OperatorAdc.h"
#include <cassert>
#include <cmath>
#include <iostream>
int main() {
    using OperatorAdc::healthy;
    // Defaults retain the high-short guard, accepting zero as fail-safe.
    assert(healthy(0,0,4095)); assert(healthy(4085,0,4095));
    assert(!healthy(4095,0,4095));
    // Captured full travel, with the UI's 2%/1% command deadbands.
    for (int raw=0; raw<=4095; ++raw) assert(healthy(raw,82,4054));
    // Limited travel still rejects readings beyond the commissioning window.
    assert(healthy(460,500,3500)); assert(healthy(3540,500,3500));
    assert(!healthy(0,500,3500)); assert(!healthy(4095,500,3500));
    assert(!healthy(-1,82,4054)); assert(!healthy(4096,82,4054));
    using OperatorAdc::position;
    float value = position(0.035f, 0.9f, false);
    assert(value == 0.035f);
    for (int i = 0; i < 20; ++i) {
        const float high = position(0.05f, value, true);
        value = position(0.035f, high, true);
        if (i > 5) assert(high - value < 0.004f);
    }
    assert(position(0.0f, 0.7f, true) == 0.0f);
    value = 0.2f;
    for (int i = 0; i < 5; ++i) value = position(0.8f, value, true);
    assert(std::fabs(value - 0.8f) < 0.05f);
    value = 60.0f;
    for (int i = 0; i < 3; ++i) value = AnalogReading::smooth(90.0f, value, true, 0.6f);
    assert(value > 87.0f && value < 90.0f);
    assert(AnalogReading::smooth(-5.0f, value, false, 0.6f) == -5.0f);
    using OperatorAdc::keepLast;
    assert(keepLast(true, 1010, 1000) && keepLast(true, 1099, 1000));
    assert(!keepLast(true, 1100, 1000));        // the signal stays bad
    assert(!keepLast(false, 1010, 1000));       // was not healthy before
    assert(keepLast(true, 5, 0xFFFFFFF0UL));    // millis rollover
    OperatorAdc::RequestHold hold;
    assert(!hold.update(false, false, 5));      // nothing accepted yet
    assert(!hold.update(true, true, 1000));     // a good sample needs no hold
    assert(hold.update(false, true, 1010));     // one bad sample
    assert(!hold.update(true, true, 1020));
    assert(hold.update(false, true, 1119));
    assert(!hold.update(false, true, 1120));    // the signal stays bad
    assert(!hold.update(false, false, 1130));
    assert(!hold.update(true, true, 0xFFFFFFF0UL));
    std::cout << "Operator ADC endpoint health, noise, response and recovery passed\n";
}
