Import("env")

dynconfig_by_env = {
    "esp32dev": "xtensa_esp32.so",
    "esp32s3dev": "xtensa_esp32s3.so",
    "esp32s3n8r2": "xtensa_esp32s3.so",
}

dynconfig = dynconfig_by_env.get(env["PIOENV"])

if dynconfig:
    import os
    import shutil

    toolchain_dir = env.PioPlatform().get_package_dir("toolchain-xtensa-esp-elf")
    src = os.path.join(toolchain_dir or "", "lib", dynconfig)
    dst = os.path.join(env.subst("$PROJECT_DIR"), dynconfig)
    if os.path.exists(src):
        if (not os.path.exists(dst) or
                os.path.getmtime(src) > os.path.getmtime(dst) or
                os.path.getsize(src) != os.path.getsize(dst)):
            shutil.copy2(src, dst)

    env.Append(
        CCFLAGS=[f"-mdynconfig={dynconfig}"],
        CXXFLAGS=[f"-mdynconfig={dynconfig}"],
        ASFLAGS=[f"--dynconfig={dynconfig}"],
        LINKFLAGS=[
            f"-mdynconfig={dynconfig}",
            "-Wl,-EL",
        ],
    )


def patch_async_webserver_request(env):
    """Let the HTTP peer retire completed ``Connection: close`` responses.

    OpenTurbine explicitly sends ``Connection: close``. Chromium and normal
    HTTP clients therefore close after consuming Content-Length. If the ECU
    actively closes on the final ACK instead, its tiny lwIP table owns every
    60-second TIME_WAIT entry and a short page tour exhausts Classic. Waiting
    for the peer FIN moves TIME_WAIT to the PC/browser; the request RX timeout
    remains the bounded fallback for a non-compliant client.
    """
    import os

    source_dir = os.path.join(
        env.subst("$PROJECT_LIBDEPS_DIR"), env["PIOENV"], "ESPAsyncWebServer", "src")
    request_cpp = os.path.join(source_dir, "WebRequest.cpp")
    server_header = os.path.join(source_dir, "ESPAsyncWebServer.h")
    if not os.path.exists(request_cpp) or not os.path.exists(server_header):
        return

    with open(server_header, "r", encoding="utf-8") as handle:
        header = handle.read()
    finished_decl = "  virtual bool _finished() const;\n"
    acknowledged_decl = (
        "  virtual bool _finished() const;\n"
        "  bool _fullyAcknowledged() const {\n"
        "    return _finished() && _ackedLength >= _writtenLength;\n"
        "  }\n")
    if acknowledged_decl in header:
        header = header.replace(acknowledged_decl, finished_decl, 1)
        with open(server_header, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(header)

    with open(request_cpp, "r", encoding="utf-8") as handle:
        original = text = handle.read()
    original_poll = """void AsyncWebServerRequest::_onPoll() {
  // os_printf("p\\n");
  if (_response && _client && _client->canSend()) {
    _response->_ack(this, 0, 0);
  }
}"""
    retrying_poll = """void AsyncWebServerRequest::_onPoll() {
  // os_printf("p\\n");
  if (_response && _client && _client->canSend()) {
    if (!_response->_finished()) {
      _response->_ack(this, 0, 0);
    }
  }
}"""
    active_closing_poll = """void AsyncWebServerRequest::_onPoll() {
  // os_printf("p\\n");
  if (_response && _client && _client->canSend()) {
    if (!_response->_finished()) {
      _response->_ack(this, 0, 0);
    } else {
      // tcp_close() can temporarily return ERR_MEM while the final response
      // bytes remain queued in lwIP. No further ACK callback is guaranteed
      // after that final ACK, so retry graceful close from the normal poll.
      _client->close();
    }
  }
}"""
    if original_poll in text:
        text = text.replace(original_poll, retrying_poll, 1)
    elif active_closing_poll in text:
        text = text.replace(active_closing_poll, retrying_poll, 1)
    # patch_async_webserver_finished_timeout adds one more branch at the end.
    elif retrying_poll.removesuffix("\n}") not in text:
        raise RuntimeError("ESPAsyncWebServer poll handler changed; review pinned dependency")
    patched_method = """void AsyncWebServerRequest::_onAck(size_t len, uint32_t time) {
  // os_printf("a:%u:%u\\n", len, time);
  if (!_response) {
    return;
  }

  if (!_response->_finished()) {
    _response->_ack(this, len, time);
  }
}"""
    start = text.find("void AsyncWebServerRequest::_onAck(size_t len, uint32_t time) {")
    end_marker = "\n}\n\nvoid AsyncWebServerRequest::_onError"
    end = text.find(end_marker, start)
    if start < 0 or end < 0:
        raise RuntimeError("ESPAsyncWebServer ACK handler changed; review pinned dependency")
    current_method = text[start:end + 2]
    if current_method != patched_method:
        text = text[:start] + patched_method + text[end + 2:]

    graceful_timeout = """void AsyncWebServerRequest::_onTimeout(uint32_t time) {
  (void)time;
  // os_printf("TIMEOUT: %u, state: %s\\n", time, _client->stateToString());
  _client->close();
}"""
    abandoned_timeout = """void AsyncWebServerRequest::_onTimeout(uint32_t time) {
  (void)time;
  // The ACK deadline already elapsed. A graceful close can repeatedly fail
  // while this peer holds queued bytes, leaving its request and files open.
  _client->abort();
}"""
    if graceful_timeout in text:
        text = text.replace(graceful_timeout, abandoned_timeout, 1)
    elif abandoned_timeout not in text:
        raise RuntimeError("ESPAsyncWebServer timeout handler changed; review pinned dependency")
    if text != original:
        with open(request_cpp, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)


def patch_asynctcp_accept_reserve(env):
    """Keep Wi-Fi/lwIP reserve before accepted clients enter the async queue.

    Middleware runs after request allocation and header parsing. Several
    queued accepts can consume that reserve before middleware gets a turn.
    Reject unaffordable transports on the lwIP thread before client/event
    allocation; tcp_abort here must return ERR_ABRT to the accept callback.
    """
    import os
    path = os.path.join(env.subst("$PROJECT_LIBDEPS_DIR"), env["PIOENV"],
                        "AsyncTCP", "src", "AsyncTCP.cpp")
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    marker = "// OpenTurbine: reserve Wi-Fi/lwIP heap before queueing an accept."
    anchor = "  auto server = reinterpret_cast<AsyncServer *>(arg);"
    legacy = """#if defined(ARDUINO) && defined(ESP32)
  // OpenTurbine: reserve Wi-Fi/lwIP heap before queueing an accept.
  if (ESP.getFreeHeap() < 32768 || ESP.getMaxAllocHeap() < 8192) {
    tcp_abort(pcb);
    return ERR_ABRT;
  }
#endif
"""
    guard = """#if defined(ARDUINO) && defined(ESP32)
  // OpenTurbine: reserve Wi-Fi/lwIP heap before queueing an accept.
#if defined(CONFIG_IDF_TARGET_ESP32S3)
  constexpr uint32_t minimumHeap = 8192, minimumBlock = 2048;
#else
  // A save leaves 6 to 8 KB free. STOP and OFF must still get in then; page
  // and data reads are refused earlier, by LowHeapRequestGuard.
  constexpr uint32_t minimumHeap = 3072, minimumBlock = 768;
#endif
  // Data memory only: ESP.getFreeHeap() also counts about 39 KB of Classic
  // instruction RAM, so a limit on it would never apply.
  constexpr uint32_t dataMemory = MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL;
  if (heap_caps_get_free_size(dataMemory) < minimumHeap || heap_caps_get_largest_free_block(dataMemory) < minimumBlock) {
    tcp_abort(pcb);
    return ERR_ABRT;
  }
#endif
"""
    # The previous form counted instruction RAM. Upgrade patched build trees.
    previous = """#if defined(ARDUINO) && defined(ESP32)
  // OpenTurbine: reserve Wi-Fi/lwIP heap before queueing an accept.
#if defined(CONFIG_IDF_TARGET_ESP32S3)
  constexpr uint32_t minimumHeap = 8192, minimumBlock = 2048;
#else
  constexpr uint32_t minimumHeap = 16384, minimumBlock = 4096;
#endif
  if (ESP.getFreeHeap() < minimumHeap || ESP.getMaxAllocHeap() < minimumBlock) {
    tcp_abort(pcb);
    return ERR_ABRT;
  }
#endif
"""
    if guard in text:
        return
    if previous in text:
        text = text.replace(previous, guard, 1)
    elif legacy in text:
        text = text.replace(legacy, guard, 1)
    elif marker in text or text.count(anchor) != 1:
        raise RuntimeError("AsyncTCP accept callback changed; review pinned dependency")
    else:
        text = text.replace(anchor, guard + anchor, 1)
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def patch_async_webserver_accept(env):
    """Reject an unaffordable HTTP request instead of terminating firmware.

    ESP firmware builds have C++ exceptions disabled, but the pinned library's
    accept callback uses throwing ``new`` and then checks for ``nullptr``. On a
    fragmented Classic heap that invokes ``std::terminate`` before the check.
    """
    import os

    source_dir = os.path.join(
        env.subst("$PROJECT_LIBDEPS_DIR"), env["PIOENV"], "ESPAsyncWebServer", "src")
    server_cpp = os.path.join(source_dir, "WebServer.cpp")
    if not os.path.exists(server_cpp):
        return

    with open(server_cpp, "r", encoding="utf-8") as handle:
        text = handle.read()
    if "#include <new>" not in text:
        text = text.replace("#include <string>\n", "#include <new>\n#include <string>\n", 1)
    throwing = "AsyncWebServerRequest *r = new AsyncWebServerRequest((AsyncWebServer *)s, c);"
    safe = "AsyncWebServerRequest *r = new (std::nothrow) AsyncWebServerRequest((AsyncWebServer *)s, c);"
    if throwing in text:
        text = text.replace(throwing, safe, 1)
    elif safe not in text:
        raise RuntimeError("ESPAsyncWebServer accept callback changed; review pinned dependency")
    unguarded = """      c->setRxTimeout(3);
      AsyncWebServerRequest *r = new (std::nothrow) AsyncWebServerRequest((AsyncWebServer *)s, c);"""
    guarded = """      c->setRxTimeout(3);
#if defined(ESP32)
      // A new request still allocates parsed-header list nodes after its
      // request object is constructed. Refuse disposable new transports while
      // the Classic heap is critically low instead of letting STL terminate
      // the whole ECU inside header parsing.
      if (heap_caps_get_free_size(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL) < 3072 ||
          heap_caps_get_largest_free_block(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL) < 768) {
        c->abort();
        delete c;
        return;
      }
#endif
      AsyncWebServerRequest *r = new (std::nothrow) AsyncWebServerRequest((AsyncWebServer *)s, c);"""
    # The previous limit counted Classic instruction RAM and never applied.
    text = text.replace(
        "      if (ESP.getFreeHeap() < 16384 || ESP.getMaxAllocHeap() < 4096) {",
        "      if (heap_caps_get_free_size(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL) < 3072 ||\n"
        "          heap_caps_get_largest_free_block(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL) < 768) {", 1)
    if unguarded in text:
        text = text.replace(unguarded, guarded, 1)
    elif guarded not in text:
        raise RuntimeError("ESPAsyncWebServer accept admission point changed; review dependency")
    with open(server_cpp, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def patch_async_webserver_responses(env):
    """Make core response-object allocation fail closed instead of rebooting.

    The Classic can have enough total heap for a response while lacking one
    suitably sized contiguous block after a config document was processed.
    With exceptions disabled, throwing ``new`` calls ``std::terminate``. The
    request machinery already tolerates a null response (the peer times out),
    which is preferable to resetting the ECU and is recoverable by the UI.
    """
    import os

    source_dir = os.path.join(
        env.subst("$PROJECT_LIBDEPS_DIR"), env["PIOENV"], "ESPAsyncWebServer", "src")
    request_cpp = os.path.join(source_dir, "WebRequest.cpp")
    if not os.path.exists(request_cpp):
        return

    with open(request_cpp, "r", encoding="utf-8") as handle:
        text = handle.read()
    if "#include <new>" not in text:
        include_at = text.find("#include")
        if include_at < 0:
            raise RuntimeError("ESPAsyncWebServer WebRequest includes changed; review dependency")
        text = text[:include_at] + "#include <new>\n" + text[include_at:]

    response_types = (
        "AsyncBasicResponse", "AsyncProgmemResponse", "AsyncFileResponse",
        "AsyncStreamResponse", "AsyncCallbackResponse", "AsyncChunkedResponse",
    )
    changed = False
    for response_type in response_types:
        throwing = f"new {response_type}("
        safe = f"new (std::nothrow) {response_type}("
        if throwing in text:
            text = text.replace(throwing, safe)
            changed = True
    if not changed and "new (std::nothrow) AsyncBasicResponse(" not in text:
        raise RuntimeError("ESPAsyncWebServer response allocation changed; review dependency")
    with open(request_cpp, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def patch_async_webserver_header_retention(env):
    """Retain only request headers that a handler needs after parsing.

    Chromium sends many advisory headers on every local request. The pinned
    server copied every one into an STL list for the full request lifetime,
    even though routing needs only parsed fields and cache/SSE/CORS handlers
    inspect a small named subset. Concurrent Classic requests could therefore
    exhaust heap in list-node allocation before low-heap middleware ran.
    """
    import os

    request_cpp = os.path.join(
        env.subst("$PROJECT_LIBDEPS_DIR"), env["PIOENV"],
        "ESPAsyncWebServer", "src", "WebRequest.cpp")
    if not os.path.exists(request_cpp):
        return
    with open(request_cpp, "r", encoding="utf-8") as handle:
        text = handle.read()
    retain_all = "    _headers.emplace_back(std::move(header));"
    retain_previous = """    // Parsed Host, Content-Type/Length, auth, Upgrade, Accept and
    // Transfer-Encoding already live in dedicated request members. Preserve
    // only the headers queried later by WebSocket, cache, SSE or CORS code.
    const bool retainHeader =
      name.equalsIgnoreCase("Sec-WebSocket-Version") ||
      name.equalsIgnoreCase("Sec-WebSocket-Key") ||
      name.equalsIgnoreCase("Sec-WebSocket-Protocol") ||
      name.equalsIgnoreCase("If-None-Match") ||
      name.equalsIgnoreCase("If-Modified-Since") ||
      name.equalsIgnoreCase("Last-Event-ID") ||
      name.equalsIgnoreCase("Origin");
    if (retainHeader) {
      _headers.emplace_back(std::move(header));
    }"""
    retain_without_probe = """    // Parsed Host, Content-Type/Length, auth, Upgrade and Accept
    // already live in dedicated request members. Preserve only headers queried
    // later by the cache, SSE, or CORS code used by this firmware.
    const bool retainHeader =
      name.equalsIgnoreCase("If-None-Match") ||
      name.equalsIgnoreCase("If-Modified-Since") ||
      name.equalsIgnoreCase("Last-Event-ID") ||
      name.equalsIgnoreCase("Origin");
    if (retainHeader) {
      _headers.emplace_back(std::move(header));
    }"""
    retain_needed = """    // Parsed Host, Content-Type/Length, auth, Upgrade and Accept
    // already live in dedicated request members. Preserve only headers queried
    // later by the cache, SSE, CORS or captive portal code used by this firmware.
    const bool retainHeader =
      name.equalsIgnoreCase("If-None-Match") ||
      name.equalsIgnoreCase("If-Modified-Since") ||
      name.equalsIgnoreCase("Last-Event-ID") ||
      name.equalsIgnoreCase("Origin") ||
      // Apple's connectivity probe is told apart from its sign-in window.
      (name.equalsIgnoreCase("User-Agent") && value.startsWith("CaptiveNetworkSupport"));
    if (retainHeader) {
      _headers.emplace_back(std::move(header));
    }"""
    # The replacement itself contains ``_headers.emplace_back``. Check for the
    # complete patched form first; otherwise every PlatformIO invocation wraps
    # the already-patched line in another copy and produces a different image.
    if retain_needed in text:
        pass
    elif retain_without_probe in text:
        text = text.replace(retain_without_probe, retain_needed, 1)
    elif retain_previous in text:
        text = text.replace(retain_previous, retain_needed, 1)
    elif retain_all in text:
        text = text.replace(retain_all, retain_needed, 1)
    else:
        raise RuntimeError("ESPAsyncWebServer request-header retention changed; review dependency")
    with open(request_cpp, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def patch_async_webserver_default_response_headers(env):
    """Assemble protocol-owned response headers without STL list nodes.

    Accept-Ranges, Connection, Content-Length and Content-Type are properties
    of every response, not user-defined repeatable headers. Materializing them
    as list nodes at send time can terminate a heap-pressured Classic after the
    handler and middleware have already completed. Append them directly to the
    bounded header String while retaining explicit custom headers normally.
    """
    import os

    responses_cpp = os.path.join(
        env.subst("$PROJECT_LIBDEPS_DIR"), env["PIOENV"],
        "ESPAsyncWebServer", "src", "WebResponses.cpp")
    if not os.path.exists(responses_cpp):
        return
    with open(responses_cpp, "r", encoding="utf-8") as handle:
        text = handle.read()
    original = '''void AsyncWebServerResponse::_assembleHead(String &buffer, uint8_t version) {
  if (version) {
    addHeader(T_Accept_Ranges, T_none, false);
    if (_chunked) {
      addHeader(T_Transfer_Encoding, T_chunked, false);
    }
  }

  if (_sendContentLength) {
    addHeader(T_Content_Length, String(_contentLength), false);
  }

  if (_contentType.length()) {
    addHeader(T_Content_Type, _contentType.c_str(), false);
  }

  // precompute buffer size to avoid reallocations by String class
  size_t len = 0;
  len += 50;  // HTTP/1.1 200 <reason>\\r\\n
  for (const auto &header : _headers) {
    len += header.name().length() + header.value().length() + 4;
  }

  // prepare buffer
  buffer.reserve(len);

  // HTTP header
#ifdef ESP8266
  buffer.concat(PSTR("HTTP/1."));
#else
  buffer.concat("HTTP/1.");
#endif
  buffer.concat(version);
  buffer.concat(' ');
  buffer.concat(_code);
  buffer.concat(' ');
  buffer.concat(responseCodeToString(_code));
  buffer.concat(T_rn);

  // Add headers
  for (const auto &header : _headers) {
    buffer.concat(header.name());
#ifdef ESP8266
    buffer.concat(PSTR(": "));
#else
    buffer.concat(": ");
#endif
    buffer.concat(header.value());
    buffer.concat(T_rn);
  }

  buffer.concat(T_rn);
  _headLength = buffer.length();
}'''
    bounded = '''void AsyncWebServerResponse::_assembleHead(String &buffer, uint8_t version) {
  // Reserve once for the status line, explicit headers, and protocol-owned
  // defaults appended below without allocating std::list nodes.
  size_t len = 160;
  for (const auto &header : _headers) {
    len += header.name().length() + header.value().length() + 4;
  }
  buffer.reserve(len);

#ifdef ESP8266
  buffer.concat(PSTR("HTTP/1."));
#else
  buffer.concat("HTTP/1.");
#endif
  buffer.concat(version);
  buffer.concat(' ');
  buffer.concat(_code);
  buffer.concat(' ');
  buffer.concat(responseCodeToString(_code));
  buffer.concat(T_rn);

  for (const auto &header : _headers) {
    buffer.concat(header.name());
#ifdef ESP8266
    buffer.concat(PSTR(": "));
#else
    buffer.concat(": ");
#endif
    buffer.concat(header.value());
    buffer.concat(T_rn);
  }

  auto appendDefault = [&buffer, this](const char *name, const char *value) {
    if (getHeader(name)) return;
    buffer.concat(name);
    buffer.concat(": ");
    buffer.concat(value);
    buffer.concat(T_rn);
  };
  appendDefault(T_Connection, T_close);
  if (version) {
    appendDefault(T_Accept_Ranges, T_none);
    if (_chunked) appendDefault(T_Transfer_Encoding, T_chunked);
  }
  if (_sendContentLength) {
    char contentLength[24];
    snprintf(contentLength, sizeof(contentLength), "%u", (unsigned)_contentLength);
    appendDefault(T_Content_Length, contentLength);
  }
  if (_contentType.length()) appendDefault(T_Content_Type, _contentType.c_str());

  buffer.concat(T_rn);
  _headLength = buffer.length();
}'''
    if original in text:
        text = text.replace(original, bounded, 1)
    elif bounded not in text:
        raise RuntimeError("ESPAsyncWebServer response-head assembly changed; review dependency")
    # Connection is now a direct protocol default. Avoid allocating a list node
    # both in the basic constructor and late in abstract-response _respond().
    text = text.replace("  addHeader(T_Connection, T_close, false);\n", "", 2)
    with open(responses_cpp, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def patch_asynctcp_keep_final_events(env):
    """Never lose the event that ends a connection when memory is short.

    AsyncTCP allocates every event at the moment it happens. If that fails for
    an error or a FIN, the web server never learns that the connection ended.
    Its request, response buffer and open file then stay allocated for good,
    memory stays short, and Wi-Fi and DHCP stop working until a restart.

    Each accepted client therefore carries its error event from the start. A
    FIN that cannot be queued aborts the connection, which uses that event. A
    client that fails before the server saw it is deleted on the spot, because
    no other code knows about it.
    """
    from pathlib import Path

    source_dir = Path(env.subst("$PROJECT_LIBDEPS_DIR")) / env["PIOENV"] / "AsyncTCP" / "src"
    header = source_dir / "AsyncTCP.h"
    source = source_dir / "AsyncTCP.cpp"
    if not header.is_file() or not source.is_file():
        return
    edits = (
        (header, (
            ("struct tcp_pcb;\nclass AsyncTCP_detail;\n",
             "struct tcp_pcb;\nstruct lwip_tcp_event_packet_t;\nclass AsyncTCP_detail;\n"),
            ("  tcp_pcb *_pcb;\n",
             "  tcp_pcb *_pcb;\n  lwip_tcp_event_packet_t *_reserved_error = nullptr;  // OpenTurbine: allocated with the client\n"),
        )),
        (source, (
            ("static size_t _remove_events_for_client(AsyncClient *client) {",
             "static size_t _remove_events_for_client(AsyncClient *client, bool *removed_accept = nullptr) {"),
            ("""    removed_event_chain = _async_queue.remove_if([=](lwip_tcp_event_packet_t &pkt) {
      return pkt.client == client;
    });
""",
             """    removed_event_chain = _async_queue.remove_if([=](lwip_tcp_event_packet_t &pkt) {
      if (pkt.client != client) {
        return false;
      }
      if (removed_accept && pkt.event == LWIP_TCP_ACCEPT) {
        *removed_accept = true;
      }
      return true;
    });
"""),
            ("""  if (!e) {
    async_tcp_log_e("Failed to allocate event packet");
    return ERR_MEM;
  }
  if (pb) {
""",
             """  if (!e) {
    async_tcp_log_e("Failed to allocate event packet");
    if (!pb) {
      // OpenTurbine: lwIP reports a FIN only once. End the connection now; the
      // error callback has its event already.
      tcp_abort(pcb);
      return ERR_ABRT;
    }
    return ERR_MEM;
  }
  if (pb) {
"""),
            ("""    // The pcb has already been freed by LwIP; do not attempt to clear the callbacks!
    _remove_events_for_client(client);
    client->_pcb = nullptr;
  }
""",
             """    // The pcb has already been freed by LwIP; do not attempt to clear the callbacks!
    bool never_accepted = false;
    _remove_events_for_client(client, &never_accepted);
    client->_pcb = nullptr;
    if (never_accepted) {
      // OpenTurbine: the server never saw this client, so nothing else frees it.
      delete client;
      return;
    }
  }
"""),
            ("  lwip_tcp_event_packet_t *e = new (std::nothrow) lwip_tcp_event_packet_t{LWIP_TCP_ERROR, client};\n",
             """  lwip_tcp_event_packet_t *e = client ? client->_reserved_error : nullptr;
  if (e) {
    client->_reserved_error = nullptr;
  } else {
    e = new (std::nothrow) lwip_tcp_event_packet_t{LWIP_TCP_ERROR, client};
  }
"""),
            ("""AsyncClient::~AsyncClient() {
  if (_pcb) {
    _close();
  }
""",
             """AsyncClient::~AsyncClient() {
  if (_pcb) {
    _close();
  }
  delete _reserved_error;
"""),
            ("""      lwip_tcp_event_packet_t *e = new (std::nothrow) lwip_tcp_event_packet_t{LWIP_TCP_ACCEPT, c};
      if (e) {
""",
             """      c->_reserved_error = new (std::nothrow) lwip_tcp_event_packet_t{LWIP_TCP_ERROR, c};
      lwip_tcp_event_packet_t *e = c->_reserved_error ? new (std::nothrow) lwip_tcp_event_packet_t{LWIP_TCP_ACCEPT, c} : nullptr;
      if (e) {
"""),
            ("""      c->_pcb = nullptr;
      tcp_abort(pcb);
      async_tcp_log_e("_accept failed: couldn't accept client");
""",
             """      _reset_tcp_callbacks(pcb, c);
      c->_pcb = nullptr;
      delete c;
      tcp_abort(pcb);
      async_tcp_log_e("_accept failed: couldn't accept client");
"""),
        )),
    )
    for path, replacements in edits:
        original = text = path.read_text(encoding="utf-8")
        for before, after in replacements:
            if after in text:
                continue
            # AsyncServer has a _pcb member as well; the client's comes first.
            expected = 2 if before == "  tcp_pcb *_pcb;\n" else 1
            if text.count(before) != expected:
                raise RuntimeError(f"AsyncTCP event handling changed in {path.name}; review dependency")
            text = text.replace(before, after, 1)
        if text != original:
            path.write_text(text, encoding="utf-8", newline="\n")


def patch_async_webserver_finished_timeout(env):
    """Close a finished response whose browser never closes the connection.

    The receive timeout is off while a response is sent. A phone that leaves
    Wi-Fi after the last byte sends no FIN, so its request stayed allocated for
    good. Closing is graceful: lwIP still delivers bytes it holds.
    """
    from pathlib import Path

    request = Path(env.subst("$PROJECT_LIBDEPS_DIR")) / env["PIOENV"] / "ESPAsyncWebServer" / "src" / "WebRequest.cpp"
    if not request.is_file():
        return
    text = request.read_text(encoding="utf-8")
    before = """      _response->_ack(this, 0, 0);
    }
  }
}
"""
    after = """      _response->_ack(this, 0, 0);
    }
  }
  if (_response && _client && _response->_finished()) {
    _client->setRxTimeout(10);  // OpenTurbine: do not wait for ever for the browser's FIN
  }
}
"""
    if after in text:
        return
    if text.count(before) != 1:
        raise RuntimeError("ESPAsyncWebServer poll handler changed; review dependency")
    request.write_text(text.replace(before, after, 1), encoding="utf-8", newline="\n")


def patch_asynctcp_graceful_close(env):
    """Retry graceful FIN when lwIP temporarily rejects tcp_close().

    AsyncTCP 3.5.0 turns an ERR_MEM from tcp_close() into tcp_abort(), which
    truncates a response whose final bytes are still queued. Keep the PCB and
    callbacks alive instead; ESPAsyncWebServer retries close on the next ACK.
    """
    import os

    async_cpp = os.path.join(
        env.subst("$PROJECT_LIBDEPS_DIR"), env["PIOENV"], "AsyncTCP", "src", "AsyncTCP.cpp")
    if not os.path.exists(async_cpp):
        return
    with open(async_cpp, "r", encoding="utf-8") as handle:
        text = handle.read()
    throwing_close = """    _reset_tcp_callbacks(pcb, msg->close);
    if (tcp_close(pcb) != ERR_OK) {
      // We do not permit failure here: abandon the pcb anyways.
      tcp_abort(pcb);
    }
    msg->err = ERR_OK;
    *msg->pcb = nullptr;  // PCB is now the property of LwIP"""
    retrying_close = """    _reset_tcp_callbacks(pcb, msg->close);
    const err_t close_err = tcp_close(pcb);
    if (close_err != ERR_OK) {
      // ERR_MEM means queued response bytes still own lwIP segments. Restore
      // callbacks and retry on a later ACK instead of truncating via abort().
      _bind_tcp_callbacks(pcb, msg->close);
      msg->err = close_err;
      return msg->err;
    }
    msg->err = ERR_OK;
    *msg->pcb = nullptr;  // PCB is now the property of LwIP"""
    if throwing_close in text:
        text = text.replace(throwing_close, retrying_close, 1)
    elif retrying_close not in text:
        raise RuntimeError("AsyncTCP graceful close implementation changed; review dependency")
    with open(async_cpp, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def patch_async_webserver_stream_buffer(env):
    """Use one TCP MSS per concurrent streamed response.

    Cold browser loads request several gzip assets in parallel. Two MSS per
    response needlessly multiplies Classic peak heap; one MSS remains a normal
    TCP-sized write and materially lowers first-page memory pressure.
    """
    import os

    impl_header = os.path.join(
        env.subst("$PROJECT_LIBDEPS_DIR"), env["PIOENV"],
        "ESPAsyncWebServer", "src", "WebResponseImpl.h")
    if not os.path.exists(impl_header):
        return
    with open(impl_header, "r", encoding="utf-8") as handle:
        text = handle.read()
    oversized = "#define ASYNC_RESPONCE_BUFF_SIZE CONFIG_LWIP_TCP_MSS * 2"
    bounded = """#if CONFIG_IDF_TARGET_ESP32S3
#define ASYNC_RESPONCE_BUFF_SIZE CONFIG_LWIP_TCP_MSS
#else
// Classic prioritizes bounded heap over page-transfer throughput. One small
// flash chunk per ACK keeps the engine's memory reserve intact.
#define ASYNC_RESPONCE_BUFF_SIZE 1024
#endif"""
    if oversized in text:
        text = text.replace(oversized, bounded, 1)
    elif bounded not in text and "#define ASYNC_RESPONCE_BUFF_SIZE 1024" not in text:
        raise RuntimeError("ESPAsyncWebServer stream-buffer definition changed; review dependency")
    with open(impl_header, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def patch_async_webserver_final_stream_flush(env):
    """Do not mark a fixed-length stream finished while its last chunk is pending.

    Under normal Wi-Fi pressure AsyncClient may accept only part of the final
    file buffer. The pinned response code nevertheless changed state to END,
    so the request ACK handler gracefully closed before draining the remainder
    and browsers reported CONTENT_LENGTH_MISMATCH. Keeping RESPONSE_CONTENT
    lets the next ACK drain that buffer; the following zero-remaining pass then
    transitions to END through the existing code.
    """
    import os

    responses_cpp = os.path.join(
        env.subst("$PROJECT_LIBDEPS_DIR"), env["PIOENV"],
        "ESPAsyncWebServer", "src", "WebResponses.cpp")
    if not os.path.exists(responses_cpp):
        return
    with open(responses_cpp, "r", encoding="utf-8") as handle:
        text = handle.read()
    premature = '''          if (_sendContentLength && (_sentLength == _contentLength)) {
            // it was last piece of content
            _state = RESPONSE_END;
          }
'''
    bounded = '''          // Do not enter RESPONSE_END here: this newly filled buffer may
          // still be only partly accepted by AsyncClient. The next ACK drains
          // it, then the existing zero-remaining pass marks the response END.
'''
    if premature in text:
        text = text.replace(premature, bounded, 1)
    elif bounded not in text:
        raise RuntimeError("ESPAsyncWebServer final-stream state changed; review dependency")
    with open(responses_cpp, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def patch_async_webserver_paced_streaming(env):
    """Keep at most two response segments unacknowledged per connection.

    AsyncClient's advertised window can cover several MSS-sized writes. The
    upstream response loop fills that entire window immediately, causing lwIP
    to allocate multiple pbuf chains before any ACK can release memory. That is
    needlessly bursty for flash-backed setup pages and can starve a Classic
    ESP32 with a PCB catalog loaded.

    One segment alone is too few: the receiver delays the ACK of a lone segment
    (about 40 ms on Windows), which limits every page to roughly 27 KB/s. A
    second segment makes it acknowledge at once. When heap is short the limit
    falls back to one segment, so peak memory stays bounded. It also stays at
    one while the engine is active: faster flash reads take time from the
    control loop, which matters more than page speed then.
    """
    import os

    responses_cpp = os.path.join(
        env.subst("$PROJECT_LIBDEPS_DIR"), env["PIOENV"],
        "ESPAsyncWebServer", "src", "WebResponses.cpp")
    if not os.path.exists(responses_cpp):
        return
    with open(responses_cpp, "r", encoding="utf-8") as handle:
        text = handle.read()
    # Undo the earlier one-segment form in an already patched build directory.
    for previous in (
        "      bool drainedResponseSegment = false;\n",
        "          drainedResponseSegment = true;\n",
        """        // Bound flash-backed page streaming to one queued TCP segment. ACKs
        // pace subsequent callbacks without growing lwIP's in-flight pbuf set.
        if (drainedResponseSegment) break;
""",
    ):
        text = text.replace(previous, "", 1)
    if "drainedResponseSegment" in text:
        raise RuntimeError("ESPAsyncWebServer paced-stream state changed; review dependency")
    anchor = """      if (tcp_win == 0 || _state == RESPONSE_END) {
        break;  // no room left or no more data
      }
"""
    previous_bound = anchor + """      // Keep at most two segments unacknowledged, or one when heap is short.
      // A lone segment would wait for the receiver's delayed ACK every time.
      size_t const unacked = _in_flight + payloadlen;
      if (unacked >= 2 * ASYNC_RESPONCE_BUFF_SIZE || (unacked >= ASYNC_RESPONCE_BUFF_SIZE && ESP.getFreeHeap() < 40960)) {
        break;
      }
"""
    bounded = anchor + """      // Keep at most two segments unacknowledged. A lone segment would wait for
      // the receiver's delayed ACK every time. Use one while the engine is
      // active or heap is short.
      size_t const unacked = _in_flight + payloadlen;
      if (unacked >= 2 * ASYNC_RESPONCE_BUFF_SIZE ||
          (unacked >= ASYNC_RESPONCE_BUFF_SIZE && openTurbinePacePages())) {
        break;
      }
"""
    previous_heap = "(openTurbinePacePages() || ESP.getFreeHeap() < 40960)"
    text = text.replace(previous_bound, anchor, 1).replace(previous_heap, "openTurbinePacePages()", 1)
    declaration = "bool openTurbinePacePages();  // WebServer.cpp: engine active or heap short\n"
    text = text.replace("bool openTurbinePacePages();  // WebServer.cpp: true while the engine is active\n", "", 1)
    if declaration not in text:
        include_at = text.find("#include")
        if include_at < 0:
            raise RuntimeError("ESPAsyncWebServer WebResponses includes changed; review dependency")
        text = text[:include_at] + declaration + text[include_at:]
    if bounded not in text:
        if text.count(anchor) != 1:
            raise RuntimeError("ESPAsyncWebServer response loop changed; review dependency")
        text = text.replace(anchor, bounded, 1)
    # Count what lwIP really holds. An ACK event is lost when its allocation
    # fails; the event-based count then never returns to zero, and the response
    # stops for good while it keeps its buffer and file.
    counted = """  if (len) {
    ++_in_flight_credit;
    _in_flight -= std::min(len, _in_flight);
  }
"""
    measured = """  if (len) {
    ++_in_flight_credit;
  }
  size_t const lwip_space = request->client()->space();
  _in_flight = lwip_space < CONFIG_LWIP_TCP_SND_BUF_DEFAULT ? CONFIG_LWIP_TCP_SND_BUF_DEFAULT - lwip_space : 0;
  if (!_in_flight && !_in_flight_credit) {
    _in_flight_credit = 1;  // everything is acknowledged, so an ACK event was lost
  }
"""
    # A poll without new data must not count as a transmission: that restarted
    # the ACK timeout twice a second, so a dead connection was never closed.
    # A partly accepted buffer is data as well.
    for before, after in (
        ("""          _send_buffer_offset += added_len;
          break;
""", """          _send_buffer_offset += added_len;
          payloadlen += added_len;
          break;
"""),
        ("""    request->client()->send();
    _writtenLength += payloadlen;
""", """    if (payloadlen) {
      request->client()->send();
    }
    _writtenLength += payloadlen;
"""),
    ):
        if after not in text:
            if text.count(before) != 1:
                raise RuntimeError("ESPAsyncWebServer send step changed; review dependency")
            text = text.replace(before, after, 1)
    if measured not in text:
        if text.count(counted) != 1:
            raise RuntimeError("ESPAsyncWebServer in-flight count changed; review dependency")
        text = text.replace(counted, measured, 1)
    with open(responses_cpp, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def patch_async_webserver_deferred_drop(env):
    """Drop an HTTP request without destroying the active receive callback."""
    from pathlib import Path

    source_dir = Path(env.subst("$PROJECT_LIBDEPS_DIR")) / env["PIOENV"] / "ESPAsyncWebServer" / "src"
    header = source_dir / "ESPAsyncWebServer.h"
    request = source_dir / "WebRequest.cpp"
    if not header.is_file() or not request.is_file():
        return

    declaration = "  void dropResponseAfterReceive();\n"
    definition = """void AsyncWebServerRequest::dropResponseAfterReceive() {
  if (_sent || !_client) return;
  // Suppress the default response, then let the next idle poll close the
  // socket after both the HTTP parser and AsyncTCP receive callback return.
  _sent = true;
  _client->setRxTimeout(1);
}

"""
    for path, anchor, addition in (
        (header, "  void abort();\n", declaration),
        (request, "void AsyncWebServerRequest::abort() {\n", definition),
    ):
        text = path.read_text(encoding="utf-8")
        if addition in text:
            continue
        if text.count(anchor) != 1:
            raise RuntimeError(f"ESPAsyncWebServer request abort changed in {path.name}; review dependency")
        path.write_text(text.replace(anchor, addition + anchor, 1), encoding="utf-8", newline="\n")


patch_async_webserver_request(env)
patch_async_webserver_deferred_drop(env)
patch_asynctcp_accept_reserve(env)
patch_asynctcp_keep_final_events(env)
patch_async_webserver_accept(env)
patch_async_webserver_responses(env)
patch_async_webserver_header_retention(env)
patch_async_webserver_default_response_headers(env)
patch_asynctcp_graceful_close(env)
patch_async_webserver_finished_timeout(env)
patch_async_webserver_stream_buffer(env)
patch_async_webserver_final_stream_flush(env)
patch_async_webserver_paced_streaming(env)
