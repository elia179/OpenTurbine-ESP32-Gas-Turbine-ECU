#include "CaptiveDns.h"
#include "CaptiveDnsReply.h"

#include <lwip/pbuf.h>
#include <lwip/tcpip.h>
#include <lwip/udp.h>

static uint8_t s_address[4];
static udp_pcb* s_pcb = nullptr;

// Runs on the network task. Builds the reply in place, without static memory.
static void _answer(void*, udp_pcb* pcb, pbuf* packet, const ip_addr_t* from, u16_t port) {
    const size_t length = packet->len; // A question always fits one buffer.
    pbuf* out = pbuf_alloc(PBUF_TRANSPORT, CaptiveDnsReply::capacity(length), PBUF_RAM);
    const size_t replyLength = out ? CaptiveDnsReply::build(static_cast<const uint8_t*>(packet->payload), length,
        s_address, static_cast<uint8_t*>(out->payload)) : 0;
    pbuf_free(packet);
    if (replyLength) {
        pbuf_realloc(out, replyLength);
        udp_sendto(pcb, out, from, port);
    }
    if (out) pbuf_free(out); // Without memory the client simply asks again.
}

bool CaptiveDns::start(const IPAddress& address) {
    LOCK_TCPIP_CORE();
    for (int i = 0; i < 4; ++i) s_address[i] = address[i];
    if (!s_pcb) {
        udp_pcb* pcb = udp_new_ip_type(IPADDR_TYPE_V4);
        if (pcb && udp_bind(pcb, IP4_ADDR_ANY, 53) == ERR_OK) {
            udp_recv(pcb, _answer, nullptr);
            s_pcb = pcb;
        } else if (pcb) {
            udp_remove(pcb);
        }
    }
    const bool ready = s_pcb != nullptr;
    UNLOCK_TCPIP_CORE();
    return ready;
}
