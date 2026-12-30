"""Verify the pinned dependency patch without importing PlatformIO/SCons."""
import ast
from pathlib import Path
import tempfile
import unittest


class FakeEnvironment(dict):
    def subst(self, value):
        return self["root"]


def load_patch(name):
    script = Path(__file__).with_name("pio_s3_dynconfig.py")
    tree = ast.parse(script.read_text(encoding="utf-8"))
    function = next(node for node in tree.body if isinstance(node, ast.FunctionDef)
                    and node.name == name)
    namespace = {}
    exec(compile(ast.Module(body=[function], type_ignores=[]), str(script), "exec"), namespace)
    return namespace[name]


class AcceptReservePatchTests(unittest.TestCase):
    def setUp(self):
        self.patch = load_patch("patch_asynctcp_accept_reserve")
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.env = FakeEnvironment(root=self.directory.name, PIOENV="fixture")
        self.source = Path(self.directory.name) / "fixture/AsyncTCP/src/AsyncTCP.cpp"
        self.source.parent.mkdir(parents=True)

    def test_reserve_precedes_allocation_and_aborts_on_lwip_thread(self):
        self.source.write_text(
            "  auto server = reinterpret_cast<AsyncServer *>(arg);\n"
            "  AsyncClient *c = new (std::nothrow) AsyncClient(pcb);\n")
        self.patch(self.env)
        patched = self.source.read_text()
        self.assertLess(patched.index("heap_caps_get_free_size(dataMemory)"), patched.index("AsyncClient *c"))
        self.assertIn("tcp_abort(pcb);\n    return ERR_ABRT;", patched)
        self.patch(self.env)
        self.assertEqual(self.source.read_text(), patched)

    def test_upgrades_existing_broad_reserve_without_leaving_stale_code(self):
        self.source.write_text("""#if defined(ARDUINO) && defined(ESP32)
  // OpenTurbine: reserve Wi-Fi/lwIP heap before queueing an accept.
  if (ESP.getFreeHeap() < 32768 || ESP.getMaxAllocHeap() < 8192) {
    tcp_abort(pcb);
    return ERR_ABRT;
  }
#endif
  auto server = reinterpret_cast<AsyncServer *>(arg);
""")
        self.patch(self.env)
        text = self.source.read_text()
        self.assertNotIn("32768", text)
        self.assertEqual(text.count("minimumHeap = 8192, minimumBlock = 2048"), 1)
        # Classic: STOP and OFF must connect while a save holds the heap.
        self.assertIn("minimumHeap = 3072, minimumBlock = 768", text)
        # Instruction RAM must not count: with it the limit never applied.
        self.assertNotIn("if (ESP.getFreeHeap()", text)
        self.patch(self.env)
        self.assertEqual(text, self.source.read_text())

    def test_changed_dependency_requires_review(self):
        self.source.write_text("unrecognized accept implementation")
        with self.assertRaises(RuntimeError):
            self.patch(self.env)

    def test_missing_optional_library_is_untouched(self):
        self.patch(self.env)
        self.assertFalse(self.source.exists())


