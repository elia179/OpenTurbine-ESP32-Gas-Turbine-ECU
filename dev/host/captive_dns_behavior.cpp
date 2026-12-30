#include <cassert>
#include <cstdio>
#include <string>
#include <vector>
#include "../../src/system/web/CaptiveDnsReply.h"

using Bytes = std::vector<uint8_t>;
static const uint8_t ECU[4] = {192, 168, 4, 1};

static Bytes question(const std::string& name, uint16_t type) {
    Bytes q = {0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0};
    for (size_t start = 0; start < name.size();) {
        size_t dot = name.find('.', start);
        if (dot == std::string::npos) dot = name.size();
        q.push_back(uint8_t(dot - start));
        q.insert(q.end(), name.begin() + start, name.begin() + dot);
        start = dot + 1;
    }
    for (int byte : {0, type >> 8, type & 255, 0, 1}) q.push_back(uint8_t(byte));
    return q;
}

// Exact-size heap buffers let a sanitizer or debug heap catch any overrun.
static Bytes ask(const Bytes& q) {
    Bytes reply(CaptiveDnsReply::capacity(q.size()), 0xEE);
    const size_t length = CaptiveDnsReply::build(q.data(), q.size(), ECU, reply.data());
    assert(length <= reply.size());
    reply.resize(length);
    return reply;
}

int main() {
    const Bytes a = question("captive.apple.com", 1);
    Bytes r = ask(a);
    assert(r.size() == a.size() + 16);
    assert(r[0] == 0x12 && r[1] == 0x34 && r[2] == 0x81 && (r[3] & 15) == 0 && r[5] == 1 && r[7] == 1);
    assert(Bytes(r.end() - 4, r.end()) == Bytes(ECU, ECU + 4));

    // An extra record in the question (EDNS) is ignored.
    Bytes edns = a;
    edns[11] = 1;
    for (int byte : {0, 0, 41, 16, 0, 0, 0, 0, 0, 0, 0}) edns.push_back(uint8_t(byte));
    assert(ask(edns) == r);

    // IPv6 does not exist here: no answer, one authority record.
    const Bytes aaaa = question("captive.apple.com", 28);
    r = ask(aaaa);
    assert(r.size() == aaaa.size() + 34 && r[7] == 0 && r[9] == 1 && (r[3] & 15) == 0);
    assert(r[aaaa.size() + 11] == 22);

    // The names of the Windows connection check do not exist, so Windows opens no browser page.
    for (const char* name : {"www.msftconnecttest.com", "ipv6.msftconnecttest.com", "WWW.MsftConnectTest.COM",
                             "www.msftncsi.com", "dns.msftncsi.com", "msftncsi.com"}) {
        for (uint16_t type : {1, 28}) {
            const Bytes check = question(name, type);
            r = ask(check);
            assert(r.size() == check.size() + 34 && r[7] == 0 && r[9] == 1 && (r[3] & 15) == 3);
        }
    }
    for (const char* name : {"www.msn.com", "msftncsi.com.example.org", "xmsftncsi.com", "connectivitycheck.gstatic.com", "com"})
        assert((ask(question(name, 1))[3] & 15) == 0 && ask(question(name, 1))[7] == 1);

    // Other operations and several questions are refused, responses ignored.
    Bytes other = a; other[2] |= 0x28;
    assert(ask(other).size() == 12 && (ask(other)[3] & 15) == 3);
    Bytes two = a; two[5] = 2;
    assert(ask(two).size() == 12);
    Bytes response = a; response[2] |= 0x80;
    assert(ask(response).empty());

    // Every truncation and a longest name stay inside the buffers.
    for (size_t n = 0; n < a.size(); ++n) assert(ask(Bytes(a.begin(), a.begin() + n)).empty());
    const std::string label(63, 'x');
    assert(!ask(question(label + "." + label + "." + label + "." + std::string(61, 'y'), 28)).empty());
    assert(ask(question(label + "." + label + "." + label + "." + std::string(62, 'y'), 28)).empty());
    Bytes pointer = a; pointer[12] = 0xC0;
    assert(ask(pointer).empty());

    uint32_t seed = 7;
    for (int i = 0; i < 200000; ++i) {
        Bytes noise(seed % 300);
        for (auto& byte : noise) byte = uint8_t((seed = seed * 1103515245u + 12345u) >> 16);
        if (noise.size() > 5) { noise[2] &= 1; noise[4] = 0; noise[5] = 1; }
        ask(noise);
        seed = seed * 1103515245u + 12345u;
    }
    puts("captive DNS behavior passed");
}
