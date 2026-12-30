#pragma once

#include <IPAddress.h>

// Captive portal DNS. Answers on the network task itself, without a queue or a
// second task. The Arduino DNSServer hands packets to a task through a bounded
// queue while the network lock is held, and that task needs the same lock to
// reply: once 32 questions wait, all networking stops until a restart.
class CaptiveDns {
public:
    static bool start(const IPAddress& address);
};