class KeepFinalEventsPatchTests(unittest.TestCase):
    """The end of a connection must reach the server even without memory."""

    HEADER = """struct tcp_pcb;
class AsyncTCP_detail;
class AsyncClient {
  tcp_pcb *_pcb;
};
class AsyncServer {
  tcp_pcb *_pcb;
};
"""
    SOURCE = """static size_t _remove_events_for_client(AsyncClient *client) {
    removed_event_chain = _async_queue.remove_if([=](lwip_tcp_event_packet_t &pkt) {
      return pkt.client == client;
    });
}
int8_t AsyncTCP_detail::tcp_recv() {
  if (!e) {
    async_tcp_log_e("Failed to allocate event packet");
    return ERR_MEM;
  }
  if (pb) {
}
void AsyncTCP_detail::tcp_error(void *arg, int8_t err) {
    // The pcb has already been freed by LwIP; do not attempt to clear the callbacks!
    _remove_events_for_client(client);
    client->_pcb = nullptr;
  }
  lwip_tcp_event_packet_t *e = new (std::nothrow) lwip_tcp_event_packet_t{LWIP_TCP_ERROR, client};
}
AsyncClient::~AsyncClient() {
  if (_pcb) {
    _close();
  }
}
int8_t AsyncTCP_detail::tcp_accept() {
      lwip_tcp_event_packet_t *e = new (std::nothrow) lwip_tcp_event_packet_t{LWIP_TCP_ACCEPT, c};
      if (e) {
      }
      c->_pcb = nullptr;
      tcp_abort(pcb);
      async_tcp_log_e("_accept failed: couldn't accept client");
}
"""

    def setUp(self):
        self.patch = load_patch("patch_asynctcp_keep_final_events")
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.env = FakeEnvironment(root=self.directory.name, PIOENV="fixture")
        library = Path(self.directory.name) / "fixture/AsyncTCP/src"
        library.mkdir(parents=True)
        self.header, self.source = library / "AsyncTCP.h", library / "AsyncTCP.cpp"
        self.header.write_text(self.HEADER)
        self.source.write_text(self.SOURCE)

    def test_error_event_is_reserved_before_the_client_is_accepted(self):
        self.patch(self.env)
        header, text = self.header.read_text(), self.source.read_text()
        self.assertEqual(header.count("*_reserved_error"), 1)
        self.assertLess(header.index("*_reserved_error"), header.index("class AsyncServer"))
        error = text[text.index("::tcp_error("):text.index("AsyncClient::~AsyncClient")]
        self.assertLess(error.index("client->_reserved_error"), error.index("new (std::nothrow)"))
        accept = text[text.index("::tcp_accept("):]
        self.assertLess(accept.index("c->_reserved_error = new"), accept.index("LWIP_TCP_ACCEPT"))
        self.assertIn("  delete _reserved_error;", text)

    def test_unqueued_fin_ends_the_connection_but_data_is_retried(self):
        self.patch(self.env)
        text = self.source.read_text()
        self.assertIn("if (!pb) {", text)
        self.assertIn("tcp_abort(pcb);\n      return ERR_ABRT;\n    }\n    return ERR_MEM;", text)

    def test_client_lost_before_accept_is_deleted(self):
        self.patch(self.env)
        text = self.source.read_text()
        self.assertIn("if (never_accepted) {", text)
        self.assertIn("_reset_tcp_callbacks(pcb, c);\n      c->_pcb = nullptr;\n      delete c;", text)

    def test_repeat_is_stable_and_a_changed_dependency_requires_review(self):
        self.patch(self.env)
        once = self.header.read_text(), self.source.read_text()
        self.patch(self.env)
        self.assertEqual(once, (self.header.read_text(), self.source.read_text()))
        self.source.write_text("unrecognized event handling")
        with self.assertRaises(RuntimeError):
            self.patch(self.env)


class AbandonedWebRequestPatchTests(unittest.TestCase):
    def test_expired_request_releases_transport_without_changing_ack_path(self):
        patch = load_patch("patch_async_webserver_request")
        with tempfile.TemporaryDirectory() as directory:
            env = FakeEnvironment(root=directory, PIOENV="fixture")
            library = Path(directory) / "fixture/ESPAsyncWebServer/src"
            library.mkdir(parents=True)
            (library / "ESPAsyncWebServer.h").touch()
            source = library / "WebRequest.cpp"
            source.write_text('''void AsyncWebServerRequest::_onPoll() {
  // os_printf("p\\n");
  if (_response && _client && _client->canSend()) {
    _response->_ack(this, 0, 0);
  }
}

void AsyncWebServerRequest::_onAck(size_t len, uint32_t time) {
  _response->_ack(this, len, time);
}

void AsyncWebServerRequest::_onError(int8_t error) {}

void AsyncWebServerRequest::_onTimeout(uint32_t time) {
  (void)time;
  // os_printf("TIMEOUT: %u, state: %s\\n", time, _client->stateToString());
  _client->close();
}
''')
            patch(env)
            text = source.read_text()
            normal, timeout = text.split("void AsyncWebServerRequest::_onTimeout", 1)
            self.assertIn("_response->_ack(this, len, time);", normal)
            self.assertNotIn("_client->abort();", normal)
            self.assertIn("_client->abort();", timeout)
            self.assertNotIn("_client->close();", timeout)
            patch(env)
            self.assertEqual(source.read_text(), text)
            # A later build runs both patches again on the finished file.
            timeout_patch = load_patch("patch_async_webserver_finished_timeout")
            timeout_patch(env)
            finished = source.read_text()
            self.assertEqual(finished.count("_client->setRxTimeout(10);"), 1)
            patch(env)
            timeout_patch(env)
            self.assertEqual(source.read_text(), finished)


if __name__ == "__main__":
    unittest.main()
