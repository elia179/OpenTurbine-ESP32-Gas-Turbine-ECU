#include <cassert>
#include <cstdio>
#include "../../src/system/web/ApTransmitWatch.h"

int main() {
    {   // Idle and normal traffic with some refused frames never restart.
        ApTransmitWatch watch;
        for (uint32_t s = 0; s < 1000; ++s) assert(!watch.stuck(s * 1000, 0, 0));
        for (uint32_t s = 1000; s < 2000; ++s) assert(!watch.stuck(s * 1000, s, s * 50));
    }
    {   // One lost frame with no further traffic is not a fault.
        ApTransmitWatch watch;
        assert(!watch.stuck(0, 100, 0));
        for (uint32_t s = 1; s < 1000; ++s) assert(!watch.stuck(s * 1000, 100, 2));
    }
    {   // Everything refused: restart after 3 s, then at most every 20 s.
        ApTransmitWatch watch;
        assert(!watch.stuck(0, 983, 10));
        uint32_t restarts = 0, first = 0, previous = 0;
        for (uint32_t s = 1; s <= 65; ++s) {
            if (!watch.stuck(s * 1000, 983, 10 + s * 100)) continue;
            if (!restarts++) first = s;
            else assert(s - previous >= 20);
            previous = s;
        }
        assert(first == 4 && restarts == 4);
        // Sending again ends it.
        assert(!watch.stuck(66000, 984, 7000));
        for (uint32_t s = 67; s < 200; ++s) assert(!watch.stuck(s * 1000, 984 + s, 7000 + s));
    }
    {   // Rare DHCP attempts, millis() wrapping in between.
        ApTransmitWatch watch;
        const uint32_t start = 0xFFFFFFFFu - 6000;
        bool restarted = false;
        for (uint32_t s = 0; s < 20; ++s) restarted |= watch.stuck(start + s * 1000, 0, s / 4 * 2);
        assert(restarted);
    }
    puts("access point transmit watch passed");
}
