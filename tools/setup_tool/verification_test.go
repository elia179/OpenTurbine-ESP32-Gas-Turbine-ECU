//go:build windows

package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestVerificationProgressAndReadRetry(t *testing.T) {
	old := http.DefaultTransport
	defer func() { http.DefaultTransport = old }()
	calls := 0
	http.DefaultTransport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method != "GET" {
			t.Fatal("verification must never write")
		}
		body := `{"project":"OpenTurbine","firmware_version":"2.6.1","target":"esp32-s3","build_id":"test"}`
		status := 200
		if r.URL.Path == "/index.html" {
			calls++
			if calls == 1 {
				status = 503
				body = "booting"
			} else {
				body = "verified dashboard"
			}
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
	})
	var packed bytes.Buffer
	writer := gzip.NewWriter(&packed)
	writer.Write([]byte("verified dashboard"))
	writer.Close()
	file := filepath.Join(t.TempDir(), "index.html.gz")
	os.WriteFile(file, packed.Bytes(), 0600)
	messages := []string{}
	err := verifyUpdatedECUWithProgress("2.6.1", "esp32-s3", "test", []string{file}, "", func(s string) { messages = append(messages, s) })
	if err != nil {
		t.Fatal(err)
	}
	log := strings.Join(messages, "\n")
	for _, text := range []string{"firmware version", "Checking dashboard file 1 of 1", "Retrying 2/3", "Verified dashboard file 1 of 1"} {
		if !strings.Contains(log, text) {
			t.Fatalf("missing %q: %s", text, log)
		}
	}
	if calls != 2 {
		t.Fatalf("expected one read retry, got %d calls", calls)
	}
}

