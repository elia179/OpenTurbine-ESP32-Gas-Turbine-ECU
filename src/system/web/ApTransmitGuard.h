#pragma once

#include <stdint.h>

// Restarts only the access point when the Wi-Fi driver has stopped sending.
// The ECU keeps running, and connected devices join again by themselves.
class ApTransmitGuard {
public:
    static void tick(uint32_t now);
};
