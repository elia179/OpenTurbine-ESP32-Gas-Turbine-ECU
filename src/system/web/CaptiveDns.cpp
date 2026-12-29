#include "CaptiveDns.h"
#include "CaptiveDnsReply.h"

#include <lwip/pbuf.h>
#include <lwip/tcpip.h>
#include <lwip/udp.h>

static uint8_t s_address[4];
static udp_pcb* s_pcb = nullptr;

// Runs on the network task only, so one static workspace is enough.
static void _answer(void*, udp_pcb* pcb, pbuf* packet, const ip_addr_t* from, u16_t port) {
    static uint8_t query[CaptiveDnsReply::HEADER_BYTES + CaptiveDnsReply::MAX_NAME_BYTES + 4];
    static uint8_t reply[CaptiveDnsReply::MAX_BYTES];
    const size_t length = pbuf_copy_partial(packet, query, sizeof(query), 0);
    pbuf_free(packet);
    const size_t replyLength = CaptiveDnsReply::build(query, length, s_address, reply);
    if (!replyLength) return;
    pbuf* out = pbuf_alloc(PBUF_TRANSPORT, replyLength, PBUF_RAM);
    if (!out) return; // The client asks again.
    if (pbuf_take(out, reply, replyLength) == ERR_OK) udp_sendto(pcb, out, from, port);
    pbuf_free(out);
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
