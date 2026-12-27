//go:build windows

package main

import (
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unsafe"
)

// renderFrame draws the current screen the same way the window does and
// returns its pixels. Set OT_RENDER_DIR to keep the pictures for review.
func renderFrame(t *testing.T, ui *NativeUI, w, h, dpi int) *image.RGBA {
	t.Helper()
	pw, ph := scaleForDPI(w, dpi), scaleForDPI(h, dpi)
	type bitmapInfo struct {
		size                  uint32
		width, height         int32
		planes, bits          uint16
		compression, image    uint32
		xPels, yPels          int32
		used, important, quad uint32
	}
	info := bitmapInfo{width: int32(pw), height: -int32(ph), planes: 1, bits: 32}
	info.size = 40
	hdc, _, _ := procCreateCompatibleDC.Call(0)
	var bits unsafe.Pointer
	bitmap, _, _ := gdi32.NewProc("CreateDIBSection").Call(hdc, uintptr(unsafe.Pointer(&info)), 0, uintptr(unsafe.Pointer(&bits)), 0, 0)
	if bitmap == 0 {
		t.Fatal("could not create the test bitmap")
	}
	old, _, _ := procSelectObject.Call(hdc, bitmap)
	procSetMapMode.Call(hdc, 8)
	procSetWindowExtEx.Call(hdc, 96, 96, 0)
	procSetViewportExtEx.Call(hdc, uintptr(dpi), uintptr(dpi), 0)
	paintDPI = dpi
	ui.render(hdc, w, h)
	gdi32.NewProc("GdiFlush").Call()
	out := image.NewRGBA(image.Rect(0, 0, pw, ph))
	for i, v := range unsafe.Slice((*uint32)(bits), pw*ph) {
		out.SetRGBA(i%pw, i/pw, color.RGBA{byte(v >> 16), byte(v >> 8), byte(v), 255})
	}
	procSelectObject.Call(hdc, old)
	procDeleteObject.Call(bitmap)
	procDeleteDC.Call(hdc)
	paintDPI = 96
	return out
}

func testUI() *NativeUI {
	startGdiplus()
	ui := &NativeUI{app: &App{}}
	ui.createResources()
	return ui
}

type renderCase struct {
	name string
	want []string // actions that must be reachable without scrolling
	set  func(ui *NativeUI)
}

