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
        self.assertLess(patched.index("ESP.getFreeHeap()"), patched.index("AsyncClient *c"))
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
        self.assertIn("minimumHeap = 8192, minimumBlock = 2048", text)
        self.assertIn("minimumHeap = 16384, minimumBlock = 4096", text)
        self.patch(self.env)
        self.assertEqual(text, self.source.read_text())

    def test_changed_dependency_requires_review(self):
        self.source.write_text("unrecognized accept implementation")
        with self.assertRaises(RuntimeError):
            self.patch(self.env)

    def test_missing_optional_library_is_untouched(self):
        self.patch(self.env)
        self.assertFalse(self.source.exists())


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


if __name__ == "__main__":
    unittest.main()
