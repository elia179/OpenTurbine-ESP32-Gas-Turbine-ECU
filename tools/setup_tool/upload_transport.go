package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const updateECUHeader = "X-OpenTurbine-ECU"

var errUpdateECU = errors.New("A different ECU is connected or the ECU could not be identified. Reconnect to the board that supplied the backup.")
var errUpdateUnconfirmed = errors.New("Upload outcome is unconfirmed. Reconnect to the original ECU and verify the installed files before retrying.")

func validUpdateECU(id string) bool {
	return len(id) == 12 && strings.IndexFunc(id, func(c rune) bool {
		return !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f')
	}) == -1
}

func checkUpdateECU(resp *http.Response, expected string, required bool) error {
	actual := resp.Header.Get(updateECUHeader)
	if expected != "" && actual != expected && (required || actual != "") {
		return errUpdateECU
	}
	return nil
}

func postFirmwareChunks(endpoint, path, ecu string, timeout time.Duration, progress func(done, total int64)) error {
	payload, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	client := &http.Client{Timeout: min(timeout, 20*time.Second)}
	const chunkSize = 8 * 1024
	for offset := 0; offset < len(payload); offset += chunkSize {
		end := offset + chunkSize
		if end > len(payload) {
			end = len(payload)
		}
		final := "0"
		if end == len(payload) {
			final = "1"
		}
		u := endpoint + "?offset=" + strconv.Itoa(offset) + "&final=" + final + "&ecu_id=" + ecu
		if err := postRawChunkWithRetry(client, u, payload[offset:end], ecu, end == len(payload)); err != nil {
			return err
		}
		if progress != nil {
			progress(int64(end), int64(len(payload)))
		}
	}
	return nil
}

func postWebAssetChunks(endpoint string, paths []string, ecu string, timeout time.Duration, progress func(done, total int64)) error {
	const chunkSize = 8 * 1024
	var total int64
	for _, path := range paths {
		st, err := os.Stat(path)
		if err != nil {
			return err
		}
		total += st.Size()
	}
	client := &http.Client{Timeout: min(timeout, 20*time.Second)}
	var completed int64
	for index, path := range paths {
		payload, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		for offset := 0; offset < len(payload); offset += chunkSize {
			end := offset + chunkSize
			if end > len(payload) {
				end = len(payload)
			}
			final := "0"
			if end == len(payload) {
				final = "1"
			}
			u := endpoint + "?name=" + url.QueryEscape(filepath.Base(path)) + "&offset=" + strconv.Itoa(offset) + "&final=" + final + "&ecu_id=" + ecu
			if index > 0 || offset > 0 {
				u += "&resume=1"
			}
			lastChunk := index == len(paths)-1 && end == len(payload)
			if err := postRawChunkWithRetry(client, u, payload[offset:end], ecu, lastChunk); err != nil {
				return err
			}
			completed += int64(end - offset)
			if progress != nil {
				progress(completed, total)
			}
		}
	}
	return nil
}

// A long Wi-Fi gap can expire the ECU's staged dashboard transfer. Only
// its explicit request to start a complete set permits one bounded restart;
// safety rejections and other HTTP failures must remain authoritative.
type chunkHTTPError struct {
	code         int
	status, body string
}

func (e *chunkHTTPError) Error() string {
	return fmt.Sprintf("board returned %s: %s", e.status, e.body)
}
func postWebAssetChunksWithRecovery(endpoint string, paths []string, ecu string, timeout time.Duration, safe func() error, report func(string), progress func(done, total int64)) error {
	for attempt := 0; attempt < 2; attempt++ {
		err := postWebAssetChunks(endpoint, paths, ecu, timeout, progress)
		if err == nil {
			return nil
		}
		var rejection *chunkHTTPError
		var body struct {
			Error   string `json:"error"`
			Restart bool   `json:"restart"`
		}
		expired := errors.As(err, &rejection) && json.Unmarshal([]byte(rejection.body), &body) == nil &&
			((rejection.code == http.StatusConflict && body.Restart) ||
				(rejection.code == http.StatusBadRequest && body.Error == "Web asset chunk rejected; upload the complete set again"))
		if attempt != 0 || !expired {
			return err
		}
		if safe == nil {
			return err
		}
		if safeErr := safe(); safeErr != nil {
			return fmt.Errorf("dashboard retry stopped by safety check: %w", safeErr)
		}
		if report != nil {
			report("Dashboard transfer was interrupted. Sending the complete dashboard set again; firmware will not be uploaded again.")
		}
	}
	return errors.New("dashboard transfer did not complete")
}

// The ECU's bounded upload endpoints are offset-idempotent. Retry only
// transport failures: a 4xx response is an authoritative safety/configuration
// rejection, while a missing response may mean the board already committed the
// range and should receive the exact same offset again.
func postRawChunkWithRetry(client *http.Client, endpoint string, payload []byte, ecu string, final bool) error {
	var lastErr error
	for attempt := 0; attempt < 5; attempt++ {
		req, err := http.NewRequest("POST", endpoint, bytes.NewReader(payload))
		if err != nil {
			return err
		}
		req.ContentLength = int64(len(payload))
		req.Header.Set("Content-Type", "application/octet-stream")
		resp, err := client.Do(req)
		if err != nil {
			lastErr = err
		} else {
			if err := checkUpdateECU(resp, ecu, false); err != nil {
				resp.Body.Close()
				if final {
					return errUpdateUnconfirmed
				}
				return err
			}
			respBody, readErr := io.ReadAll(io.LimitReader(resp.Body, 8192))
			resp.Body.Close()
			if readErr != nil {
				lastErr = readErr
			} else if resp.StatusCode < 200 || resp.StatusCode >= 300 {
				if final && attempt > 0 {
					return errUpdateUnconfirmed
				}
				return &chunkHTTPError{code: resp.StatusCode, status: resp.Status, body: strings.TrimSpace(string(respBody))}
			} else {
				var acknowledgement struct {
					OK     bool   `json:"ok"`
					Reboot bool   `json:"reboot"`
					Error  string `json:"error"`
				}
				if json.Unmarshal(respBody, &acknowledgement) != nil || !acknowledgement.OK || (final && !acknowledgement.Reboot) {
					if final {
						return errUpdateUnconfirmed
					}
					if acknowledgement.Error != "" {
						return fmt.Errorf("board did not confirm upload chunk: %s", acknowledgement.Error)
					}
					return errors.New("upload chunk outcome is unconfirmed: board returned no valid success acknowledgement; reconnect and verify the board before retrying")
				}
				return nil
			}
		}
		if attempt < 4 {
			time.Sleep(800 * time.Millisecond)
		}
	}
	if final {
		return errUpdateUnconfirmed
	}
	return fmt.Errorf("board upload connection failed after retries: %w", lastErr)
}