func renderCases() []renderCase {
	job := func(screen screenKind, mode, title, body, detail, primary string, step, total, progress int) func(*NativeUI) {
		return func(ui *NativeUI) {
			ui.screen, ui.mode, ui.title, ui.body, ui.detail = screen, mode, title, body, detail
			if screen != screenDone && screen != screenError {
				ui.subtitle = subtitleForMode(mode)
			}
			ui.primary, ui.step, ui.totalSteps, ui.progress = primary, step, total, progress
		}
	}
	safety := func(mode string) func(*NativeUI) {
		return func(ui *NativeUI) {
			ui.showSafety(mode)
			ui.applyPending()
		}
	}
	return []renderCase{
		{"home", []string{"new"}, func(ui *NativeUI) {
			ui.homeSubtitle = "OpenTurbine 2.9.0 is downloaded and verified. Choose what matches your board."
			ui.showHome()
		}},
		{"preparing", nil, func(ui *NativeUI) { ui.showPreparing() }},
		{"prepare-failed", []string{"retryPrepare", "choosePackage"}, func(ui *NativeUI) {
			job(screenError, "", "Setup files not ready", "The tool could not prepare the required OpenTurbine files.\n\nStay connected to your normal internet Wi-Fi and click Retry.", "no such host", "Retry", 0, 0, 0)(ui)
			ui.secondary = "Choose package"
		}},
		{"safety-install", []string{"back", "start"}, safety("new")},
		{"safety-update", []string{"back", "start"}, safety("update")},
		{"plug-in", []string{"cancelWait", "continue"}, job(screenWait, "new", "Plug in the board", "Connect the board with a USB data cable, then click Board connected, continue.\n\nThe tool will identify its chip and COM port. If several boards are connected, you can choose which one to install. Nothing is erased during detection.", "Keep USB connected. Most boards reset automatically; BOOT instructions appear only if detection needs help.", "Board connected, continue", 2, 7, 20)},
		{"driver-help", []string{"cancelUSB", "driverCP210x", "driverWCH", "retryUSB"}, func(ui *NativeUI) {
			job(screenDriverHelp, "new", "Board not found", boardNotFoundHelp+"\n\nInstall the driver that matches the board.", "No serial COM port was found for the board.", "", 0, 0, 0)(ui)
			ui.driverChoices = []driverChoice{{Kind: driverCP210x, Label: "Official CP210x driver"}, {Kind: driverWCH, Label: "Official WCH driver"}}
		}},
		{"boards", []string{"selectBoard:0", "selectBoard:1", "rescanUSB", "cancelUSB"}, func(ui *NativeUI) {
			job(screenBoardChoice, "new", "Choose the board to flash", "", "", "", 0, 0, 0)(ui)
			ui.boards = []detectedBoard{{"COM3", "esp32dev", "ESP32-D0WD-V3"}, {"COM7", "esp32s3dev", "ESP32-S3 (QFN56)"}}
		}},
		{"hardware", []string{"pcbProfile:dev", "pcbProfileContinue", "cancelUSB"}, func(ui *NativeUI) {
			job(screenPCBProfileChoice, "new", "Which board is this?", "", "", "", 0, 0, 0)(ui)
			ui.pcbChoices = []pcbProfileChoice{
				{"ESP32 development board", "For a plain ESP32/ESP32-S3 development board. Choose pins and connected devices in Hardware after installation.", "pcbProfile:dev", true},
				{"ESP32-S3 N8R2 development board", "For a module marked N8R2: 8 MB flash and 2 MB Quad PSRAM. No PCB profile; choose connections in Hardware.", "pcbProfile:dev-n8r2", true},
				{"Official OpenTurbine PCB", "No official profile for this ESP chip is included in this setup package.", "", false},
				{"Custom PCB profile…", "Choose the .otpcb.json file supplied with a third-party or self-designed PCB. The file must match the detected ESP chip.", "pcbProfileCustom", true},
			}
			ui.selectedPCBProfile = "pcbProfile:dev"
		}},
		{"confirm-erase", []string{"cancelWait", "continue"}, job(screenWait, "new", "Confirm complete erase", "Found ESP32-S3 on COM7.\nSelected hardware: ESP32 development board.\n\n## Everything on this board will be erased\n• Settings, calibration, logs, Wi-Fi details and any previous PCB profile are deleted.\n• No backup is made. A fresh OpenTurbine is then installed.", "This is the last question before erasing. Cancel if you wanted to update, keep the setup or make a backup first.", eraseButtonLabel, 5, 7, 52)},
		{"writing", []string{"details", "copyLog"}, job(screenRunning, "new", "Writing and verifying, 45%", "Writing OpenTurbine to ESP32-S3 on COM7.\n\nDo not unplug USB or power.", "Each installed image is checked before installation completes.", "", 6, 7, 77)},
		{"details", []string{"details", "copyLog"}, func(ui *NativeUI) {
			job(screenRunning, "update", "Updating dashboard", "Sending dashboard files to the OpenTurbine board... 40%", "Keep this computer connected to the board Wi-Fi until this finishes.", "", 8, 9, 86)(ui)
			ui.showDetails = true
			for i := 0; i < 30; i++ {
				ui.logs = append(ui.logs, fmt.Sprintf("2026-12-28 10:15:%02d  Step %d finished", i, i))
			}
		}},
		{"done", []string{"openDashboard", "home", "openBackup"}, func(ui *NativeUI) {
			job(screenDone, "update", "Update complete", "Verified OpenTurbine 2.9.0 for ESP32-S3.\nFirmware identity and all 12 dashboard files match the update package.", "Keep fuel disconnected until Hardware, Controllers, Calibration, Safety and Sequence have been checked.", "", 0, 0, 100)(ui)
			ui.backupPath = `C:\Users\Name\Documents\OpenTurbine\Backups\2026-12-28_101500\engine.json`
		}},
		{"failed", []string{"home", "openBackup"}, job(screenError, "new", "Could not finish", "The COM port is in use by another program. Close serial monitors and try again.\n\nNo update is running now. You can go back to the start screen and try again.", "Support log:\nC:\\Users\\Name\\AppData\\Local\\OpenTurbine\\update_log.txt", "", 0, 0, 0)},
	}
}

