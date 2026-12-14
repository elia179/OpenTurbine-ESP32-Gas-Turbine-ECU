package main

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestPostRawChunkRetriesAmbiguousTransportFailure(t *testing.T) {
	attempts := 0
	client := &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		attempts++
		if attempts == 1 {
			return nil, errors.New("response lost")
		}
		return &http.Response{
			StatusCode: http.StatusAccepted,
			Status:     "202 Accepted",
			Body:       io.NopCloser(strings.NewReader(`{"ok":true,"replayed":true}`)),
			Header:     make(http.Header),
		}, nil
	})}
	if err := postRawChunkWithRetry(client, "http://ecu/api/firmware_chunk", []byte("chunk"), "", false); err != nil {
		t.Fatal(err)
	}
	if attempts != 2 {
		t.Fatalf("attempts=%d, want 2", attempts)
	}
}

func TestPostRawChunkDoesNotRetryBoardRejection(t *testing.T) {
	attempts := 0
	client := &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		attempts++
		return &http.Response{
			StatusCode: http.StatusLocked,
			Status:     "423 Locked",
			Body:       io.NopCloser(strings.NewReader(`{"error":"maintenance blocked"}`)),
			Header:     make(http.Header),
		}, nil
	})}
	if err := postRawChunkWithRetry(client, "http://ecu/api/firmware_chunk", []byte("chunk"), "", false); err == nil {
		t.Fatal("expected authoritative board rejection")
	}
	if attempts != 1 {
		t.Fatalf("attempts=%d, want 1", attempts)
	}
}

func TestPostRawChunkRequiresExplicitAcknowledgement(t *testing.T) {
	for _, body := range []string{"", "<html>reconnect</html>", "{}", "null", `{"ok":false,"error":"write failed"}`, `{"ok":"true"}`, `{"ok":true} trailing`} {
		t.Run(body, func(t *testing.T) {
			attempts := 0
			client := &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				attempts++
				return &http.Response{StatusCode: http.StatusAccepted, Status: "202 Accepted", Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
			})}
			if err := postRawChunkWithRetry(client, "http://ecu/api/firmware_chunk", []byte("chunk"), "", false); err == nil {
				t.Fatal("unconfirmed write treated as success")
			}
			if attempts != 1 {
				t.Fatalf("must not automatically repeat unconfirmed writes: attempts=%d", attempts)
			}
		})
	}
}

func TestUploadOnlyConfirmsFinalCommitOnOriginalECU(t *testing.T) {
	const ecu = "0123456789ab"
	for _, test := range []struct {
		name, reply, responseECU string
		accepted                 bool
	}{
		{"committed", `{"ok":true,"reboot":true}`, ecu, true},
		{"staged only", `{"ok":true}`, ecu, false},
		{"different ECU", `{"ok":true,"reboot":true}`, "0123456789ac", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			calls := 0
			client := &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				calls++
				headers := make(http.Header)
				headers.Set(updateECUHeader, test.responseECU)
				return &http.Response{StatusCode: 200, Header: headers, Body: io.NopCloser(strings.NewReader(test.reply))}, nil
			})}
			err := postRawChunkWithRetry(client, "http://ecu/api/firmware_chunk?ecu_id="+ecu, []byte("chunk"), ecu, true)
			if !test.accepted && !errors.Is(err, errUpdateUnconfirmed) {
				t.Fatalf("final reply should leave the outcome unconfirmed, got %v", err)
			}
			if (err == nil) != test.accepted || calls != 1 {
				t.Fatalf("err=%v calls=%d", err, calls)
			}
		})
	}
}