func TestVerificationRejectsWrongIdentityWithoutAssetRequests(t *testing.T) {
	old := http.DefaultTransport
	defer func() { http.DefaultTransport = old }()
	calls := 0
	http.DefaultTransport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"project":"Other","firmware_version":"2.6.1"}`)), Header: make(http.Header)}, nil
	})
	if verifyUpdatedECU("2.6.1", "esp32-s3", "test", []string{"must-not-read.gz"}) == nil {
		t.Fatal("wrong device accepted")
	}
	if calls != 1 {
		t.Fatal("identity mismatch must not be retried or followed by uploads")
	}
}

func TestVerificationNeverAcceptsOrRetriesMismatchedAsset(t *testing.T) {
	old := http.DefaultTransport
	defer func() { http.DefaultTransport = old }()
	assetReads := 0
	http.DefaultTransport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method != "GET" {
			t.Fatal("verification attempted a write")
		}
		body := `{"project":"OpenTurbine","firmware_version":"2.6.1","target":"esp32-s3","build_id":"test"}`
		if r.URL.Path == "/index.html" {
			assetReads++
			body = "stale dashboard"
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
	})
	var packed bytes.Buffer
	writer := gzip.NewWriter(&packed)
	writer.Write([]byte("current dashboard"))
	writer.Close()
	file := filepath.Join(t.TempDir(), "index.html.gz")
	if err := os.WriteFile(file, packed.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	err := verifyUpdatedECU("2.6.1", "esp32-s3", "test", []string{file})
	if err == nil || !strings.Contains(err.Error(), "does not match") {
		t.Fatalf("mismatched asset accepted: %v", err)
	}
	if assetReads != 1 {
		t.Fatalf("mismatched bytes were retried %d times", assetReads)
	}
}

func TestReconnectWaitsForReadyIdentity(t *testing.T) {
	old := http.DefaultTransport
	defer func() { http.DefaultTransport = old }()
	calls := 0
	http.DefaultTransport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		status, body := 200, `{"project":"OpenTurbine"}`
		if calls == 1 {
			status, body = 503, "restarting"
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
	})
	messages := []string{}
	if err := waitForECUWithProgress(5*time.Second, func(s string) { messages = append(messages, s) }); err != nil {
		t.Fatal(err)
	}
	if calls != 2 || len(messages) != 2 {
		t.Fatalf("expected readiness retry and progress: %d requests, %d messages", calls, len(messages))
	}
}

func TestReconnectRejectsHTTPErrorAndOtherDevice(t *testing.T) {
	old := http.DefaultTransport
	defer func() { http.DefaultTransport = old }()
	for _, tc := range []struct {
		status int
		body   string
	}{{503, `{"project":"OpenTurbine"}`}, {200, `{"project":"Other"}`}} {
		http.DefaultTransport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body)), Header: make(http.Header)}, nil
		})
		if waitForECU(5*time.Millisecond) == nil {
			t.Fatal("not-ready device accepted")
		}
	}
}

func TestAutomaticReconnectWaitsForInstalledBuild(t *testing.T) {
	old := http.DefaultTransport
	defer func() { http.DefaultTransport = old }()
	calls := 0
	http.DefaultTransport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method != "GET" || r.URL.Path != "/api/device_info" {
			t.Fatal("reconnect must only read identity")
		}
		calls++
		build := "old-build"
		if calls > 1 {
			build = "new-build"
		}
		ready := "true"
		if calls == 2 {
			ready = "false"
		}
		body := `{"project":"OpenTurbine","firmware_version":"2.6.1-dev","target":"esp32s3dev","build_id":"` + build + `","ota_allowed":` + ready + `}`
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
	})
	if err := waitForUpdatedECUWithProgress(8*time.Second, "2.6.1-dev", "esp32s3dev", "new-build", "", nil); err != nil {
		t.Fatal(err)
	}
	if calls != 3 {
		t.Fatalf("old firmware was accepted or readiness was not retried: %d reads", calls)
	}
}

func TestAutomaticReconnectRejectsWrongFirmwareIdentity(t *testing.T) {
	old := http.DefaultTransport
	defer func() { http.DefaultTransport = old }()
	for _, identity := range []firmwareIdentity{
		{Project: "Other", Version: "2.6.1-dev", Target: "esp32dev", BuildID: "new", OTAAllowed: true},
		{Project: "OpenTurbine", Version: "2.6.0", Target: "esp32dev", BuildID: "new", OTAAllowed: true},
		{Project: "OpenTurbine", Version: "2.6.1-dev", Target: "esp32s3dev", BuildID: "new", OTAAllowed: true},
		{Project: "OpenTurbine", Version: "2.6.1-dev", Target: "esp32dev", BuildID: "old", OTAAllowed: true},
		{Project: "OpenTurbine", Version: "2.6.1-dev", Target: "esp32dev", BuildID: "new", OTAAllowed: false},
	} {
		data, _ := json.Marshal(identity)
		http.DefaultTransport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
			if r.Method != "GET" {
				t.Fatal("reconnect must never upload")
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(data)), Header: make(http.Header)}, nil
		})
		if waitForUpdatedECUWithProgress(5*time.Millisecond, "2.6.1-dev", "esp32dev", "new", "", nil) == nil {
			t.Fatalf("accepted wrong identity: %+v", identity)
		}
	}
}

func TestVerificationHonorsCancelledDeadline(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	old := http.DefaultTransport
	defer func() { http.DefaultTransport = old }()
	http.DefaultTransport = roundTripFunc(func(r *http.Request) (*http.Response, error) { return nil, context.Canceled })
	if _, err := readVerificationURL(ctx, "http://192.168.4.1/api/device_info", "", nil); err == nil {
		t.Fatal("cancelled context accepted")
	}
}

func TestCurrentPCBProfileContainer(t *testing.T) {
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	pkg := &Package{Root: root, Manifest: Manifest{Version: "2.7.0", PCBProfileMaxFormatMajor: 2, Targets: map[string]ManifestTarget{
		"esp32s3dev": {PCBProfile: PCBProfilePartition{Address: "0x610000", Size: 65536}},
	}}}
	pkg.Manifest.Version = "2.6.0"
	if _, _, err := buildCustomPCBProfile(pkg, "esp32s3dev", filepath.Join(root, "pcb_profiles", "official", "openturbine-s3-20261102.otpcb.json")); err == nil {
		t.Fatal("new profile accepted with old firmware")
	}
	pkg.Manifest.Version = "2.7.0"
	path, _, err := buildCustomPCBProfile(pkg, "esp32s3dev", filepath.Join(root, "pcb_profiles", "official", "openturbine-s3-20261102.otpcb.json"))
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(path)
	bytes, err := os.ReadFile(path)
	if err != nil || len(bytes) < 100 {
		t.Fatal("profile container missing", err)
	}
}

func TestCurrentPCBRejectsInvalidIndicatorEndpoints(t *testing.T) {
	root, _ := filepath.Abs("../..")
	source, err := os.ReadFile(filepath.Join(root, "pcb_profiles", "official", "openturbine-s3-20261102.otpcb.json"))
	if err != nil {
		t.Fatal(err)
	}
	pkg := &Package{Root: root, Manifest: Manifest{Version: "2.7.0", PCBProfileMaxFormatMajor: 2, Targets: map[string]ManifestTarget{
		"esp32s3dev": {PCBProfile: PCBProfilePartition{Address: "0x610000", Size: 65536}},
	}}}
	for _, tc := range []string{"shared-channel", "missing-device", "missing-gpio"} {
		t.Run(tc, func(t *testing.T) {
			var profile map[string]any
			if err := json.Unmarshal(source, &profile); err != nil {
				t.Fatal(err)
			}
			var led map[string]any
			for _, row := range profile["ports"].([]any) {
				p := row.(map[string]any)
				if p["id"] == "status_led" {
					led = p["modes"].([]any)[0].(map[string]any)
				}
			}
			if led == nil {
				t.Fatal("missing default status connector")
			}
			switch tc {
			case "shared-channel":
				led["channel"] = float64(7)
			case "missing-device":
				led["device"] = "not_fitted"
			case "missing-gpio":
				delete(led, "device")
				delete(led, "channel")
			}
			mutated, _ := json.Marshal(profile)
			path := filepath.Join(t.TempDir(), "profile.json")
			if err := os.WriteFile(path, mutated, 0600); err != nil {
				t.Fatal(err)
			}
			if _, _, err := buildCustomPCBProfile(pkg, "esp32s3dev", path); err == nil {
				t.Fatal("invalid indicator endpoint accepted")
			}
		})
	}
}

func TestProtectedPowerStageContracts(t *testing.T) {
	root, _ := filepath.Abs("../..")
	source, err := os.ReadFile(filepath.Join(root, "pcb_profiles", "official", "openturbine-s3-20261102.otpcb.json"))
	if err != nil {
		t.Fatal(err)
	}
	for _, fault := range []string{"drv8353s", "drv8353s-old-package", "drv8353h", "old-package", "old-format", "duplicate", "no-heartbeat", "wrong-device", "wrong-spi", "fast-i2c", "high-frequency"} {
		t.Run(fault, func(t *testing.T) {
			var doc map[string]any
			if err := json.Unmarshal(source, &doc); err != nil {
				t.Fatal(err)
			}
			pkg := &Package{Root: root, Manifest: Manifest{Version: "2.7.0", PCBProfileMaxFormatMajor: 2, Targets: map[string]ManifestTarget{"esp32s3dev": {PCBProfile: PCBProfilePartition{Address: "0x610000", Size: 65536}}}}}
			fixed := doc["fixed_functions"].(map[string]any)
			power := fixed["power_stage"].(map[string]any)
			switch fault {
			case "drv8353s", "drv8353s-old-package":
				power["driver"] = "drv8353s"
				pkg.Manifest.PCBProfileDRV8353S = fault == "drv8353s"
			case "drv8353h":
				power["driver"] = "drv8353h"
			case "old-package":
				pkg.Manifest.PCBProfileMaxFormatMajor = 0
			case "old-format":
				doc["format_version"].(map[string]any)["major"] = float64(1)
			case "duplicate":
				power["inh_gpio"].([]any)[1] = power["inh_gpio"].([]any)[0]
			case "no-heartbeat":
				fixed["output_enable"].(map[string]any)["mode"] = "static"
			case "wrong-device":
				power["control_device"] = "io"
			case "wrong-spi":
				power["spi_bus"] = "missing"
			case "fast-i2c":
				doc["buses"].([]any)[0].(map[string]any)["frequency_hz"] = float64(400000)
			case "high-frequency":
				power["maximum_pwm_hz"] = float64(100000)
			}
			data, _ := json.Marshal(doc)
			path := filepath.Join(t.TempDir(), "profile.json")
			if err := os.WriteFile(path, data, 0600); err != nil {
				t.Fatal(err)
			}
			compiled, _, err := buildCustomPCBProfile(pkg, "esp32s3dev", path)
			if compiled != "" {
				t.Cleanup(func() {
					if err := os.Remove(compiled); err != nil {
						t.Error(err)
					}
				})
			}
			if fault == "drv8353s" && err != nil {
				t.Fatalf("DRV8353S profile rejected: %v", err)
			} else if fault != "drv8353s" && err == nil {
				t.Fatal("unsafe power contract accepted")
			}
		})
	}
}