func TestEveryScreenKeepsItsActionsVisibleAndApart(t *testing.T) {
	directory := os.Getenv("OT_RENDER_DIR")
	for _, c := range renderCases() {
		for _, size := range [][3]int{{1064, 701, 96}, {1008, 560, 96}, {584, 481, 96}, {900, 700, 144}} {
			name := fmt.Sprintf("%s-%dx%d@%d", c.name, size[0], size[1], size[2])
			t.Run(name, func(t *testing.T) {
				ui := testUI()
				c.set(ui)
				frame := renderFrame(t, ui, size[0], size[1], size[2])
				if directory != "" {
					file, err := os.Create(filepath.Join(directory, name+".png"))
					if err != nil {
						t.Fatal(err)
					}
					defer file.Close()
					if err := png.Encode(file, frame); err != nil {
						t.Fatal(err)
					}
				}
				seen := map[string]bool{}
				for i, z := range ui.zones {
					seen[z.action] = true
					if z.r.left < 0 || z.r.top < topBarHeight || int(z.r.right) > size[0] || int(z.r.bottom) > size[1] {
						t.Errorf("%s is outside the window: %+v", z.action, z.r)
					}
					for _, other := range ui.zones[i+1:] {
						if z.r.left < other.r.right && other.r.left < z.r.right && z.r.top < other.r.bottom && other.r.top < z.r.bottom {
							t.Errorf("%s overlaps %s", z.action, other.action)
						}
					}
				}
				for _, action := range c.want {
					if !seen[action] && ui.scrollMax == 0 {
						t.Errorf("%s has no button", action)
					}
				}
			})
		}
	}
}

// The bottom bar never scrolls, so the way forward and back is always there.
func TestActionBarStaysVisibleOnTheSmallestWindow(t *testing.T) {
	bar := map[string]bool{"back": true, "start": true, "cancelWait": true, "continue": true, "retryPrepare": true, "cancelUSB": true, "retryUSB": true, "home": true}
	for _, c := range renderCases() {
		ui := testUI()
		c.set(ui)
		renderFrame(t, ui, 584, 481, 96)
		for _, action := range c.want {
			if !bar[action] {
				continue
			}
			found := false
			for _, z := range ui.zones {
				found = found || z.action == action
			}
			if !found {
				t.Errorf("%s: %s is not visible", c.name, action)
			}
		}
	}
}

func TestEnterNeedsADeliberateFocus(t *testing.T) {
	ui := testUI()
	ui.showSafety("new")
	ui.applyPending()
	renderFrame(t, ui, 900, 700, 96)
	if ui.handleKey(vkReturn) || ui.activeJob != nil {
		t.Fatal("Enter must do nothing until a button has been chosen with Tab")
	}
	ui.moveFocus(false)
	if ui.focusAction != "back" {
		t.Fatalf("first Tab must reach the way back, got %q", ui.focusAction)
	}
	ui.update(uiUpdate{screen: screenWait, title: "Confirm complete erase", primary: eraseButtonLabel})
	ui.applyPending()
	if ui.focusAction != "" {
		t.Fatal("a new screen must not keep the previous focus")
	}
}

func TestRichTextMarkup(t *testing.T) {
	lines := parseRich("## Heading\n• one\n1. two\n\n\nplain")
	var kinds []string
	for _, l := range lines {
		kinds = append(kinds, l.kind)
	}
	if got := strings.Join(kinds, ","); got != "heading,bullet,number,gap,text" {
		t.Fatalf("unexpected layout: %s", got)
	}
}

func TestLongPathsWrapAfterABackslash(t *testing.T) {
	fits := func(part string) bool { return len(part) <= 12 }
	if got := breakLongWords(`Saved in C:\Users\Name\engine-backup.json`, fits); got != "Saved in C:\\Users\\\nName\\\nengine-backu\np.json" {
		t.Fatalf("unexpected wrap: %q", got)
	}
}
