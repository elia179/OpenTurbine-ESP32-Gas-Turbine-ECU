//go:build windows

package main

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
	"unsafe"
)

const (
	appVersion                  = "0.9.0"
	packageCompatibilityVersion = "0.8.0"
	requiredPackageSchema       = 5
	appTitle                    = "OpenTurbine Setup Tool"
	homeTitle                   = "What do you want to do?"
	ecuBaseURL                  = "http://192.168.4.1"
	defaultPackageURL           = "https://github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU/releases/latest/download/OpenTurbine_Recommended.zip"
	eraseButtonLabel            = "Erase board and install"
	cleanSafetyButtonLabel      = "Continue to board selection"
	updateSafetyButtonLabel     = "Continue with safe update"
	maxPackageDownloadBytes     = int64(512 << 20)
	maxPackageEntries           = 4096
	maxPackageFileBytes         = int64(128 << 20)
	maxPackageExpandedBytes     = int64(768 << 20)
)

var webAssets = []string{
	"app.js.gz",
	"calibration.html.gz",
	"controllers.html.gz",
	"hardware.html.gz",
	"index.html.gz",
	"log.html.gz",
	"sequence.html.gz",
	"style.css.gz",
	"system.html.gz",
	"tools.html.gz",
	"theme.js.gz",
	"ui_dialog.js.gz",
}

type AppConfig struct {
	PackageURL string `json:"package_url"`
}

type Manifest struct {
	PCBProfileMaxFormatMajor int                       `json:"pcb_profile_max_format_major"`
	PCBProfileDRV8353S       bool                      `json:"pcb_profile_drv8353s"`
	Project                  string                    `json:"project"`
	Version                  string                    `json:"version"`
	Recommended              bool                      `json:"recommended"`
	PackageSchema            int                       `json:"package_schema"`
	SetupToolVersion         string                    `json:"setup_tool_version"`
	MinimumSetupToolVersion  string                    `json:"minimum_setup_tool_version"`
	SourceCommit             string                    `json:"source_commit"`
	Targets                  map[string]ManifestTarget `json:"targets"`
	FirmwareOTA              string                    `json:"firmware_ota"`
	WebAssets                string                    `json:"web_assets"`
}

type ManifestTarget struct {
	Chip           string              `json:"chip"`
	USBFlash       []FlashEntry        `json:"usb_flash"`
	FirmwareOTA    string              `json:"firmware_ota"`
	WebAssets      string              `json:"web_assets"`
	PCBProfile     PCBProfilePartition `json:"pcb_profile"`
	BuildID        string              `json:"build_id"`
	FirmwareSHA256 string              `json:"firmware_sha256"`
}

type PCBProfilePartition struct {
	Address          string               `json:"address"`
	Size             int                  `json:"size"`
	OfficialProfiles []ManifestPCBProfile `json:"official_profiles"`
}

type ManifestPCBProfile struct {
	FirmwareTarget string `json:"firmware_target"`
	ID             string `json:"id"`
	Name           string `json:"name"`
	Revision       string `json:"revision"`
	File           string `json:"file"`
	SHA256         string `json:"sha256"`
}

type FlashEntry struct {
	Address      string `json:"address"`
	File         string `json:"file"`
	Target       string `json:"target"`
	Bytes        int64  `json:"bytes"`
	SHA256       string `json:"sha256"`
	Version      string `json:"version"`
	BuildID      string `json:"build_id"`
	SourceCommit string `json:"source_commit"`
}

type sourcePCBProfile struct {
	Format        string `json:"format"`
	FormatVersion struct {
		Major int `json:"major"`
		Minor int `json:"minor"`
	} `json:"format_version"`
	Board struct {
		ID           string `json:"id"`
		Name         string `json:"name"`
		Revision     string `json:"revision"`
		Manufacturer string `json:"manufacturer"`
		Description  string `json:"description"`
	} `json:"board"`
	Target struct {
		Chip string `json:"chip"`
	} `json:"target"`
	Buses []struct {
		ID          string         `json:"id"`
		Kind        string         `json:"kind"`
		Pins        map[string]int `json:"pins"`
		FrequencyHz int            `json:"frequency_hz"`
	} `json:"buses"`
	Devices []struct {
		ID      string `json:"id"`
		Driver  string `json:"driver"`
		Bus     string `json:"bus"`
		Address *int   `json:"address"`
		Select  struct {
			GPIO *int `json:"gpio"`
		} `json:"select"`
	} `json:"devices"`
	FixedFunctions struct {
		StatusLED    *pcbFixedOutput `json:"status_led"`
		FaultLED     *pcbFixedOutput `json:"fault_led"`
		OutputEnable *pcbFixedOutput `json:"output_enable"`
		PowerStage   *struct {
			Driver        string `json:"driver"`
			ControlDevice string `json:"control_device"`
			SPIBus        string `json:"spi_bus"`
			INH           []int  `json:"inh_gpio"`
			SPIHz         int    `json:"spi_hz"`
			MaximumPWMHz  int    `json:"maximum_pwm_hz"`
		} `json:"power_stage"`
		Buzzer *struct {
			GPIO       int      `json:"gpio"`
			ActiveHigh *bool    `json:"active_high"`
			SafeDemand *float64 `json:"safe_demand"`
		} `json:"buzzer"`
		ServoOutputEnable *struct {
			GPIO       int      `json:"gpio"`
			ActiveHigh *bool    `json:"active_high"`
			SafeDemand *float64 `json:"safe_demand"`
		} `json:"servo_output_enable"`
		SupplyVoltage *struct {
			GPIO        int     `json:"gpio"`
			Divider     float64 `json:"divider"`
			ReferenceMV float64 `json:"reference_mv"`
			Label       string  `json:"label"`
		} `json:"supply_voltage"`
		ClusterSerial *struct {
			Bus string `json:"bus"`
		} `json:"cluster_serial"`
		MAVLink *struct {
			Bus string `json:"bus"`
		} `json:"mavlink"`
	} `json:"fixed_functions"`
	Ports []struct {
		ID          string `json:"id"`
		Label       string `json:"label"`
		Connector   string `json:"connector"`
		Description string `json:"description"`
		Modes       []struct {
			ID          string `json:"id"`
			Adapter     string `json:"adapter"`
			Device      string `json:"device"`
			Channel     int    `json:"channel"`
			ActiveHigh  *bool  `json:"active_high"`
			Pull        string `json:"pull"`
			PullControl *struct {
				Device     string `json:"device"`
				Channel    int    `json:"channel"`
				ActiveHigh *bool  `json:"active_high"`
			} `json:"pull_control"`
			SafeDemand  *float64 `json:"safe_demand"`
			ReferenceMV float64  `json:"reference_mv"`
			Default     struct {
				ID      string `json:"id"`
				Name    string `json:"name"`
				Role    string `json:"role"`
				Purpose string `json:"purpose"`
			} `json:"default"`
			Endpoint struct {
				GPIO *int `json:"gpio"`
			} `json:"endpoint"`
		} `json:"modes"`
	} `json:"ports"`
}

type pcbFixedOutput struct {
	Mode        string   `json:"mode"`
	FrequencyHz int      `json:"frequency_hz"`
	GPIO        *int     `json:"gpio"`
	Device      string   `json:"device"`
	Channel     int      `json:"channel"`
	ActiveHigh  *bool    `json:"active_high"`
	Type        string   `json:"type"`
	SafeDemand  *float64 `json:"safe_demand"`
}

type pcbTargetCatalog struct {
	Chip          string `json:"chip"`
	GPIO          []int  `json:"gpio"`
	InputOnlyGPIO []int  `json:"input_only_gpio"`
	StrappingGPIO []int  `json:"strapping_gpio"`
}

type Package struct {
	Root      string
	Manifest  Manifest
	Temporary bool
}

func (p *Package) cleanup() {
	if p != nil && p.Temporary && p.Root != "" {
		_ = os.RemoveAll(p.Root)
		p.Root = ""
	}
}

type driverChoice struct {
	Kind  driverKind
	Label string
}

type pcbProfileChoice struct {
	Label   string
	Detail  string
	Action  string
	Enabled bool
}

type detectedBoard struct {
	Port, Target, Chip string
}

type App struct {
	workDir      string
	config       AppConfig
	packageMu    sync.Mutex
	packageReady *Package
}

type Job struct {
	app        *App
	mode       string
	continueCh chan struct{}
	cancelCh   chan struct{}
	actionCh   chan string
	backupPath string
	logs       []string
	mu         sync.Mutex
}

func main() {
	runtime.LockOSThread()
	setProcessDPIAware()
	app := newApp()
	defer func() {
		app.packageMu.Lock()
		defer app.packageMu.Unlock()
		app.packageReady.cleanup()
	}()
	runGUI(app)
}

func newApp() *App {
	dir := setupToolDataDir()
	_ = os.MkdirAll(dir, 0755)
	cfg := AppConfig{PackageURL: defaultPackageURL}
	exe, _ := os.Executable()
	if exe != "" {
		p := filepath.Join(filepath.Dir(exe), "openturbine_setup_tool.json")
		if data, err := os.ReadFile(p); err == nil {
			_ = json.Unmarshal(data, &cfg)
		}
	}
	return &App{workDir: dir, config: cfg}
}

// ---------------- Native modern Win32 UI ----------------

var (
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	user32   = syscall.NewLazyDLL("user32.dll")
	gdi32    = syscall.NewLazyDLL("gdi32.dll")
	shell32  = syscall.NewLazyDLL("shell32.dll")
	comdlg32 = syscall.NewLazyDLL("comdlg32.dll")
	dwmapi   = syscall.NewLazyDLL("dwmapi.dll")

	procGetModuleHandleW      = kernel32.NewProc("GetModuleHandleW")
	procGetCurrentThreadId    = kernel32.NewProc("GetCurrentThreadId")
	procRegisterClassExW      = user32.NewProc("RegisterClassExW")
	procCreateWindowExW       = user32.NewProc("CreateWindowExW")
	procDefWindowProcW        = user32.NewProc("DefWindowProcW")
	procShowWindow            = user32.NewProc("ShowWindow")
	procUpdateWindow          = user32.NewProc("UpdateWindow")
	procGetMessageW           = user32.NewProc("GetMessageW")
	procTranslateMessage      = user32.NewProc("TranslateMessage")
	procDispatchMessageW      = user32.NewProc("DispatchMessageW")
	procPostQuitMessage       = user32.NewProc("PostQuitMessage")
	procPostMessageW          = user32.NewProc("PostMessageW")
	procGetClientRect         = user32.NewProc("GetClientRect")
	procGetDpiForWindow       = user32.NewProc("GetDpiForWindow")
	procGetDpiForSystem       = user32.NewProc("GetDpiForSystem")
	procSetWindowPos          = user32.NewProc("SetWindowPos")
	procSystemParametersInfoW = user32.NewProc("SystemParametersInfoW")
	procInvalidateRect        = user32.NewProc("InvalidateRect")
	procLoadIconW             = user32.NewProc("LoadIconW")
	procLoadImageW            = user32.NewProc("LoadImageW")
	procBeginPaint            = user32.NewProc("BeginPaint")
	procEndPaint              = user32.NewProc("EndPaint")
	procSetWindowTextW        = user32.NewProc("SetWindowTextW")
	procSetProcessDPIAware    = user32.NewProc("SetProcessDPIAware")
	procSetDPIContext         = user32.NewProc("SetProcessDpiAwarenessContext")
	procLoadCursorW           = user32.NewProc("LoadCursorW")
	procOpenClipboard         = user32.NewProc("OpenClipboard")
	procEmptyClipboard        = user32.NewProc("EmptyClipboard")
	procCloseClipboard        = user32.NewProc("CloseClipboard")
	procSetClipboardData      = user32.NewProc("SetClipboardData")
	procGlobalAlloc           = kernel32.NewProc("GlobalAlloc")
	procGlobalLock            = kernel32.NewProc("GlobalLock")
	procGlobalUnlock          = kernel32.NewProc("GlobalUnlock")
	procGlobalFree            = kernel32.NewProc("GlobalFree")

	procCreateFontW            = gdi32.NewProc("CreateFontW")
	procCreateSolidBrush       = gdi32.NewProc("CreateSolidBrush")
	procCreatePen              = gdi32.NewProc("CreatePen")
	procSelectObject           = gdi32.NewProc("SelectObject")
	procDeleteObject           = gdi32.NewProc("DeleteObject")
	procFillRect               = user32.NewProc("FillRect")
	procRoundRect              = gdi32.NewProc("RoundRect")
	procRectangle              = gdi32.NewProc("Rectangle")
	procDrawTextW              = user32.NewProc("DrawTextW")
	procSetTextColor           = gdi32.NewProc("SetTextColor")
	procSetBkMode              = gdi32.NewProc("SetBkMode")
	procMoveToEx               = gdi32.NewProc("MoveToEx")
	procLineTo                 = gdi32.NewProc("LineTo")
	procCreateCompatibleDC     = gdi32.NewProc("CreateCompatibleDC")
	procCreateCompatibleBitmap = gdi32.NewProc("CreateCompatibleBitmap")
	procDeleteDC               = gdi32.NewProc("DeleteDC")
	procBitBlt                 = gdi32.NewProc("BitBlt")
	procSaveDC                 = gdi32.NewProc("SaveDC")
	procSetMapMode             = gdi32.NewProc("SetMapMode")
	procSetWindowExtEx         = gdi32.NewProc("SetWindowExtEx")
	procSetViewportExtEx       = gdi32.NewProc("SetViewportExtEx")
	procRestoreDC              = gdi32.NewProc("RestoreDC")
	procIntersectClipRect      = gdi32.NewProc("IntersectClipRect")

	procShellExecuteW         = shell32.NewProc("ShellExecuteW")
	procGetOpenFileNameW      = comdlg32.NewProc("GetOpenFileNameW")
	procDwmSetWindowAttribute = dwmapi.NewProc("DwmSetWindowAttribute")
)

const (
	wsOverlappedWindow = 0x00CF0000
	wsThickFrame       = 0x00040000
	wsVisible          = 0x10000000
	createNoWindow     = 0x08000000
	imageIcon          = 1
	lrDefaultSize      = 0x00000040

	wmCreate        = 0x0001
	wmDestroy       = 0x0002
	wmClose         = 0x0010
	wmKeyDown       = 0x0100
	wmSize          = 0x0005
	wmDpiChanged    = 0x02E0
	wmGetMinMaxInfo = 0x0024
	wmPaint         = 0x000F
	wmEraseBkgnd    = 0x0014
	wmLButtonDown   = 0x0201
	wmMouseWheel    = 0x020A
	wmMouseMove     = 0x0200
	wmSetCursor     = 0x0020
	wmUser          = 0x0400
	wmAppUpdate     = wmUser + 10
	wmAppInvalidate = wmUser + 11

	swShowDefault = 10

	cfUnicodeText = 13
	gmemMoveable  = 0x0002

	dtLeft       = 0x00000000
	dtCenter     = 0x00000001
	dtRight      = 0x00000002
	dtVCenter    = 0x00000004
	dtWordBreak  = 0x00000010
	dtSingleLine = 0x00000020
	dtNoPrefix   = 0x00000800
	dtCalcRect   = 0x00000400

	transparent = 1
	psSolid     = 0
	srcCopy     = 0x00CC0020

	cursorArrow = 32512
	cursorHand  = 32649
	htClient    = 1
	vkEscape    = 0x1B
)

type rect struct{ left, top, right, bottom int32 }
type point struct{ x, y int32 }
type minMaxInfo struct {
	reserved, maxSize, maxPosition, minTrackSize, maxTrackSize point
}
type msg struct {
	hwnd           uintptr
	message        uint32
	wParam, lParam uintptr
	time           uint32
	pt             point
}
type paintStruct struct {
	hdc         uintptr
	fErase      int32
	rcPaint     rect
	fRestore    int32
	fIncUpdate  int32
	rgbReserved [32]byte
}
type wndClassEx struct {
	cbSize        uint32
	style         uint32
	lpfnWndProc   uintptr
	cbClsExtra    int32
	cbWndExtra    int32
	hInstance     uintptr
	hIcon         uintptr
	hCursor       uintptr
	hbrBackground uintptr
	lpszMenuName  *uint16
	lpszClassName *uint16
	hIconSm       uintptr
}

type openFileName struct {
	structSize       uint32
	owner            uintptr
	instance         uintptr
	filter           *uint16
	customFilter     *uint16
	maxCustomFilter  uint32
	filterIndex      uint32
	file             *uint16
	maxFile          uint32
	fileTitle        *uint16
	maxFileTitle     uint32
	initialDir       *uint16
	title            *uint16
	flags            uint32
	fileOffset       uint16
	fileExtension    uint16
	defaultExtension *uint16
	customData       uintptr
	hook             uintptr
	templateName     *uint16
}

type screenKind int

const (
	screenHome screenKind = iota
	screenSafety
	screenRunning
	screenWait
	screenDone
	screenError
	screenDriverHelp
	screenBoardChoice
	screenPCBProfileChoice
)

type clickZone struct {
	r      rect
	action string
}

type NativeUI struct {
	app         *App
	hwnd        uintptr
	uiThreadID  uint32
	fontTitle   uintptr
	fontHeading uintptr
	fontBody    uintptr
	fontSmall   uintptr
	fontButton  uintptr
	appIcon     uintptr

	mu                 sync.Mutex
	screen             screenKind
	title              string
	subtitle           string
	body               string
	detail             string
	mode               string
	step               int
	totalSteps         int
	progress           int
	primary            string
	secondary          string
	pendingMode        string
	backupPath         string
	logs               []string
	showDetails        bool
	scrollOffset       int
	scrollMax          int
	scrollRemainder    int
	preparing          bool
	activeJob          *Job
	zones              []clickZone
	boards             []detectedBoard
	pcbChoices         []pcbProfileChoice
	selectedPCBProfile string
	driverChoices      []driverChoice
	hoverAction        string
	focusAction        string
	homeSubtitle       string // names the verified package after every return

	pending *uiUpdate
}

type uiUpdate struct {
	screen        screenKind
	title         string
	subtitle      string
	body          string
	detail        string
	step          int
	totalSteps    int
	progress      int
	primary       string
	secondary     string
	backupPath    string
	done          bool
	mode          string
	appendLog     []string
	boards        []detectedBoard
	pcbChoices    []pcbProfileChoice
	driverChoices []driverChoice
}

var globalUI *NativeUI

func runGUI(app *App) {
	startGdiplus()
	ui := &NativeUI{app: app}
	globalUI = ui
	threadID, _, _ := procGetCurrentThreadId.Call()
	ui.uiThreadID = uint32(threadID)
	hInst, _, _ := procGetModuleHandleW.Call(0)
	arrow, _, _ := procLoadCursorW.Call(0, cursorArrow)
	appIcon := loadAppIcon(hInst)
	ui.appIcon = appIcon
	className := utf16Ptr("OpenTurbineSetupToolModernWindow")
	wc := wndClassEx{
		cbSize:        uint32(unsafe.Sizeof(wndClassEx{})),
		lpfnWndProc:   syscall.NewCallback(wndProc),
		hInstance:     hInst,
		hIcon:         appIcon,
		hIconSm:       appIcon,
		hCursor:       arrow,
		hbrBackground: 0,
		lpszClassName: className,
	}
	procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))
	// Fit the initial window inside the usable desktop. This matters on common
	// 1024x600 service laptops and when Windows display scaling leaves a small
	// logical work area beneath the taskbar.
	work := rect{0, 0, 1024, 768}
	procSystemParametersInfoW.Call(0x0030, 0, uintptr(unsafe.Pointer(&work)), 0) // SPI_GETWORKAREA
	workW, workH := int(work.right-work.left), int(work.bottom-work.top)
	// The normal layout is intentionally roomy: both install paths fit beside
	// each other and longer safety/instruction text does not start scrolled.
	dpi := systemDPI()
	windowW, windowH := scaleForDPI(1080, dpi), scaleForDPI(740, dpi)
	if windowW > workW-24 {
		windowW = workW - 24
	}
	if windowH > workH-24 {
		windowH = workH - 24
	}
	if windowW < 600 {
		windowW = 600
	}
	if windowH < 520 {
		windowH = 520
	}
	x, y := int(work.left)+(workW-windowW)/2, int(work.top)+(workH-windowH)/2
	hwnd, _, _ := procCreateWindowExW.Call(
		0,
		uintptr(unsafe.Pointer(className)),
		uintptr(unsafe.Pointer(utf16Ptr(appTitle))),
		wsOverlappedWindow|wsThickFrame|wsVisible,
		uintptr(x), uintptr(y), uintptr(windowW), uintptr(windowH),
		0, 0, hInst, 0,
	)
	ui.hwnd = hwnd
	setTitleBarColors(hwnd)
	procShowWindow.Call(hwnd, swShowDefault)
	procUpdateWindow.Call(hwnd)
	var m msg
	for {
		ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(ret) <= 0 {
			break
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
}

func wndProc(hwnd uintptr, msgID uint32, wParam, lParam uintptr) uintptr {
	ui := globalUI
	switch msgID {
	case wmCreate:
		ui.hwnd = hwnd
		ui.createResources()
		ui.showPreparing()
		go ui.prepareThenShowHome()
		return 0
	case wmPaint:
		ui.paint()
		return 0
	case wmEraseBkgnd:
		// The complete frame is copied from an off-screen buffer in wmPaint.
		return 1
	case wmClose:
		if ui != nil {
			ui.mu.Lock()
			busy := ui.preparing || ui.activeJob != nil
			if busy {
				ui.detail = "The setup operation is still active. Finish or cancel the current step before closing this window."
			}
			ui.mu.Unlock()
			if busy {
				ui.invalidate()
				return 0
			}
		}
		// Let the default procedure destroy the window when no operation is active.
		ret, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msgID), wParam, lParam)
		return ret
	case wmSize:
		ui.invalidate()
		return 0
	case wmDpiChanged:
		// Windows supplies the new physical bounds; do not scale them again.
		r := (*rect)(unsafe.Pointer(lParam))
		procSetWindowPos.Call(hwnd, 0, uintptr(r.left), uintptr(r.top), uintptr(r.right-r.left), uintptr(r.bottom-r.top), 0x0014)
		ui.invalidate()
		return 0
	case wmGetMinMaxInfo:
		mmi := (*minMaxInfo)(unsafe.Pointer(lParam))
		// Content areas scroll independently while action buttons stay visible,
		// so the tool remains usable on low-resolution Windows service laptops.
		dpi := windowDPI(hwnd)
		mmi.minTrackSize = point{x: int32(scaleForDPI(600, dpi)), y: int32(scaleForDPI(520, dpi))}
		return 0
	case wmMouseWheel:
		if ui != nil {
			delta := int(int16((wParam >> 16) & 0xffff))
			ui.scroll(delta)
		}
		return 0
	case wmLButtonDown:
		x := int(int16(lParam & 0xffff))
		y := int(int16((lParam >> 16) & 0xffff))
		dpi := windowDPI(hwnd)
		ui.click(logicalForDPI(x, dpi), logicalForDPI(y, dpi))
		return 0
	case wmKeyDown:
		if ui != nil && ui.handleKey(wParam) {
			return 0
		}
	case wmMouseMove:
		if ui != nil {
			x := int(int16(lParam & 0xffff))
			y := int(int16((lParam >> 16) & 0xffff))
			dpi := windowDPI(hwnd)
			ui.updateHover(logicalForDPI(x, dpi), logicalForDPI(y, dpi))
		}
		return 0
	case wmSetCursor:
		if ui == nil {
			return 0
		}
		// Keep DefWindowProc in charge of non-client hit testing. In particular,
		// it supplies the resize cursors and edge/corner behavior for the
		// WS_THICKFRAME window. Only customize the cursor inside our client area.
		if uint32(lParam&0xffff) != htClient {
			ret, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msgID), wParam, lParam)
			return ret
		}
		ui.mu.Lock()
		hoverAction := ui.hoverAction
		ui.mu.Unlock()
		cursorID := uintptr(cursorArrow)
		if hoverAction != "" {
			cursorID = cursorHand
		}
		cursor, _, _ := procLoadCursorW.Call(0, cursorID)
		user32.NewProc("SetCursor").Call(cursor)
		return 1
	case wmAppUpdate:
		ui.applyPending()
		return 0
	case wmAppInvalidate:
		procInvalidateRect.Call(hwnd, 0, 0)
		return 0
	case wmDestroy:
		procPostQuitMessage.Call(0)
		return 0
	}
	ret, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msgID), wParam, lParam)
	return ret
}

func loadAppIcon(hInst uintptr) uintptr {
	for _, id := range []uintptr{1, 2, 3, 4, 5, 101} {
		icon, _, _ := procLoadImageW.Call(hInst, id, imageIcon, 0, 0, lrDefaultSize)
		if icon != 0 {
			return icon
		}
		icon, _, _ = procLoadIconW.Call(hInst, id)
		if icon != 0 {
			return icon
		}
	}
	return 0
}

func (ui *NativeUI) createResources() {
	ui.fontTitle = createFont(-26, 700)
	ui.fontHeading = createFont(-18, 600)
	ui.fontBody = createFont(-15, 400)
	ui.fontSmall = createFont(-13, 400)
	ui.fontButton = createFont(-15, 600)
}

func setProcessDPIAware() {
	// Draw sharp text at each monitor's DPI using a shared logical coordinate
	// system for painting, layout and mouse hit testing.
	if r, _, _ := procSetDPIContext.Call(^uintptr(3)); r == 0 {
		procSetProcessDPIAware.Call()
	}
}

func systemDPI() int {
	if procGetDpiForSystem.Find() == nil {
		if dpi, _, _ := procGetDpiForSystem.Call(); dpi != 0 {
			return int(dpi)
		}
	}
	return 96
}

func windowDPI(hwnd uintptr) int {
	if hwnd != 0 && procGetDpiForWindow.Find() == nil {
		if dpi, _, _ := procGetDpiForWindow.Call(hwnd); dpi != 0 {
			return int(dpi)
		}
	}
	return systemDPI()
}

func scaleForDPI(value, dpi int) int   { return (value*dpi + 48) / 96 }
func logicalForDPI(value, dpi int) int { return value * 96 / dpi }

func (ui *NativeUI) scroll(wheelDelta int) {
	ui.mu.Lock()
	if ui.scrollMax > 0 {
		// Use the wheel packet itself instead of truncating to whole notches.
		// Precision touchpads commonly send deltas smaller than 120; retaining
		// the remainder keeps those events responsive without jumpy 48px steps.
		total := ui.scrollRemainder + wheelDelta
		move := total / 4 // 30px per traditional 120-unit wheel notch
		ui.scrollRemainder = total - move*4
		ui.scrollOffset -= move
		if ui.scrollOffset < 0 {
			ui.scrollOffset = 0
			ui.scrollRemainder = 0
		}
		if ui.scrollOffset > ui.scrollMax {
			ui.scrollOffset = ui.scrollMax
			ui.scrollRemainder = 0
		}
	} else {
		ui.scrollRemainder = 0
	}
	ui.mu.Unlock()
	ui.invalidate()
}

func (ui *NativeUI) handleKey(key uintptr) bool {
	if key != vkEscape {
		return ui.handleNavigationKey(key)
	}
	ui.mu.Lock()
	screen := ui.screen
	job := ui.activeJob
	ui.mu.Unlock()
	switch screen {
	case screenSafety, screenDone, screenError:
		ui.showHome()
	case screenWait:
		if job != nil {
			select {
			case job.cancelCh <- struct{}{}:
			default:
			}
		}
	case screenDriverHelp, screenBoardChoice, screenPCBProfileChoice:
		if job != nil {
			select {
			case job.actionCh <- "cancel":
			default:
			}
		}
	case screenRunning:
		ui.mu.Lock()
		ui.detail = "The current operation cannot be cancelled at this point. Wait for it to finish before closing the window."
		ui.mu.Unlock()
		ui.invalidate()
	default:
		return false
	}
	return true
}

func (ui *NativeUI) updateHover(x, y int) {
	ui.mu.Lock()
	previous := ui.hoverAction
	ui.hoverAction = ""
	for _, z := range ui.zones {
		if pointInRect(x, y, z.r) {
			ui.hoverAction = z.action
			break
		}
	}
	changed := previous != ui.hoverAction
	ui.mu.Unlock()
	if changed {
		ui.invalidate()
	}
}

func (ui *NativeUI) showHome() {
	ui.mu.Lock()
	ui.screen = screenHome
	ui.title = homeTitle
	ui.subtitle = ui.homeSubtitle
	ui.body = ""
	ui.detail = ""
	ui.mode = ""
	ui.step = 0
	ui.totalSteps = 0
	ui.progress = 0
	ui.primary = ""
	ui.secondary = ""
	ui.pendingMode = ""
	ui.backupPath = ""
	ui.showDetails = false
	ui.preparing = false
	ui.selectedPCBProfile = ""
	ui.activeJob = nil
	ui.mu.Unlock()
	ui.invalidate()
}

func (ui *NativeUI) showPreparing() {
	ui.mu.Lock()
	ui.screen = screenRunning
	ui.title = "Getting the setup files ready"
	ui.subtitle = "Stay connected to your normal internet Wi-Fi."
	ui.body = "Checking setup files. The tool will download anything missing before it opens."
	ui.detail = "After this, choose either a clean USB install (erases the board) or a Wi-Fi update (keeps the engine setup)."
	ui.mode = ""
	ui.step = 1
	ui.totalSteps = 2
	ui.progress = 8
	ui.primary = ""
	ui.secondary = ""
	ui.pendingMode = ""
	ui.showDetails = false
	ui.preparing = true
	ui.selectedPCBProfile = ""
	ui.activeJob = nil
	ui.logs = nil
	ui.mu.Unlock()
	ui.invalidate()
}

func (ui *NativeUI) prepareThenShowHome() {
	logf := func(line string, percent int) {
		if percent < 8 {
			percent = 8
		}
		if percent > 96 {
			percent = 96
		}
		ui.update(uiUpdate{screen: screenRunning, title: "Getting the setup files ready", subtitle: "Stay connected to your normal internet Wi-Fi.", body: line, detail: "The setup tool will open automatically when the required files are ready.", step: 1, totalSteps: 2, progress: percent, appendLog: []string{line}})
	}
	logf("Checking for the recommended OpenTurbine files.", 12)
	if _, err := ui.app.ensurePackageWithProgress(logf); err != nil {
		body := "The tool could not prepare the required OpenTurbine files.\n\nStay connected to your normal internet Wi-Fi and click Retry. If GitHub is unavailable, the tool will use a previously verified cache or a local OpenTurbine_Recommended.zip placed beside the EXE."
		ui.update(uiUpdate{screen: screenError, title: "Setup files not ready", subtitle: "The tool could not download or check the required files.", body: body, detail: oneLine(err.Error()), step: 0, totalSteps: 0, progress: 0, primary: "Retry", secondary: "Choose package", done: true, appendLog: []string{"ERROR: " + err.Error()}})
		return
	}
	ui.update(uiUpdate{screen: screenRunning, title: "Getting the setup files ready", subtitle: "Setup files ready.", body: "Required files are ready. Opening the setup tool.", detail: "", step: 2, totalSteps: 2, progress: 100, appendLog: []string{"Required files are ready."}})
	time.Sleep(500 * time.Millisecond)
	pkg, _ := ui.app.ensurePackage()
	subtitle := "Choose what matches your board."
	if pkg != nil {
		subtitle = "OpenTurbine " + packageVersion(pkg) + " is downloaded and verified. Choose what matches your board."
	}
	ui.mu.Lock()
	ui.homeSubtitle = subtitle
	ui.mu.Unlock()
	ui.update(uiUpdate{screen: screenHome, title: homeTitle, subtitle: subtitle})
}

func (ui *NativeUI) showSafety(mode string) {
	title := "Before you install"
	subtitle := "For a new board, or to start over. Connected by USB."
	body := "## This erases the whole board\n• Settings, calibration, logs and the Wi-Fi password are deleted. The installer cannot bring them back.\n• Need the setup that is on it now? Go back and download it first: System → Maintenance → Backup and restore.\n\n## Make the engine safe\n• Disconnect pumps, starter, igniter, valves, servos and relays.\n• Outputs can switch briefly while the board is erased, written and restarted.\n\n## After the install\n• Treat the ECU as unconfigured. Check Hardware, Controllers, Calibration, Safety and Sequence before you reconnect any output."
	primary := cleanSafetyButtonLabel
	if mode == "update" {
		title = "Before you update"
		subtitle = "For a board that already runs OpenTurbine. Connected by Wi-Fi."
		body = "## Your setup stays on the board\n• Hardware, settings, calibration, logs, engine name and Wi-Fi password are kept.\n• A complete backup is saved and checked on this computer before anything is sent.\n\n## Make the engine safe\n• Stop the engine and any output test.\n• Physically make fuel, ignition, starter and other dangerous outputs safe.\n• Keep the board powered until the update finishes.\n\n## After the update\n• Review Hardware, Controllers, Calibration, Safety and Sequence before you use fuel."
		primary = updateSafetyButtonLabel
	}
	ui.update(uiUpdate{
		screen:     screenSafety,
		title:      title,
		subtitle:   subtitle,
		body:       body,
		mode:       mode,
		primary:    primary,
		secondary:  "Back",
		appendLog:  nil,
		progress:   0,
		totalSteps: 0,
		step:       0,
	})
}

func (ui *NativeUI) startJob(mode string) {
	if ui.activeJob != nil {
		return
	}
	job := &Job{app: ui.app, mode: mode, continueCh: make(chan struct{}, 1), cancelCh: make(chan struct{}, 1), actionCh: make(chan string, 1)}
	ui.mu.Lock()
	ui.activeJob = job
	ui.logs = nil
	ui.showDetails = false
	ui.mu.Unlock()
	if mode == "new" {
		go job.runNewBoard()
	} else {
		go job.runExistingUpdate()
	}
}

func (ui *NativeUI) click(x, y int) {
	ui.mu.Lock()
	zones := append([]clickZone(nil), ui.zones...)
	ui.focusAction = ""
	ui.mu.Unlock()
	// Every state-changing action has an explicit painted click zone. Never
	// infer one from a click elsewhere in the window.
	for _, z := range zones {
		if pointInRect(x, y, z.r) {
			ui.activate(z.action)
			return
		}
	}
}

func (ui *NativeUI) activate(action string) {
	ui.mu.Lock()
	mode := ui.pendingMode
	job := ui.activeJob
	ui.mu.Unlock()
	if strings.HasPrefix(action, "selectBoard:") && job != nil {
		select {
		case job.actionCh <- action:
		default:
		}
		return
	}
	if strings.HasPrefix(action, "pcbProfile:") && job != nil {
		ui.mu.Lock()
		ui.selectedPCBProfile = action
		ui.mu.Unlock()
		ui.invalidate()
		return
	}
	switch action {
	case "new":
		ui.showSafety("new")
	case "update":
		ui.showSafety("update")
	case "start":
		ui.startJob(mode)
	case "back":
		ui.showHome()
	case "continue":
		ui.mu.Lock()
		canContinue := ui.screen == screenWait
		if canContinue {
			ui.screen = screenRunning
			ui.primary = ""
		}
		ui.mu.Unlock()
		if job != nil && canContinue {
			select {
			case job.continueCh <- struct{}{}:
			default:
			}
		}
	case "cancelWait":
		if job != nil {
			select {
			case job.cancelCh <- struct{}{}:
			default:
			}
		}
	case "rescanUSB":
		if job != nil {
			select {
			case job.actionCh <- "rescan":
			default:
			}
		}
	case "pcbProfileContinue":
		if job != nil {
			ui.mu.Lock()
			selected := ui.selectedPCBProfile
			ui.mu.Unlock()
			if selected != "" {
				select {
				case job.actionCh <- selected:
				default:
				}
			}
		}
	case "home":
		ui.showHome()
	case "retryPrepare":
		if ui.activeJob == nil {
			ui.showPreparing()
			go ui.prepareThenShowHome()
		}
	case "choosePackage":
		ui.chooseLocalPackage()
	case "openBackup":
		ui.openBackupFolder()
	case "openDashboard":
		ui.openDashboard()
	case "copyLog":
		ui.copyLogToClipboard()
	case "driverCP210x":
		if job != nil {
			select {
			case job.actionCh <- "cp210x":
			default:
			}
		}
	case "driverWCH":
		if job != nil {
			select {
			case job.actionCh <- "wch":
			default:
			}
		}
	case "retryUSB":
		if job != nil {
			select {
			case job.actionCh <- "retry":
			default:
			}
		}
	case "cancelUSB":
		if job != nil {
			select {
			case job.actionCh <- "cancel":
			default:
			}
		}
	case "pcbProfileCustom":
		if job != nil {
			if path := ui.choosePCBProfileFile(); path != "" {
				select {
				case job.actionCh <- "pcbProfileCustom:" + path:
				default:
				}
			}
		}
	case "details":
		ui.mu.Lock()
		ui.showDetails = !ui.showDetails
		ui.mu.Unlock()
		ui.invalidate()
	case "close":
		procPostQuitMessage.Call(0)
	}
}

func (ui *NativeUI) choosePCBProfileFile() string {
	buffer := make([]uint16, 32768)
	filter := syscall.StringToUTF16("OpenTurbine PCB profile (*.otpcb.json)\x00*.otpcb.json\x00JSON files (*.json)\x00*.json\x00All files (*.*)\x00*.*\x00\x00")
	title := syscall.StringToUTF16("Choose the PCB profile supplied with the board design")
	defExt := syscall.StringToUTF16("json")
	ofn := openFileName{
		structSize:       uint32(unsafe.Sizeof(openFileName{})),
		owner:            ui.hwnd,
		filter:           &filter[0],
		filterIndex:      1,
		file:             &buffer[0],
		maxFile:          uint32(len(buffer)),
		title:            &title[0],
		flags:            0x00080000 | 0x00000800 | 0x00001000, // explorer, path exists, file exists
		defaultExtension: &defExt[0],
	}
	ok, _, _ := procGetOpenFileNameW.Call(uintptr(unsafe.Pointer(&ofn)))
	if ok == 0 {
		return ""
	}
	return syscall.UTF16ToString(buffer)
}

func (ui *NativeUI) choosePackageFile() string {
	buffer := make([]uint16, 32768)
	filter := syscall.StringToUTF16("OpenTurbine package (*.zip)\x00*.zip\x00All files (*.*)\x00*.*\x00\x00")
	title := syscall.StringToUTF16("Choose the verified OpenTurbine package ZIP")
	defExt := syscall.StringToUTF16("zip")
	ofn := openFileName{
		structSize:       uint32(unsafe.Sizeof(openFileName{})),
		owner:            ui.hwnd,
		filter:           &filter[0],
		filterIndex:      1,
		file:             &buffer[0],
		maxFile:          uint32(len(buffer)),
		title:            &title[0],
		flags:            0x00080000 | 0x00000800 | 0x00001000,
		defaultExtension: &defExt[0],
	}
	ok, _, _ := procGetOpenFileNameW.Call(uintptr(unsafe.Pointer(&ofn)))
	if ok == 0 {
		return ""
	}
	return syscall.UTF16ToString(buffer)
}

func (ui *NativeUI) chooseLocalPackage() {
	path := ui.choosePackageFile()
	if path == "" {
		return
	}
	pkg, err := loadPackageFromZip(path)
	if err == nil {
		if _, toolErr := findEsptool(pkg); toolErr != nil {
			err = fmt.Errorf("the selected package is missing tools\\esptool.exe: %w", toolErr)
		}
	}
	if err != nil {
		if pkg != nil {
			pkg.cleanup()
		}
		ui.update(uiUpdate{screen: screenError, title: "Package not accepted", subtitle: "Choose a complete OpenTurbine package ZIP and try again.", body: "The selected package could not be used for this Setup Tool. No board was changed.", detail: oneLine(err.Error()), primary: "Retry", secondary: "Choose package", done: true})
		return
	}
	ui.app.packageMu.Lock()
	previous := ui.app.packageReady
	ui.app.packageReady = pkg
	ui.app.packageMu.Unlock()
	if previous != nil && previous != pkg {
		previous.cleanup()
	}
	ui.showPreparing()
	go ui.prepareThenShowHome()
}

func (ui *NativeUI) openBackupFolder() {
	ui.mu.Lock()
	p := ui.backupPath
	ui.mu.Unlock()
	if p == "" {
		p = ui.app.workDir
	}
	if fileExists(p) {
		p = filepath.Dir(p)
	}
	_ = os.MkdirAll(p, 0755)
	procShellExecuteW.Call(ui.hwnd, uintptr(unsafe.Pointer(utf16Ptr("open"))), uintptr(unsafe.Pointer(utf16Ptr(p))), 0, 0, 1)
}

func (ui *NativeUI) openDashboard() {
	procShellExecuteW.Call(ui.hwnd, uintptr(unsafe.Pointer(utf16Ptr("open"))), uintptr(unsafe.Pointer(utf16Ptr(ecuBaseURL))), 0, 0, 1)
}

func (ui *NativeUI) copyLogToClipboard() {
	ui.mu.Lock()
	title := ui.title
	subtitle := ui.subtitle
	body := ui.body
	detail := ui.detail
	logs := append([]string(nil), ui.logs...)
	ui.mu.Unlock()

	var b strings.Builder
	b.WriteString("OpenTurbine Setup Tool " + appVersion + "\r\n")
	if title != "" {
		b.WriteString(title + "\r\n")
	}
	if subtitle != "" {
		b.WriteString(subtitle + "\r\n")
	}
	if body != "" {
		b.WriteString("\r\n" + body + "\r\n")
	}
	if detail != "" {
		b.WriteString("\r\n" + detail + "\r\n")
	}
	if len(logs) > 0 {
		b.WriteString("\r\nLog:\r\n")
		for _, line := range logs {
			b.WriteString(line + "\r\n")
		}
	}
	if err := setClipboardText(ui.hwnd, b.String()); err != nil {
		return
	}
	ui.mu.Lock()
	ui.detail = "Log copied to clipboard."
	ui.mu.Unlock()
	ui.invalidate()
}

func (ui *NativeUI) update(u uiUpdate) {
	ui.mu.Lock()
	ui.pending = &u
	ui.mu.Unlock()
	procPostMessageW.Call(ui.hwnd, wmAppUpdate, 0, 0)
}

func (ui *NativeUI) applyPending() {
	ui.mu.Lock()
	p := ui.pending
	ui.pending = nil
	if p != nil {
		previousScreen := ui.screen
		ui.screen = p.screen
		ui.title = p.title
		ui.subtitle = p.subtitle
		ui.body = p.body
		ui.detail = p.detail
		ui.step = p.step
		ui.totalSteps = p.totalSteps
		ui.progress = p.progress
		ui.primary = p.primary
		ui.secondary = p.secondary
		if p.mode != "" {
			ui.mode = p.mode
			if p.screen == screenSafety {
				ui.pendingMode = p.mode
			}
		}
		if p.backupPath != "" {
			ui.backupPath = p.backupPath
		}
		if len(p.appendLog) > 0 {
			ui.logs = append(ui.logs, p.appendLog...)
		}
		if p.boards != nil {
			ui.boards = append([]detectedBoard(nil), p.boards...)
		}
		if p.pcbChoices != nil {
			ui.pcbChoices = append([]pcbProfileChoice(nil), p.pcbChoices...)
		}
		if p.screen == screenDriverHelp || p.driverChoices != nil {
			ui.driverChoices = append([]driverChoice(nil), p.driverChoices...)
		}
		if p.done {
			ui.activeJob = nil
			ui.preparing = false
		}
		if p.screen == screenHome {
			ui.body = ""
			ui.detail = ""
			ui.mode = ""
			ui.step = 0
			ui.totalSteps = 0
			ui.progress = 0
			ui.primary = ""
			ui.secondary = ""
			ui.pendingMode = ""
			ui.backupPath = ""
			ui.showDetails = false
			ui.preparing = false
			ui.selectedPCBProfile = ""
			ui.activeJob = nil
			ui.driverChoices = nil
			ui.pcbChoices = nil
		}
		if p.screen == screenPCBProfileChoice && previousScreen != screenPCBProfileChoice {
			ui.selectedPCBProfile = ""
		}
		if p.screen != screenPCBProfileChoice && p.screen != screenHome {
			ui.selectedPCBProfile = ""
		}
		if p.screen != previousScreen {
			ui.focusAction = ""
			ui.scrollOffset = 0
			ui.scrollMax = 0
			ui.scrollRemainder = 0
		}
	}
	ui.mu.Unlock()
	ui.invalidate()
}

func (ui *NativeUI) invalidate() {
	if ui.hwnd != 0 {
		// InvalidateRect coalesces repeated wheel/live-update paints in the
		// window manager. Posting one private message per wheel packet made
		// precision-wheel scrolling visibly lag behind the cursor.
		procInvalidateRect.Call(ui.hwnd, 0, 0)
	}
}

func (ui *NativeUI) paint() {
	var ps paintStruct
	windowDC, _, _ := procBeginPaint.Call(ui.hwnd, uintptr(unsafe.Pointer(&ps)))
	defer procEndPaint.Call(ui.hwnd, uintptr(unsafe.Pointer(&ps)))
	var cr rect
	procGetClientRect.Call(ui.hwnd, uintptr(unsafe.Pointer(&cr)))
	physicalW := int(cr.right - cr.left)
	physicalH := int(cr.bottom - cr.top)
	if physicalW <= 0 || physicalH <= 0 {
		return
	}
	dpi := windowDPI(ui.hwnd)
	w := logicalForDPI(physicalW, dpi)
	h := logicalForDPI(physicalH, dpi)
	if w < 320 {
		w = 320
	}
	if h < 320 {
		h = 320
	}

	// Paint into memory and copy one finished frame to the window. Direct GDI
	// painting visibly flashed during mouse-wheel scrolling and live resize.
	hdc, _, _ := procCreateCompatibleDC.Call(windowDC)
	bitmap, _, _ := procCreateCompatibleBitmap.Call(windowDC, uintptr(physicalW), uintptr(physicalH))
	oldBitmap, _, _ := procSelectObject.Call(hdc, bitmap)
	// MM_ANISOTROPIC keeps every existing layout/font/clip coordinate in 96-DPI
	// logical units, while the memory bitmap retains the full physical resolution.
	procSetMapMode.Call(hdc, 8)
	procSetWindowExtEx.Call(hdc, 96, 96, 0)
	procSetViewportExtEx.Call(hdc, uintptr(dpi), uintptr(dpi), 0)
	defer func() {
		procSetMapMode.Call(hdc, 1) // BitBlt copies the finished bitmap in pixels.
		procBitBlt.Call(windowDC, 0, 0, uintptr(physicalW), uintptr(physicalH), hdc, 0, 0, srcCopy)
		procSelectObject.Call(hdc, oldBitmap)
		procDeleteObject.Call(bitmap)
		procDeleteDC.Call(hdc)
	}()

	paintDPI = dpi
	ui.render(hdc, w, h)
}

func primaryButtonAction(label string) string {
	switch label {
	case cleanSafetyButtonLabel, updateSafetyButtonLabel:
		return "start"
	case "Back to start":
		return "home"
	case "Retry":
		return "retryPrepare"
	default:
		return "continue"
	}
}

func latestLogs(logs []string, max int) string {
	if max <= 0 || len(logs) == 0 {
		return ""
	}
	start := len(logs) - max
	if start < 0 {
		start = 0
	}
	return strings.Join(logs[start:], "\n")
}

func (ui *NativeUI) addZone(r rect, action string) {
	ui.mu.Lock()
	ui.zones = append(ui.zones, clickZone{r: r, action: action})
	ui.mu.Unlock()
}

func (ui *NativeUI) setScrollMax(value int) {
	if value < 0 {
		value = 0
	}
	ui.mu.Lock()
	ui.scrollMax = value
	if ui.scrollOffset > value {
		ui.scrollOffset = value
	}
	ui.mu.Unlock()
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func createFont(height, weight int32) uintptr {
	h, _, _ := procCreateFontW.Call(uintptr(height), 0, 0, 0, uintptr(weight), 0, 0, 0, 1, 0, 0, 5, 0, uintptr(unsafe.Pointer(utf16Ptr("Segoe UI"))))
	return h
}

func rgb(r, g, b byte) uint32 { return uint32(r) | uint32(g)<<8 | uint32(b)<<16 }
func pointInRect(x, y int, r rect) bool {
	return int32(x) >= r.left && int32(x) <= r.right && int32(y) >= r.top && int32(y) <= r.bottom
}
func utf16Ptr(s string) *uint16 { p, _ := syscall.UTF16PtrFromString(s); return p }

func setClipboardText(hwnd uintptr, s string) error {
	r, _, err := procOpenClipboard.Call(hwnd)
	if r == 0 {
		return err
	}
	defer procCloseClipboard.Call()
	procEmptyClipboard.Call()
	data := append(syscall.StringToUTF16(s), 0)
	size := uintptr(len(data) * 2)
	hmem, _, err := procGlobalAlloc.Call(gmemMoveable, size)
	if hmem == 0 {
		return err
	}
	ptr, _, err := procGlobalLock.Call(hmem)
	if ptr == 0 {
		procGlobalFree.Call(hmem)
		return err
	}
	dst := unsafe.Slice((*byte)(unsafe.Pointer(ptr)), int(size))
	src := unsafe.Slice((*byte)(unsafe.Pointer(&data[0])), int(size))
	copy(dst, src)
	procGlobalUnlock.Call(hmem)
	r, _, err = procSetClipboardData.Call(cfUnicodeText, hmem)
	if r == 0 {
		// Ownership transfers to the clipboard only on success.
		procGlobalFree.Call(hmem)
		return err
	}
	return nil
}

func setTitleBarColors(hwnd uintptr) {
	if hwnd == 0 {
		return
	}
	enabled := int32(1)
	// 20 = DWMWA_USE_IMMERSIVE_DARK_MODE. Older Windows builds ignore failures.
	procDwmSetWindowAttribute.Call(hwnd, 20, uintptr(unsafe.Pointer(&enabled)), unsafe.Sizeof(enabled))
	caption := colSurface
	textColor := colText
	// 35/36 = DWMWA_CAPTION_COLOR / DWMWA_TEXT_COLOR on modern Windows.
	procDwmSetWindowAttribute.Call(hwnd, 35, uintptr(unsafe.Pointer(&caption)), unsafe.Sizeof(caption))
	procDwmSetWindowAttribute.Call(hwnd, 36, uintptr(unsafe.Pointer(&textColor)), unsafe.Sizeof(textColor))
}

// ---------------- Job flow ----------------

func (j *Job) ui() *NativeUI { return globalUI }

func waitButtonLabel(title string) string {
	lower := strings.ToLower(title)
	if lower == "confirm complete erase" {
		return eraseButtonLabel
	}
	if strings.Contains(lower, "retry final verification") {
		return "Retry verification"
	}
	if strings.Contains(lower, "final verification") {
		return "Connected, verify update"
	}
	if strings.Contains(lower, "plug") {
		return "Board connected, continue"
	}
	if strings.Contains(lower, "wi-fi") || strings.Contains(lower, "wi-fi") || strings.Contains(lower, "connect") {
		return "Wi-Fi connected, continue"
	}
	return "Continue"
}

func (j *Job) set(step, total, progress int, title, body, detail string, wait bool) {
	j.addLog(title + " - " + oneLine(body))
	screen := screenRunning
	primary := ""
	if wait {
		screen = screenWait
		primary = waitButtonLabel(title)
		if primary != "Continue" {
			body = strings.ReplaceAll(body, "click Continue", "click "+primary)
			body = strings.ReplaceAll(body, "Click Continue", "Click "+primary)
			body = strings.ReplaceAll(body, "Then click Continue", "Then click "+primary)
			body = strings.ReplaceAll(body, "After connecting, click Continue", "After connecting, click "+primary)
		}
	}
	j.ui().update(uiUpdate{screen: screen, title: title, subtitle: subtitleForMode(j.mode), body: body, detail: detail, step: step, totalSteps: total, progress: progress, primary: primary, mode: j.mode})
}

func (j *Job) addLog(s string) {
	line := time.Now().Format("2006-01-02 15:04:05") + "  " + s
	j.mu.Lock()
	j.logs = append(j.logs, line)
	j.mu.Unlock()
	if globalUI != nil {
		globalUI.mu.Lock()
		globalUI.logs = append(globalUI.logs, line)
		globalUI.mu.Unlock()
		globalUI.invalidate()
	}
}

func (j *Job) fail(err error) {
	msg := friendlyError(err.Error())
	j.addLog("FAILED: " + err.Error())
	j.writeLog("failed", err.Error())
	body := msg + "\n\nNo update is running now. You can go back to the start screen and try again."
	secondary := "Open folder"
	if j.backupPath != "" {
		secondary = "Open backup folder"
	}
	j.ui().update(uiUpdate{screen: screenError, title: "Could not finish", body: body, detail: "Support log:\n" + j.logPath(), step: 0, totalSteps: 0, progress: 0, mode: j.mode, secondary: secondary, done: true, backupPath: j.backupPath})
}

func (j *Job) success(title, body string) {
	j.addLog("DONE: " + title)
	j.writeLog("done", body)
	j.ui().update(uiUpdate{screen: screenDone, title: title, body: body, detail: "Keep fuel disconnected until Hardware, Controllers, Calibration, Safety and Sequence have been checked.", step: 0, totalSteps: 0, progress: 100, mode: j.mode, done: true, backupPath: j.backupPath})
}

func (j *Job) waitContinue() bool {
	select {
	case <-j.continueCh:
		return true
	case <-j.cancelCh:
		return false
	}
}

const boardNotFoundHelp = "## Try this first\n1. Use a USB data cable, not a charge-only cable.\n2. Close Arduino IDE, PlatformIO, Cura, serial monitors and anything else that may use the COM port.\n3. Unplug USB, hold BOOT on the board while you plug it back in, and keep holding while you click Try again. Release BOOT when the tool starts writing."

func (j *Job) showDriverHelp(pkg *Package, reason string, bootloaderFailure bool) string {
	recommendation := detectUSBDriverRecommendation()
	if bootloaderFailure {
		recommendation = bootloaderFailureDriverRecommendation(recommendation)
	}
	body := boardNotFoundHelp + "\n\n" + recommendation.Message
	detail := reason + "\n\n" + recommendation.Detail
	j.addLog("Driver Help shown: " + reason)
	j.ui().update(uiUpdate{screen: screenDriverHelp, title: "Board not found", subtitle: subtitleForMode(j.mode), body: body, detail: detail, step: 0, totalSteps: 0, progress: 0, mode: j.mode, appendLog: []string{reason}, driverChoices: recommendation.Choices})
	for {
		action := <-j.actionCh
		switch action {
		case "cp210x", "wch", "ch340":
			kind := normalizeDriverKind(action)
			name := driverKindLabel(kind)
			url := "https://www.silabs.com/software-and-tools/usb-to-uart-bridge-vcp-drivers?tab=downloads"
			if kind == driverWCH {
				url = "https://www.wch-ic.com/downloads/ch341ser_zip.html"
			}
			procShellExecuteW.Call(j.ui().hwnd, uintptr(unsafe.Pointer(utf16Ptr("open"))), uintptr(unsafe.Pointer(utf16Ptr(url))), 0, 0, 1)
			msg := "Opened the official " + name + " driver page. Install the vendor driver, reconnect the board, then click Try again."
			j.addLog(msg)
			j.ui().update(uiUpdate{screen: screenDriverHelp, title: "Official driver download opened", subtitle: subtitleForMode(j.mode), body: body, detail: msg + "\n\nOpenTurbine does not run a generic elevated INF helper or redistribute this driver.", mode: j.mode, appendLog: []string{msg}, driverChoices: recommendation.Choices})
		case "retry", "cancel":
			return action
		}
	}
}

func (j *Job) cancelToHome(msg string) {
	j.addLog(msg)
	j.writeLog("cancelled", msg)
	j.ui().showHome()
}

func subtitleForMode(mode string) string {
	if mode == "update" {
		return "Sends the new version over Wi-Fi. Your setup stays on the board."
	}
	if mode == "new" {
		return "Installs a fresh OpenTurbine over USB."
	}
	return ""
}

func (j *Job) runNewBoard() {
	total := 7
	j.set(1, total, 5, "Preparing setup files", "Stay connected to your normal internet Wi-Fi. The tool is preparing the recommended OpenTurbine setup files.", "For a clean USB install or reinstall, the selected board will be erased and OpenTurbine will be installed from the recommended package.", false)
	pkg, err := j.app.ensurePackage()
	if err != nil {
		j.fail(err)
		return
	}

	j.set(2, total, 20, "Plug in the board", "Connect the board with a USB data cable, then click Continue.\n\nThe tool will identify its chip and COM port. If several boards are connected, you can choose which one to install. Nothing is erased during detection.", "Keep USB connected. Most boards reset automatically; BOOT instructions appear only if detection needs help.", true)
	if !j.waitContinue() {
		j.cancelToHome("Clean USB install was cancelled before board detection.")
		return
	}

	esptool, err := findEsptool(pkg)
	if err != nil {
		j.fail(err)
		return
	}

	var target, port string
	for {
		ports := findSerialPorts()
		if len(ports) == 0 {
			action := j.showDriverHelp(pkg, "No serial COM port was found for the board.", false)
			if action == "cancel" {
				j.cancelToHome("Clean USB install was cancelled.")
				return
			}
			continue
		}

		j.set(3, total, 35, "Detecting board", "The tool is looking for an ESP32 board over USB.", "This usually takes a few seconds. If it fails, hold BOOT and try again.", false)
		var supported []detectedBoard
		var unsupported []string
		for index, p := range ports {
			board, err := detectBoardWithEsptool(esptool, p, func(elapsed time.Duration) {
				j.ui().update(uiUpdate{screen: screenRunning, title: "Checking USB port " + p, subtitle: subtitleForMode(j.mode), body: fmt.Sprintf("Checking port %d of %d: %s.\n\nWaiting for the board to identify itself. Nothing is being erased.", index+1, len(ports), p), detail: fmt.Sprintf("Elapsed: %ds. Keep USB connected. A port that does not respond is skipped automatically.", int(elapsed.Seconds())), step: 3, totalSteps: total, progress: 35, mode: j.mode})
			})
			if err != nil {
				j.addLog("USB detection on " + p + ": " + err.Error())
				continue
			}
			if board.Target == "" {
				unsupported = append(unsupported, board.Port+" ("+board.Chip+")")
				continue
			}
			supported = append(supported, board)
		}
		if len(unsupported) > 0 {
			j.addLog("Ignored unsupported board(s): " + strings.Join(unsupported, ", "))
		}
		if len(supported) == 1 {
			target, port = supported[0].Target, supported[0].Port
			break
		}
		if len(supported) > 1 {
			j.ui().update(uiUpdate{screen: screenBoardChoice, title: "Choose the board to flash", subtitle: subtitleForMode(j.mode), mode: j.mode, boards: supported})
			action := <-j.actionCh
			if action == "cancel" {
				j.cancelToHome("Clean USB install was cancelled before a board was selected.")
				return
			}
			if action == "rescan" {
				continue
			}
			var selected int
			if _, err := fmt.Sscanf(action, "selectBoard:%d", &selected); err == nil && selected >= 0 && selected < len(supported) {
				target, port = supported[selected].Target, supported[selected].Port
				break
			}
			continue
		}
		if len(unsupported) > 0 {
			j.fail(fmt.Errorf("only unsupported ESP chips were found: %s. OpenTurbine currently supports classic ESP32 and ESP32-S3 only; no board was erased", strings.Join(unsupported, ", ")))
			return
		}
		action := j.showDriverHelp(pkg, "A COM port was found, but the ESP32 bootloader did not answer. The connected USB bridge may still be missing its driver; otherwise the board may need BOOT held, EN/RESET tapped, a direct USB data cable, or another app may be holding the port.", true)
		if action == "cancel" {
			j.cancelToHome("Clean USB install was cancelled.")
			return
		}
	}
	j.addLog("Detected board on " + port + ": " + friendlyTarget(target))
	targetPackage := pkg.Manifest.Targets[target]
	choices := []pcbProfileChoice{{
		Label:  "ESP32 development board",
		Detail: "For a plain ESP32/ESP32-S3 development board. Choose pins and connected devices in Hardware after installation.",
		Action: "pcbProfile:dev", Enabled: true,
	}}
	if target == "esp32s3dev" {
		if _, ok := pkg.Manifest.Targets["esp32s3n8r2"]; ok {
			choices = append(choices, pcbProfileChoice{
				Label:  "ESP32-S3 N8R2 development board",
				Detail: "For a module marked N8R2: 8 MB flash and 2 MB Quad PSRAM. No PCB profile; choose connections in Hardware.",
				Action: "pcbProfile:dev-n8r2", Enabled: true,
			})
		}
	}
	if len(targetPackage.PCBProfile.OfficialProfiles) == 0 {
		choices = append(choices, pcbProfileChoice{
			Label:   "Official OpenTurbine PCB",
			Detail:  "No official profile for this ESP chip is included in this setup package.",
			Enabled: false,
		})
	} else {
		for i, profile := range targetPackage.PCBProfile.OfficialProfiles {
			choices = append(choices, pcbProfileChoice{
				Label:  profile.Name + ", revision " + profile.Revision,
				Detail: "Use only with this PCB revision. Its profile supplies the board connections and electrical settings.",
				Action: fmt.Sprintf("pcbProfile:official:%d", i), Enabled: true,
			})
		}
	}
	choices = append(choices, pcbProfileChoice{
		Label:  "Custom PCB profile…",
		Detail: "Choose the .otpcb.json file supplied with a third-party or self-designed PCB. The file must match the detected ESP chip.",
		Action: "pcbProfileCustom", Enabled: true,
	})
	j.ui().update(uiUpdate{
		screen:     screenPCBProfileChoice,
		title:      "Which board is this?",
		subtitle:   friendlyTarget(target) + " on " + port + " answered. Pick the row that matches the physical board. Nothing is erased yet.",
		mode:       j.mode,
		pcbChoices: choices,
	})
	var pcbProfilePath, pcbProfileLabel string
	for pcbProfilePath == "" && pcbProfileLabel == "" {
		action := <-j.actionCh
		if action == "cancel" {
			j.cancelToHome("Clean USB install was cancelled before a PCB layout was selected.")
			return
		}
		if action == "pcbProfile:dev" {
			pcbProfileLabel = "ESP32 development board (no PCB profile)"
			break
		}
		if action == "pcbProfile:dev-n8r2" && target == "esp32s3dev" {
			if _, ok := pkg.Manifest.Targets["esp32s3n8r2"]; !ok {
				continue
			}
			target = "esp32s3n8r2"
			pcbProfileLabel = "ESP32-S3 N8R2 development board (no PCB profile)"
			break
		}
		if strings.HasPrefix(action, "pcbProfile:official:") {
			var selected int
			if _, err := fmt.Sscanf(action, "pcbProfile:official:%d", &selected); err != nil ||
				selected < 0 || selected >= len(targetPackage.PCBProfile.OfficialProfiles) {
				continue
			}
			profile := targetPackage.PCBProfile.OfficialProfiles[selected]
			selectedTarget, err := officialProfileTarget(pkg, target, profile)
			if err != nil {
				j.fail(err)
				return
			}
			target = selectedTarget
			path, err := packageFile(pkg, target, profile.File)
			if err != nil || verifySHA256(path, profile.SHA256) != nil {
				j.fail(errors.New("the selected official PCB profile is missing or corrupt; no board was erased"))
				return
			}
			pcbProfilePath = path
			pcbProfileLabel = profile.Name + " revision " + profile.Revision
			break
		}
		if strings.HasPrefix(action, "pcbProfileCustom:") {
			sourcePath := strings.TrimPrefix(action, "pcbProfileCustom:")
			path, warnings, err := buildCustomPCBProfile(pkg, target, sourcePath)
			if err != nil {
				retryChoices := append([]pcbProfileChoice{{
					Label:   "Profile not accepted",
					Detail:  err.Error(),
					Enabled: false,
				}}, choices...)
				j.ui().update(uiUpdate{screen: screenPCBProfileChoice, title: "Custom PCB profile rejected", subtitle: subtitleForMode(j.mode), mode: j.mode, pcbChoices: retryChoices, appendLog: []string{"Custom PCB profile rejected: " + err.Error()}})
				continue
			}
			pcbProfilePath = path
			pcbProfileLabel = filepath.Base(sourcePath)
			defer os.Remove(path)
			if len(warnings) > 0 {
				j.set(4, total, 43, "Review custom PCB warnings",
					"The profile is structurally valid for this chip, but its designer should review:\n\n• "+strings.Join(warnings, "\n• ")+"\n\nContinue only if these choices match the PCB schematic.",
					"Custom profiles are intentionally permissive after hard chip, GPIO, reference, size, and output-safe-state checks.", true)
				if !j.waitContinue() {
					j.cancelToHome("Clean USB install was cancelled while reviewing the PCB profile.")
					return
				}
			}
			break
		}
	}
	j.addLog("Selected hardware: " + pcbProfileLabel)
	j.set(5, total, 52, "Confirm complete erase", "Found "+friendlyTarget(target)+" on "+port+".\nSelected hardware: "+pcbProfileLabel+".\n\n## Everything on this board will be erased\n• Settings, calibration, logs, Wi-Fi details and any previous PCB profile are deleted.\n• No backup is made. A fresh OpenTurbine is then installed.", "This is the last question before erasing. Cancel if you wanted to update, keep the setup or make a backup first.", true)
	if !j.waitContinue() {
		j.cancelToHome("Clean USB install was cancelled before the board was erased.")
		return
	}

	version := packageVersion(pkg)
	j.addLog("Using package " + version + " for " + friendlyTarget(target))
	j.set(6, total, 64, "Installing OpenTurbine "+version, "Detected "+friendlyTarget(target)+" on "+port+".\nHardware: "+pcbProfileLabel+".\n\nDo not unplug USB or power. The board will be erased and OpenTurbine "+version+" will be installed.", "Package target: "+target+". This is the clean-install path for blank boards and intentional fresh reinstalls.", false)
	if err := flashUSB(esptool, port, target, pkg, pcbProfilePath, j.addLog, func(title, body string) {
		j.ui().update(uiUpdate{screen: screenRunning, title: title, subtitle: subtitleForMode(j.mode), body: body, detail: friendlyTarget(target) + " on " + port + " · Keep USB connected.", step: 6, totalSteps: total, progress: 64, mode: j.mode})
	}, func(percent int) {
		progress := 64 + percent*30/100
		j.ui().update(uiUpdate{screen: screenRunning, title: fmt.Sprintf("Writing and verifying, %d%%", percent), subtitle: subtitleForMode(j.mode), body: "Writing OpenTurbine to " + friendlyTarget(target) + " on " + port + ".\n\nDo not unplug USB or power.", detail: "Each installed image is checked before installation completes.", step: 6, totalSteps: total, progress: progress, mode: j.mode})
	}); err != nil {
		j.fail(err)
		return
	}

	j.success("OpenTurbine installed", "Installed OpenTurbine "+version+" on "+friendlyTarget(target)+" ("+port+").\nHardware: "+pcbProfileLabel+".\n\nAll installed images passed checksum verification.\n\nThe board is restarting with fresh defaults. Connect your computer or phone to the OpenTurbine Wi-Fi network; it has no password until you configure one. Windows may say 'No internet'; that is normal.\n\nOpen http://192.168.4.1 and confirm the version/build shown in About matches the package before reconnecting outputs.")
}

func (j *Job) runExistingUpdate() {
	total := 9
	j.set(1, total, 5, "Downloading update", "Stay connected to your normal internet Wi-Fi. Do not connect to the board Wi-Fi yet.\n\nThe tool is downloading the recommended OpenTurbine update first.", "The board Wi-Fi often has no internet, so this step happens before switching Wi-Fi.", false)
	pkg, err := j.app.ensurePackage()
	if err != nil {
		j.fail(err)
		return
	}

	j.set(2, total, 20, "Connect to board Wi-Fi", "Now switch Wi-Fi.\n\nConnect this computer to the OpenTurbine board Wi-Fi. The Wi-Fi name may be OpenTurbine, your own engine name or, on a new PCB, the ID of its PCB profile, such as openturbine-s3-20261125. Windows may say 'No internet'; that is normal.\n\nAfter connecting, click Continue.", "The tool will look for the board at http://192.168.4.1.", true)
	if !j.waitContinue() {
		j.cancelToHome("Wi-Fi update was cancelled before connecting to the board.")
		return
	}

	j.set(3, total, 25, "Finding board", "The tool is looking for the board at http://192.168.4.1.", "Check that Windows is still connected to the board Wi-Fi.", false)
	if err := waitForECU(25 * time.Second); err != nil {
		j.fail(errors.New("The board was not found. Check that this computer is connected to the board Wi-Fi, then try again. The Wi-Fi name may be OpenTurbine, your own engine name or, on a new PCB, the ID of its PCB profile, such as openturbine-s3-20261125."))
		return
	}

	if err := checkSafeStatus(""); err != nil {
		j.fail(err)
		return
	}

	j.set(4, total, 36, "Saving complete engine file", "Before updating, the tool is saving and validating the board's hardware, settings, sequences, and calibration.\n\nThe update will not start unless this restorable file is complete.", "The engine file contains the board Wi-Fi password. Keep it private.", false)
	bpath, ecu, err := backupConfig()
	if err != nil {
		j.fail(fmt.Errorf("Engine file backup failed. The update was not started. Reconnect to the board Wi-Fi and try again. %w", err))
		return
	}
	j.backupPath = bpath
	j.addLog("Engine file backup saved: " + bpath)
	backup, err := os.ReadFile(bpath)
	if err != nil {
		j.fail(fmt.Errorf("Could not read the saved engine file before updating: %w", err))
		return
	}

	target, err := chooseTargetForOTA(pkg, ecu)
	if errors.Is(err, errUpdateECU) {
		j.fail(err)
		return
	}
	if err != nil {
		j.fail(errors.New("The tool could not identify this board safely, so no firmware was uploaded. Do not guess the target. Your complete engine-file backup was saved before this check. Keep that backup before attempting recovery. A clean USB reinstall can recover a supported board, but it erases the board and the engine file must then be restored."))
		return
	}
	if target != "" {
		j.addLog("Using update target: " + friendlyTarget(target))
	}
	if err := checkSafeStatus(ecu); err != nil {
		j.fail(err)
		return
	}
	version := packageVersion(pkg)
	j.addLog("Using package " + version + " for " + friendlyTarget(target))
	firmware, err := firmwarePath(pkg, target)
	if err != nil {
		j.fail(err)
		return
	}

	j.set(5, total, 50, "Updating OpenTurbine "+version, "Target: "+friendlyTarget(target)+".\n\nDo not unplug power. The board will restart after this step.", "Package target: "+target+". The tool will check the connection automatically after restart and ask only if it cannot reconnect.", false)
	if err := postFirmwareChunks(ecuBaseURL+"/api/firmware_chunk", firmware, ecu, 10*time.Minute, func(done, totalBytes int64) {
		if totalBytes > 0 {
			p := 50 + int((done*15)/totalBytes)
			j.ui().update(uiUpdate{screen: screenRunning, title: "Updating board software", subtitle: subtitleForMode(j.mode), body: fmt.Sprintf("Sending board software to the OpenTurbine board... %d%%", int((done*100)/totalBytes)), detail: "Do not unplug power. Keep this computer connected to the board Wi-Fi.", step: 5, totalSteps: total, progress: p, mode: j.mode})
		}
	}); err != nil {
		if !errors.Is(err, errUpdateUnconfirmed) {
			j.fail(fmt.Errorf("Board software update failed: %w", err))
			return
		}
		j.addLog("The final firmware reply was unconfirmed. Checking what is installed before sending dashboard files.")
	}

	for {
		started := time.Now()
		report := func(message string) {
			j.set(6, total, 68, "Reconnecting after restart", message,
				fmt.Sprintf("Elapsed: %s. Checking the installed firmware automatically. Keep connected to the board Wi-Fi.", time.Since(started).Round(time.Second)), false)
		}
		err := waitForUpdatedECUWithProgress(75*time.Second, version, target, pkg.Manifest.Targets[target].BuildID, ecu, report)
		if err == nil {
			break
		}
		j.addLog("Automatic reconnect incomplete: " + err.Error())
		j.set(6, total, 68, "Reconnect to board Wi-Fi", "The tool could not confirm the updated board.\n\n"+err.Error()+"\n\nReconnect to this board's Wi-Fi, then click Continue to check again, or cancel.", "Firmware upload has finished. Retrying checks the board only; it does not upload firmware again.", true)
		if !j.waitContinue() {
			j.cancelToHome("Firmware upload finished; reconnect was cancelled before dashboard files were sent. Keep the engine-file backup.")
			return
		}
	}
	j.set(7, total, 72, "Board software verified", "The expected firmware is running on the board. Preparing dashboard files.", "", false)

	assets, err := webAssetPaths(pkg, target)
	if err != nil {
		j.fail(err)
		return
	}
	j.set(8, total, 82, "Updating dashboard", "Do not unplug power. The tool is updating the OpenTurbine dashboard files.", "Keep this computer connected to the board Wi-Fi until this step finishes.", false)
	if err := postWebAssetChunksWithRecovery(ecuBaseURL+"/api/web_asset_chunk", assets, ecu, 10*time.Minute, func() error { return checkSafeStatus(ecu) }, j.addLog, func(done, totalBytes int64) {
		if totalBytes > 0 {
			p := 82 + int((done*10)/totalBytes)
			j.ui().update(uiUpdate{screen: screenRunning, title: "Updating dashboard", subtitle: subtitleForMode(j.mode), body: fmt.Sprintf("Sending dashboard files to the OpenTurbine board... %d%%", int((done*100)/totalBytes)), detail: "Keep this computer connected to the board Wi-Fi until this finishes.", step: 8, totalSteps: total, progress: p, mode: j.mode})
		}
	}); err != nil {
		if !errors.Is(err, errUpdateUnconfirmed) {
			j.fail(fmt.Errorf("Dashboard update failed: %w", err))
			return
		}
		j.addLog("The final dashboard reply was unconfirmed. Checking the installed files.")
	}

	var setupSummary string
	for {
		started := time.Now()
		report := func(message string) {
			j.set(9, total, 95, "Checking the updated board", message,
				fmt.Sprintf("Elapsed: %s. Verification only, no files are being uploaded. Keep connected to the board Wi-Fi.", time.Since(started).Round(time.Second)), false)
		}
		report("Waiting for OpenTurbine to respond after restart…")
		err := waitForUpdatedECUWithProgress(75*time.Second, version, target, pkg.Manifest.Targets[target].BuildID, ecu, report)
		if err == nil {
			err = verifyUpdatedECUWithProgress(version, target, pkg.Manifest.Targets[target].BuildID, assets, ecu, report)
		}
		if err == nil {
			report("Checking the saved engine setup against the backup…")
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			var saved []byte
			saved, err = readVerificationURL(ctx, ecuBaseURL+"/api/ecu_config", ecu, nil)
			cancel()
			if err == nil {
				setupSummary, err = compareUpdatedEngineSetup(backup, saved)
			}
		}
		if err == nil {
			break
		}
		j.addLog("Verification incomplete: " + err.Error())
		j.writeLog("verification incomplete", err.Error())
		j.set(9, total, 95, "Retry final verification", "Uploads have finished, but verification did not complete.\n\n"+err.Error()+"\n\nCheck the board Wi-Fi, then click Continue to retry verification only, or cancel.", "Your engine-file backup is retained. Retry does not upload firmware or dashboard files again.", true)
		if !j.waitContinue() {
			j.cancelToHome("Uploads finished; final verification was cancelled. The update is not confirmed. Keep the engine-file backup and verify the ECU before use.")
			return
		}
	}
	j.success("Update complete", "Verified OpenTurbine "+version+" for "+friendlyTarget(target)+".\nFirmware identity and all "+strconv.Itoa(len(assets))+" dashboard files match the update package.\n\n"+setupSummary+"\n\nYour complete engine file was saved here:\n"+bpath+"\n\nOpen http://192.168.4.1 and check the setup before using fuel.")
}

func compareUpdatedEngineSetup(backup, saved []byte) (string, error) {
	type engineSetup struct {
		Hardware map[string]any `json:"hardware"`
		Settings map[string]any `json:"settings"`
	}
	var before, after engineSetup
	if err := json.Unmarshal(backup, &before); err != nil {
		return "", fmt.Errorf("Could not read the backed-up setup: %w", err)
	}
	if err := json.Unmarshal(saved, &after); err != nil {
		return "", fmt.Errorf("Could not read the saved setup after the update: %w", err)
	}
	profile, _ := before.Hardware["profile_id"].(string)
	if profile == "" || after.Hardware["profile_id"] != profile || after.Settings["profile_id"] != profile {
		return "", errors.New("The saved engine profile could not be confirmed after the update. Keep the backup and check the ECU setup.")
	}
	delete(before.Settings, "stats")
	delete(after.Settings, "stats")
	var changed []string
	if !reflect.DeepEqual(before.Hardware, after.Hardware) {
		changed = append(changed, "Hardware")
	}
	if !reflect.DeepEqual(before.Settings, after.Settings) {
		changed = append(changed, "Settings")
	}
	if len(changed) > 0 {
		return "Engine profile: " + profile + ". Review " + strings.Join(changed, " and ") + " against the backup before use. The saved values differ after the update.", nil
	}
	return "Saved hardware and settings for “" + profile + "” match the backup.", nil
}

type firmwareIdentity struct {
	Project    string `json:"project"`
	Version    string `json:"firmware_version"`
	Target     string `json:"target"`
	BuildID    string `json:"build_id"`
	OTAAllowed bool   `json:"ota_allowed"`
}

func verifyUpdatedECU(expectedVersion, expectedTarget, expectedBuildID string, assetPaths []string) error {
	return verifyUpdatedECUWithProgress(expectedVersion, expectedTarget, expectedBuildID, assetPaths, "", nil)
}

// Retry reads only. Identity and byte mismatches never become successful retries.
func readVerificationURL(parent context.Context, url, expectedECU string, report func(string)) ([]byte, error) {
	var last error
	for attempt := 1; attempt <= 3; attempt++ {
		ctx, cancel := context.WithTimeout(parent, 8*time.Second)
		req, _ := http.NewRequestWithContext(ctx, "GET", url, nil)
		resp, err := http.DefaultClient.Do(req)
		var body []byte
		if err == nil {
			if err := checkUpdateECU(resp, expectedECU, resp.StatusCode >= 200 && resp.StatusCode < 300); err != nil {
				resp.Body.Close()
				cancel()
				return nil, err
			}
			body, err = io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024+1))
			resp.Body.Close()
			if err == nil && (resp.StatusCode < 200 || resp.StatusCode >= 300) {
				err = fmt.Errorf("HTTP %d", resp.StatusCode)
			}
			if len(body) > 2*1024*1024 {
				err = errors.New("response exceeds verification limit")
			}
		}
		cancel()
		if err == nil {
			return body, nil
		}
		last = err
		if parent.Err() != nil {
			return nil, parent.Err()
		}
		if attempt < 3 {
			if report != nil {
				report(fmt.Sprintf("Read interrupted (%v). Retrying %d/3…", err, attempt+1))
			}
			select {
			case <-parent.Done():
				return nil, parent.Err()
			case <-time.After(time.Second):
			}
		}
	}
	return nil, last
}

func verifyUpdatedECUWithProgress(expectedVersion, expectedTarget, expectedBuildID string, assetPaths []string, expectedECU string, report func(string)) error {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	if report != nil {
		report("Checking firmware version, target and build identity…")
	}
	body, err := readVerificationURL(ctx, ecuBaseURL+"/api/device_info", expectedECU, report)
	if err != nil {
		return fmt.Errorf("could not read firmware identity: %w", err)
	}
	var info firmwareIdentity
	if json.Unmarshal(body, &info) != nil {
		return fmt.Errorf("board did not return valid firmware identity")
	}
	if info.Project != "OpenTurbine" || info.Version != expectedVersion {
		return fmt.Errorf("firmware version is %q, expected %q", info.Version, expectedVersion)
	}
	if info.Target != expectedTarget || info.BuildID != expectedBuildID {
		return fmt.Errorf("installed identity is target %q build %q; expected target %q build %q; retry the update or use USB recovery",
			info.Target, info.BuildID, expectedTarget, expectedBuildID)
	}

	for index, localPath := range assetPaths {
		name := filepath.Base(localPath)
		if report != nil {
			report(fmt.Sprintf("Checking dashboard file %d of %d: %s", index+1, len(assetPaths), name))
		}
		urlPath := "/" + strings.TrimSuffix(name, ".gz")
		remote, err := readVerificationURL(ctx, ecuBaseURL+urlPath+"?verify="+fmt.Sprint(time.Now().UnixNano()), "", report)
		if err != nil {
			return fmt.Errorf("could not read dashboard file %s: %w", name, err)
		}
		local, err := readGzipFile(localPath)
		if err != nil {
			return fmt.Errorf("could not verify packaged file %s: %w", name, err)
		}
		// Go normally decompresses Content-Encoding:gzip automatically. If a
		// transport leaves raw gzip bytes, normalize those before comparing.
		if len(remote) >= 2 && remote[0] == 0x1f && remote[1] == 0x8b {
			remote, err = gunzipBytes(remote)
			if err != nil {
				return fmt.Errorf("board served corrupt gzip for %s", name)
			}
		}
		if !bytes.Equal(remote, local) {
			return fmt.Errorf("dashboard file %s does not match the update package", name)
		}
		if report != nil {
			report(fmt.Sprintf("Verified dashboard file %d of %d: %s", index+1, len(assetPaths), name))
		}
	}
	return nil
}

func readGzipFile(path string) ([]byte, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return gunzipBytes(data)
}

func gunzipBytes(data []byte) ([]byte, error) {
	zr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	defer zr.Close()
	return io.ReadAll(io.LimitReader(zr, 2*1024*1024))
}

func (j *Job) writeLog(status, msg string) {
	dir := filepath.Dir(j.logPath())
	_ = os.MkdirAll(dir, 0755)
	j.mu.Lock()
	defer j.mu.Unlock()
	var b strings.Builder
	b.WriteString("OpenTurbine Setup Tool " + appVersion + "\r\n")
	b.WriteString("Status: " + status + "\r\n")
	b.WriteString("Mode: " + j.mode + "\r\n")
	if j.backupPath != "" {
		b.WriteString("Backup: " + j.backupPath + "\r\n")
	}
	b.WriteString("Message: " + msg + "\r\n\r\n")
	for _, l := range j.logs {
		b.WriteString(l + "\r\n")
	}
	_ = os.WriteFile(filepath.Join(dir, "update_log.txt"), []byte(b.String()), 0644)
}

func (j *Job) logPath() string {
	dir := j.app.workDir
	if j.backupPath != "" {
		dir = filepath.Dir(j.backupPath)
	}
	return filepath.Join(dir, "update_log.txt")
}

func usbRecoveryAdvice(lower string) string {
	switch {
	case strings.Contains(lower, "access is denied"), strings.Contains(lower, "permissionerror"), strings.Contains(lower, "port is busy"):
		return "Close serial monitors and other apps using the COM port, then reconnect USB."
	case strings.Contains(lower, "failed to connect"), strings.Contains(lower, "wrong boot mode"), strings.Contains(lower, "no serial data received"):
		return "Hold BOOT, tap EN/RESET if the board has it, then retry with BOOT held until writing starts. Release BOOT once writing begins."
	default:
		return "Check USB power and use a short data cable directly to the computer. Avoid loose cables and unpowered hubs. See Show details for the original USB error."
	}
}

func friendlyError(s string) string {
	lower := strings.ToLower(s)
	switch {
	case strings.Contains(lower, "engine file backup failed"):
		return "Engine file backup failed.\n\nThe update was not started. Reconnect to the board Wi-Fi and try again."
	case strings.Contains(lower, "board was not found") || strings.Contains(lower, "could not reconnect"):
		return "The board was not found.\n\nCheck that this computer is connected to the board Wi-Fi. The Wi-Fi name may be OpenTurbine, your own engine name or, on a new PCB, the ID of its PCB profile, such as openturbine-s3-20261125. Windows may say 'No internet'; that is normal."
	case strings.Contains(lower, "no usb board"):
		return "No USB board was found.\n\nPlug the board into USB. If needed, hold BOOT on the board and try again. Use a USB data cable, not a charge-only cable."
	case strings.Contains(lower, "usb erase failed"):
		return "USB erase did not complete. The selected board may already be partly erased.\n\n" + usbRecoveryAdvice(lower) + "\n\nRetry Clean install / reinstall on the same board to finish the installation."
	case strings.Contains(lower, "usb install failed"):
		return "USB writing or verification did not complete. OpenTurbine is not ready to use on this board.\n\n" + usbRecoveryAdvice(lower) + "\n\nRetry Clean install / reinstall on the same board; it will erase and install again."
	case
		strings.Contains(lower, "failed to connect") ||
			strings.Contains(lower, "wrong boot mode") ||
			strings.Contains(lower, "timed out waiting") ||
			strings.Contains(lower, "no serial data received") ||
			strings.Contains(lower, "serial data stream stopped") ||
			strings.Contains(lower, "bootloader did not answer"):
		return "The board did not enter USB boot mode.\n\nHold BOOT on the ESP32 board, click Back to start, and try Clean install / reinstall again. Keep BOOT held until the tool starts writing, then release it.\n\nRemember: the clean-install path erases the selected board. Also check that no serial monitor or other app is using the COM port."
	case strings.Contains(lower, "missing tools\\esptool.exe") ||
		strings.Contains(lower, "needs esptool.exe") ||
		strings.Contains(lower, "include tools\\esptool.exe"):
		return "USB setup files are incomplete.\n\nThe recommended OpenTurbine package must include tools\\esptool.exe, or esptool.exe must be placed next to this app."
	case strings.Contains(lower, "not in standby"):
		return "The board is not in STANDBY.\n\nStop the engine, make sure no actuator test is running, then update again."
	case strings.Contains(lower, "download"):
		return "The update could not be downloaded.\n\nStay connected to your normal internet Wi-Fi and click Retry. If this is an offline or test installation, place OpenTurbine_Recommended.zip next to the app."
	default:
		return s
	}
}

func oneLine(s string) string { return strings.Join(strings.Fields(s), " ") }

// PCB selection can choose a more specific image of the detected chip.
// Validate before erase rather than silently falling back to a generic image.
func officialProfileTarget(pkg *Package, detected string, profile ManifestPCBProfile) (string, error) {
	selected := profile.FirmwareTarget
	if selected == "" {
		selected = detected
	}
	if selected != detected && !(detected == "esp32s3dev" && selected == "esp32s3n8r2") {
		return "", errors.New("the PCB firmware does not match the detected ESP chip; no board was erased")
	}
	image, ok := pkg.Manifest.Targets[selected]
	if !ok {
		return "", errors.New("the matching PCB firmware is missing from this package; no board was erased")
	}
	for _, candidate := range image.PCBProfile.OfficialProfiles {
		if candidate.ID == profile.ID && candidate.Revision == profile.Revision && candidate.File == profile.File && candidate.SHA256 == profile.SHA256 {
			return selected, nil
		}
	}
	return "", errors.New("the PCB profile does not match its firmware package; no board was erased")
}

func friendlyTarget(t string) string {
	if t == "esp32s3n8r2" {
		return "ESP32-S3 N8R2"
	}
	if t == "esp32s3dev" {
		return "ESP32-S3"
	}
	if t == "esp32dev" {
		return "ESP32"
	}
	return t
}

func packageVersion(pkg *Package) string {
	if pkg == nil || strings.TrimSpace(pkg.Manifest.Version) == "" {
		return "from the recommended package"
	}
	return strings.TrimSpace(pkg.Manifest.Version)
}

// ---------------- Update / flashing backend ----------------

func (a *App) ensurePackage() (*Package, error) {
	return a.ensurePackageWithProgress(nil)
}

func (a *App) ensurePackageWithProgress(progress func(string, int)) (*Package, error) {
	a.packageMu.Lock()
	defer a.packageMu.Unlock()
	if a.packageReady != nil {
		return a.packageReady, nil
	}
	exe, _ := os.Executable()
	base := "."
	if exe != "" {
		base = filepath.Dir(exe)
	}
	if pkg, found, err := loadExplicitLocalPackage(base); found {
		if err != nil {
			return nil, err
		}
		if progress != nil {
			progress("Using the OpenTurbine package placed beside this Setup Tool ("+packageVersion(pkg)+").", 94)
		}
		a.packageReady = pkg
		return pkg, nil
	}
	var cachedFallbackErr error
	// A package downloaded and checksum-verified by this tool is kept in the
	// setup data directory. Load it as an offline fallback, but still try the
	// current GitHub release first so the flasher never silently stays on an
	// old firmware forever. The sidecar hash makes the fallback explicit and
	// integrity-checked rather than an unverified stale ZIP.
	cachedPath := filepath.Join(a.workDir, "packages", "OpenTurbine_Recommended.zip")
	var cachedFallback *Package
	if fileExists(cachedPath) {
		if progress != nil {
			progress("Checking the previously verified package cache.", 18)
		}
		if pkg, err := loadVerifiedCachedPackage(cachedPath); err == nil {
			cachedFallback = pkg
		} else {
			cachedFallbackErr = fmt.Errorf("the cached OpenTurbine package is no longer valid: %w", err)
		}
	}
	url := strings.TrimSpace(a.config.PackageURL)
	if url == "" {
		url = defaultPackageURL
	}
	dst := filepath.Join(a.workDir, "packages", "OpenTurbine_Recommended.zip")
	if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
		return nil, err
	}
	if progress != nil {
		progress("Downloading the recommended OpenTurbine files from GitHub.", 34)
	}
	downloadStarted := time.Now()
	downloadProgress := func(done, total int64) {
		if progress == nil {
			return
		}
		elapsed := time.Since(downloadStarted).Seconds()
		if elapsed < 0.1 {
			elapsed = 0.1
		}
		rate := int64(float64(done) / elapsed)
		line := fmt.Sprintf("Downloading setup files… %s", formatBytes(done))
		if total > 0 {
			pct := 34 + int((done*42)/total)
			remaining := total - done
			eta := time.Duration(float64(remaining)/float64(maxInt64(rate, 1))) * time.Second
			line = fmt.Sprintf("Downloading setup files… %d%% (%s of %s) • %s/s • about %s left", int((done*100)/total), formatBytes(done), formatBytes(total), formatBytes(rate), formatDuration(eta))
			progress(line, pct)
		} else {
			progress(line+" • "+formatBytes(rate)+"/s", 42)
		}
	}
	usedURL, downloadErr := downloadRecommendedPackage(url, dst, downloadProgress)
	if downloadErr != nil {
		if cachedFallback != nil {
			if progress != nil {
				progress("GitHub unavailable; using previously verified cached package ("+packageVersion(cachedFallback)+").", 80)
			}
			a.packageReady = cachedFallback
			return cachedFallback, nil
		}
		if cachedFallbackErr != nil {
			return nil, fmt.Errorf("could not download the latest OpenTurbine package, and the cached fallback is invalid: %v; download details: %w", cachedFallbackErr, downloadErr)
		}
		return nil, fmt.Errorf("could not download the latest OpenTurbine_Recommended.zip from GitHub Releases. Reconnect to normal internet Wi-Fi and reopen the Setup Tool; a cached older release is never installed silently. Details: %w", downloadErr)
	}
	if cachedFallback != nil {
		cachedFallback.cleanup()
	}
	if progress != nil {
		progress("Checking downloaded OpenTurbine package checksum.", 78)
	}
	if err := verifyRemoteSHA256(usedURL+".sha256", dst); err != nil {
		_ = os.Remove(dst)
		return nil, err
	}
	if sum, err := sha256File(dst); err == nil {
		// Failure to write the optional cache marker does not invalidate a
		// freshly verified package; it only means the next launch may download
		// it again.
		_ = os.WriteFile(dst+".sha256", []byte(sum+"\n"), 0600)
	}
	if progress != nil {
		progress("Checking downloaded OpenTurbine package.", 80)
	}
	pkg, err := loadPackageFromZip(dst)
	if err != nil {
		_ = os.Remove(dst)
		return nil, fmt.Errorf("the downloaded OpenTurbine package could not be opened: %w", err)
	}
	if _, eerr := findEsptool(pkg); eerr != nil {
		return nil, fmt.Errorf("the downloaded OpenTurbine package is missing tools\\esptool.exe, needed for clean USB installation: %w", eerr)
	}
	if progress != nil {
		progress("OpenTurbine setup files are ready.", 94)
	}
	a.packageReady = pkg
	return pkg, nil
}

// loadExplicitLocalPackage implements the offline/pinned release contract: a
// package deliberately placed beside the Setup Tool wins over GitHub and the
// download cache. If it exists but is invalid, fail loudly instead of silently
// installing a different release.
func loadExplicitLocalPackage(base string) (*Package, bool, error) {
	dir := filepath.Join(base, "package")
	if fileExists(filepath.Join(dir, "manifest.json")) {
		pkg, err := loadPackageFromDir(dir)
		if err != nil {
			return nil, true, fmt.Errorf("the local OpenTurbine package directory could not be opened: %w", err)
		}
		if _, err := findEsptool(pkg); err != nil {
			pkg.cleanup()
			return nil, true, fmt.Errorf("the local OpenTurbine package is missing tools\\esptool.exe, needed for clean USB installation: %w", err)
		}
		return pkg, true, nil
	}
	for _, path := range []string{
		filepath.Join(base, "OpenTurbine_Recommended.zip"),
		filepath.Join(dir, "OpenTurbine_Recommended.zip"),
	} {
		if !fileExists(path) {
			continue
		}
		pkg, err := loadPackageFromZip(path)
		if err != nil {
			return nil, true, fmt.Errorf("the local OpenTurbine package could not be opened: %w", err)
		}
		if _, err := findEsptool(pkg); err != nil {
			pkg.cleanup()
			return nil, true, fmt.Errorf("the local OpenTurbine package is missing tools\\esptool.exe, needed for clean USB installation: %w", err)
		}
		return pkg, true, nil
	}
	return nil, false, nil
}

func loadVerifiedCachedPackage(zipPath string) (*Package, error) {
	marker, err := os.ReadFile(zipPath + ".sha256")
	if err != nil {
		return nil, errors.New("the package checksum marker is missing")
	}
	expected := regexp.MustCompile(`(?i)[a-f0-9]{64}`).FindString(string(marker))
	if expected == "" {
		return nil, errors.New("the package checksum marker is invalid")
	}
	if err := verifySHA256(zipPath, expected); err != nil {
		return nil, err
	}
	pkg, err := loadPackageFromZip(zipPath)
	if err != nil {
		return nil, err
	}
	if _, err := findEsptool(pkg); err != nil {
		pkg.cleanup()
		return nil, fmt.Errorf("cached package is missing tools\\esptool.exe: %w", err)
	}
	return pkg, nil
}

func sha256File(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

func formatBytes(value int64) string {
	if value < 1024 {
		return fmt.Sprintf("%d B", value)
	}
	if value < 1024*1024 {
		return fmt.Sprintf("%.1f KB", float64(value)/1024)
	}
	if value < 1024*1024*1024 {
		return fmt.Sprintf("%.1f MB", float64(value)/(1024*1024))
	}
	return fmt.Sprintf("%.1f GB", float64(value)/(1024*1024*1024))
}

func formatDuration(value time.Duration) string {
	if value < time.Second {
		return "under 1 s"
	}
	seconds := int(value.Round(time.Second) / time.Second)
	if seconds < 60 {
		return fmt.Sprintf("%d s", seconds)
	}
	return fmt.Sprintf("%d min %02d s", seconds/60, seconds%60)
}

func downloadRecommendedPackage(configuredURL, dst string,
	progress func(done, total int64)) (string, error) {
	configuredURL = strings.TrimSpace(configuredURL)
	resolvedURL := ""
	if strings.EqualFold(strings.TrimSpace(configuredURL), defaultPackageURL) {
		if resolved, err := githubLatestReleaseAssetURL("OpenTurbine_Recommended.zip"); err == nil {
			resolvedURL = resolved
		}
	}
	urls := recommendedPackageURLs(configuredURL, resolvedURL)
	var failures []string
	for _, candidate := range urls {
		for attempt := 1; attempt <= 3; attempt++ {
			if err := downloadFileWithProgress(candidate, dst, progress); err == nil {
				return candidate, nil
			} else {
				failures = append(failures,
					fmt.Sprintf("%s (attempt %d): %v", candidate, attempt, err))
			}
		}
	}
	return "", errors.New(strings.Join(failures, "; "))
}

func recommendedPackageURLs(configuredURL, resolvedURL string) []string {
	configuredURL = strings.TrimSpace(configuredURL)
	resolvedURL = strings.TrimSpace(resolvedURL)
	// Prefer the immutable tag-specific URL returned by GitHub's API. The
	// stable /releases/latest URL can remain cached briefly after publication.
	if resolvedURL != "" && !strings.EqualFold(resolvedURL, configuredURL) {
		return []string{resolvedURL, configuredURL}
	}
	return []string{configuredURL}
}

func githubLatestReleaseAssetURL(name string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET",
		"https://api.github.com/repos/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU/releases/latest", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "OpenTurbineSetupTool/"+appVersion)
	resp, err := downloadHTTPClient().Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("GitHub release lookup returned %s", resp.Status)
	}
	var release struct {
		Assets []struct {
			Name string `json:"name"`
			URL  string `json:"browser_download_url"`
		} `json:"assets"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&release); err != nil {
		return "", err
	}
	for _, asset := range release.Assets {
		if asset.Name == name && strings.HasPrefix(strings.ToLower(asset.URL), "https://") {
			return asset.URL, nil
		}
	}
	return "", fmt.Errorf("latest release has no %s asset", name)
}

func verifyRemoteSHA256(shaURL, path string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", shaURL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "OpenTurbineSetupTool/"+appVersion)
	resp, err := downloadHTTPClient().Do(req)
	if err != nil {
		return fmt.Errorf("could not download package checksum: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("package checksum download returned %s", resp.Status)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if err != nil {
		return err
	}
	re := regexp.MustCompile(`(?i)[a-f0-9]{64}`)
	expected := re.FindString(string(body))
	if expected == "" {
		return fmt.Errorf("downloaded checksum file did not contain a SHA-256 value")
	}
	return verifySHA256(path, expected)
}

func downloadFile(url, dst string) error {
	return downloadFileWithProgress(url, dst, nil)
}

func downloadFileWithProgress(url, dst string, progress func(done, total int64)) error {
	if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(url)), "https://") {
		return fmt.Errorf("package URL must use HTTPS")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "OpenTurbineSetupTool/"+appVersion)
	resp, err := downloadHTTPClient().Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("download returned %s", resp.Status)
	}
	if resp.ContentLength > maxPackageDownloadBytes {
		return fmt.Errorf("download is %d bytes; package limit is %d bytes", resp.ContentLength, maxPackageDownloadBytes)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
		return err
	}
	tmp := dst + ".tmp"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	written, copyErr := copyWithProgress(f, io.LimitReader(resp.Body, maxPackageDownloadBytes+1), resp.ContentLength, progress)
	if copyErr == nil && written > maxPackageDownloadBytes {
		copyErr = fmt.Errorf("download exceeded the %d-byte package limit", maxPackageDownloadBytes)
	}
	closeErr := f.Close()
	if copyErr != nil {
		_ = os.Remove(tmp)
		return copyErr
	}
	if closeErr != nil {
		_ = os.Remove(tmp)
		return closeErr
	}
	// Windows does not replace an existing destination with os.Rename.
	_ = os.Remove(dst)
	return os.Rename(tmp, dst)
}

func downloadHTTPClient() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DialContext = (&net.Dialer{
		Timeout:   30 * time.Second,
		KeepAlive: 30 * time.Second,
	}).DialContext
	transport.TLSHandshakeTimeout = 30 * time.Second
	transport.ResponseHeaderTimeout = 45 * time.Second
	transport.IdleConnTimeout = 45 * time.Second
	return &http.Client{Transport: transport}
}

func copyWithProgress(dst io.Writer, src io.Reader, total int64, progress func(done, total int64)) (int64, error) {
	if progress == nil {
		return io.Copy(dst, src)
	}
	buf := make([]byte, 64*1024)
	var done int64
	last := time.Now().Add(-time.Second)
	for {
		n, rerr := src.Read(buf)
		if n > 0 {
			wn, werr := dst.Write(buf[:n])
			done += int64(wn)
			if time.Since(last) > 250*time.Millisecond || (total > 0 && done >= total) {
				progress(done, total)
				last = time.Now()
			}
			if werr != nil {
				return done, werr
			}
			if wn != n {
				return done, io.ErrShortWrite
			}
		}
		if rerr == io.EOF {
			progress(done, total)
			return done, nil
		}
		if rerr != nil {
			return done, rerr
		}
	}
}

func loadPackageFromZip(zipPath string) (*Package, error) {
	root := filepath.Join(os.TempDir(), "openturbine_setup_pkg_"+fmt.Sprintf("%d", time.Now().UnixNano()))
	if err := unzip(zipPath, root); err != nil {
		_ = os.RemoveAll(root)
		return nil, err
	}
	pkg, err := loadPackageFromDir(root)
	if err != nil {
		_ = os.RemoveAll(root)
		return nil, err
	}
	pkg.Temporary = true
	return pkg, nil
}

func loadPackageFromDir(root string) (*Package, error) {
	data, err := os.ReadFile(filepath.Join(root, "manifest.json"))
	if err != nil {
		return nil, fmt.Errorf("setup package is missing manifest.json")
	}
	var m Manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, fmt.Errorf("setup package manifest is not valid JSON: %w", err)
	}
	if strings.TrimSpace(m.Project) != "" && !strings.EqualFold(strings.TrimSpace(m.Project), "OpenTurbine") {
		return nil, fmt.Errorf("this setup package is not for OpenTurbine")
	}
	if err := validateManifestCompatibility(m); err != nil {
		return nil, err
	}
	for name, target := range m.Targets {
		if !regexp.MustCompile(`^0x[0-9a-fA-F]+$`).MatchString(target.PCBProfile.Address) ||
			target.PCBProfile.Size < 32 {
			return nil, fmt.Errorf("setup package target %s has invalid PCB-profile partition metadata", name)
		}
		if len(target.USBFlash) == 0 || strings.TrimSpace(target.BuildID) == "" {
			return nil, fmt.Errorf("setup package target %s is missing image/build metadata", name)
		}
		for _, image := range target.USBFlash {
			if image.Target != name || image.Bytes <= 0 ||
				!regexp.MustCompile(`^[0-9a-fA-F]{64}$`).MatchString(image.SHA256) ||
				strings.TrimSpace(image.Version) == "" || strings.TrimSpace(image.SourceCommit) == "" {
				return nil, fmt.Errorf("setup package target %s has incomplete metadata for %s", name, image.File)
			}
			if image.File == target.FirmwareOTA && image.BuildID != target.BuildID {
				return nil, fmt.Errorf("setup package target %s firmware build ID is inconsistent", name)
			}
		}
	}
	return &Package{Root: root, Manifest: m}, nil
}

func validateManifestCompatibility(m Manifest) error {
	if m.PackageSchema != requiredPackageSchema {
		return fmt.Errorf("This setup package uses format %d, but this Setup Tool supports format %d.\nDownload the latest OpenTurbine Setup Tool.", m.PackageSchema, requiredPackageSchema)
	}
	minimum := strings.TrimSpace(m.MinimumSetupToolVersion)
	if minimum == "" {
		return fmt.Errorf("This setup package does not declare a minimum compatible Setup Tool version.\nDownload the latest OpenTurbine Setup Tool.")
	}
	ok, err := versionAtLeast(appVersion, minimum)
	if err != nil {
		return fmt.Errorf("setup package has an invalid minimum_setup_tool_version %q", minimum)
	}
	if !ok {
		return fmt.Errorf("OpenTurbine %s needs Setup Tool %s or newer; this copy is %s.\nDownload the latest OpenTurbine Setup Tool.", strings.TrimSpace(m.Version), minimum, appVersion)
	}
	return nil
}

func versionAtLeast(current, minimum string) (bool, error) {
	parse := func(value string) ([]int, error) {
		value = strings.TrimPrefix(strings.TrimSpace(value), "v")
		parts := strings.Split(value, ".")
		if len(parts) < 2 || len(parts) > 4 {
			return nil, fmt.Errorf("invalid version")
		}
		out := make([]int, len(parts))
		for i, part := range parts {
			if part == "" {
				return nil, fmt.Errorf("invalid version")
			}
			for _, ch := range part {
				if ch < '0' || ch > '9' {
					return nil, fmt.Errorf("invalid version")
				}
				out[i] = out[i]*10 + int(ch-'0')
			}
		}
		return out, nil
	}
	have, err := parse(current)
	if err != nil {
		return false, err
	}
	need, err := parse(minimum)
	if err != nil {
		return false, err
	}
	width := len(have)
	if len(need) > width {
		width = len(need)
	}
	for i := 0; i < width; i++ {
		havePart, needPart := 0, 0
		if i < len(have) {
			havePart = have[i]
		}
		if i < len(need) {
			needPart = need[i]
		}
		if havePart != needPart {
			return havePart > needPart, nil
		}
	}
	return true, nil
}

func unzip(src, dst string) error {
	r, err := zip.OpenReader(src)
	if err != nil {
		return err
	}
	defer r.Close()
	if len(r.File) > maxPackageEntries {
		return fmt.Errorf("package has %d entries; limit is %d", len(r.File), maxPackageEntries)
	}
	var expanded int64
	for _, f := range r.File {
		clean := filepath.Clean(f.Name)
		if strings.HasPrefix(clean, "..") || filepath.IsAbs(clean) {
			return fmt.Errorf("unsafe package path: %s", f.Name)
		}
		p := filepath.Join(dst, clean)
		rel, relErr := filepath.Rel(dst, p)
		if relErr != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
			return fmt.Errorf("package entry escapes extraction root: %s", f.Name)
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(p, 0755); err != nil {
				return err
			}
			continue
		}
		if f.FileInfo().Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("package symbolic links are not allowed: %s", f.Name)
		}
		declared := int64(f.UncompressedSize64)
		if declared < 0 || declared > maxPackageFileBytes {
			return fmt.Errorf("package entry %s exceeds the %d-byte file limit", f.Name, maxPackageFileBytes)
		}
		if expanded+declared > maxPackageExpandedBytes {
			return fmt.Errorf("package exceeds the %d-byte expanded-size limit", maxPackageExpandedBytes)
		}
		if err := os.MkdirAll(filepath.Dir(p), 0755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.Create(p)
		if err != nil {
			rc.Close()
			return err
		}
		written, copyErr := io.Copy(out, io.LimitReader(rc, maxPackageFileBytes+1))
		closeErr := out.Close()
		rc.Close()
		if copyErr != nil {
			return copyErr
		}
		if written > maxPackageFileBytes || written != declared {
			return fmt.Errorf("package entry %s expanded to an unexpected size", f.Name)
		}
		expanded += written
		if closeErr != nil {
			return closeErr
		}
	}
	return nil
}

func findEsptool(pkg *Package) (string, error) {
	exe, _ := os.Executable()
	base := "."
	if exe != "" {
		base = filepath.Dir(exe)
	}
	names := []string{
		filepath.Join(base, "tools", "esptool.exe"),
		filepath.Join(base, "esptool.exe"),
	}
	if pkg != nil {
		names = append(names,
			filepath.Join(pkg.Root, "tools", "esptool.exe"),
			filepath.Join(pkg.Root, "esptool.exe"),
		)
	}
	for _, n := range names {
		if fileExists(n) {
			return n, nil
		}
	}
	return "", errors.New("USB install needs esptool.exe. The recommended OpenTurbine package should include tools\\esptool.exe, or esptool.exe can be placed next to this app.")
}

func findSerialPorts() []string {
	var ports []string
	cmd := exec.Command("reg", "query", `HKLM\HARDWARE\DEVICEMAP\SERIALCOMM`)
	prepareHiddenCommand(cmd)
	out, err := cmd.CombinedOutput()
	if err == nil {
		re := regexp.MustCompile(`COM\d+`)
		ports = append(ports, re.FindAllString(string(out), -1)...)
	}
	seen := map[string]bool{}
	var unique []string
	for _, p := range ports {
		if !seen[p] {
			seen[p] = true
			unique = append(unique, p)
		}
	}
	sort.Strings(unique)
	return unique
}

func usbDriverRecommendation() string {
	// PnPUtil's connected-device list avoids recommending a driver for an old,
	// disconnected adapter that merely remains in the registry.
	cmd := exec.Command("pnputil", "/enum-devices", "/connected")
	prepareHiddenCommand(cmd)
	out, err := cmd.CombinedOutput()
	if err == nil {
		s := strings.ToUpper(string(out))
		switch {
		case strings.Contains(s, "VID_10C4"):
			return "Windows sees a Silicon Labs CP210x USB bridge. Open the official CP210x driver page below, then unplug and reconnect the board."
		case strings.Contains(s, "VID_1A86") || strings.Contains(s, "VID_1A2C"):
			return "Windows sees a WCH USB bridge. Open the official CH340/CH341/CH343 driver page below, then unplug and reconnect the board."
		case strings.Contains(s, "VID_303A"):
			return "Windows sees Espressif native USB. It normally needs no separate driver; try BOOT, another data cable, and another USB port."
		}
	}
	return "Check the USB bridge chip printed near the USB socket: choose CP210x for Silicon Labs CP2102/CP2104, or CH340 for WCH CH340/CH341/CH343. ESP32-S3 native USB normally needs no driver."
}

func prepareEsptoolCommand(cmd *exec.Cmd) {
	cmd.Env = append(os.Environ(),
		"PYTHONIOENCODING=utf-8",
		"PYTHONUTF8=1",
		"NO_COLOR=1",
	)
	prepareHiddenCommand(cmd)
}

func prepareHiddenCommand(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow,
	}
}

// Keep long USB operations visibly active without restarting or duplicating them.
func commandWithActivity(cmd *exec.Cmd, report func(time.Duration)) ([]byte, error) {
	started := time.Now()
	if report != nil {
		report(0)
	}
	type result struct {
		output []byte
		err    error
	}
	done := make(chan result, 1)
	go func() { output, err := cmd.CombinedOutput(); done <- result{output, err} }()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case r := <-done:
			return r.output, r.err
		case <-ticker.C:
			if report != nil {
				report(time.Since(started))
			}
		}
	}
}

func esptoolCommandUnsupported(output string) bool {
	lower := strings.ToLower(output)
	return strings.Contains(lower, "invalid choice") || strings.Contains(lower, "no such command") || strings.Contains(lower, "unknown command")
}

func detectBoardWithEsptool(esptool, port string, report func(time.Duration)) (detectedBoard, error) {
	var outputs []string
	var lastErr error
	// esptool v5 documents hyphenated commands; older bundled versions used
	// underscores. Accept either package generation without misreporting a
	// valid ESP/COM port as "board not found".
	for _, command := range []string{"chip-id", "chip_id"} {
		ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
		cmd := exec.CommandContext(ctx, esptool, "--port", port, command)
		prepareEsptoolCommand(cmd)
		out, err := commandWithActivity(cmd, report)
		cancel()
		outputs = append(outputs, string(out))
		board, parseErr := parseDetectedBoard(port, string(out), err)
		if parseErr == nil || board.Chip != "" {
			return board, parseErr
		}
		lastErr = parseErr
		if !esptoolCommandUnsupported(string(out)) {
			break
		}
	}
	return parseDetectedBoard(port, strings.Join(outputs, "\n"), lastErr)
}

func parseDetectedBoard(port, output string, commandErr error) (detectedBoard, error) {
	s := strings.ToLower(output)
	board := detectedBoard{Port: port}
	// Check every unsupported family before the generic "esp32" match. The old
	// detector classified ESP32-C3 as classic ESP32 and could erase it.
	unsupported := []string{"esp32-c2", "esp32-c3", "esp32-c5", "esp32-c6", "esp32-h2", "esp32-p4", "esp32-s2"}
	for _, chip := range unsupported {
		if strings.Contains(s, chip) || strings.Contains(s, strings.ReplaceAll(chip, "-", "")) {
			board.Chip = strings.ToUpper(chip)
			return board, nil
		}
	}
	if strings.Contains(s, "esp32-s3") || strings.Contains(s, "esp32s3") {
		board.Target, board.Chip = "esp32s3dev", "ESP32-S3"
		return board, nil
	}
	if strings.Contains(s, "esp32") {
		board.Target, board.Chip = "esp32dev", "Classic ESP32"
		return board, nil
	}
	if commandErr == nil {
		commandErr = fmt.Errorf("esptool did not identify an ESP32 family")
	}
	return board, commandErr
}

type esptoolProgressWriter struct {
	mu           sync.Mutex
	output       bytes.Buffer
	last         int
	lastFilePct  float64
	fileIndex    int
	segmentSizes []int64
	progress     func(int)
}

func (w *esptoolProgressWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	_, _ = w.output.Write(p)
	// esptool v5 prints "[bar]  12.3% 123/456 bytes"; older versions used
	// "(12 %)". Accept both and combine per-file progress into one overall
	// percentage because write-flash resets its percentage for every image.
	matches := regexp.MustCompile(`([0-9]{1,3}(?:\.[0-9]+)?)\s*%`).FindAllStringSubmatch(w.output.String(), -1)
	if len(matches) > 0 {
		var filePct float64
		_, _ = fmt.Sscanf(matches[len(matches)-1][1], "%f", &filePct)
		if filePct+1.0 < w.lastFilePct && w.fileIndex+1 < len(w.segmentSizes) {
			w.fileIndex++
		}
		w.lastFilePct = filePct
		percent := int(filePct)
		if len(w.segmentSizes) > 0 {
			var done, total int64
			for i, size := range w.segmentSizes {
				total += size
				if i < w.fileIndex {
					done += size
				} else if i == w.fileIndex {
					done += int64(float64(size) * filePct / 100.0)
				}
			}
			if total > 0 {
				percent = int(done * 100 / total)
			}
		}
		if percent > w.last && percent <= 100 {
			w.last = percent
			if w.progress != nil {
				w.progress(percent)
			}
		}
	}
	return len(p), nil
}

func (w *esptoolProgressWriter) String() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.output.String()
}

func validStableID(value string, max int) bool {
	if len(value) < 1 || len(value) > max {
		return false
	}
	for i, r := range value {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') ||
			(i > 0 && (r == '_' || r == '-')) {
			continue
		}
		return false
	}
	return true
}

// PCB firmware stores these strings in fixed UTF-8 byte buffers.
func pcbTextFits(value string, limit int, required bool) bool {
	return (!required || value != "") && utf8.ValidString(value) &&
		!strings.ContainsRune(value, 0) && len(value) <= limit
}

func buildCustomPCBProfile(pkg *Package, target, sourcePath string) (string, []string, error) {
	targetInfo, ok := pkg.Manifest.Targets[target]
	if !ok {
		return "", nil, errors.New("setup package has no matching board target")
	}
	source, err := os.ReadFile(sourcePath)
	if err != nil {
		return "", nil, fmt.Errorf("cannot read custom PCB profile: %w", err)
	}
	if !utf8.Valid(source) {
		return "", nil, errors.New("custom PCB profile must be valid UTF-8")
	}
	var profile sourcePCBProfile
	if err := json.Unmarshal(source, &profile); err != nil {
		return "", nil, fmt.Errorf("custom PCB profile is not valid UTF-8 JSON: %w", err)
	}
	if profile.Format != "openturbine-pcb-profile" || (profile.FormatVersion.Major != 1 && profile.FormatVersion.Major != 2) ||
		(profile.FormatVersion.Major == 2 && profile.FormatVersion.Minor != 0) ||
		profile.FormatVersion.Minor < 0 || profile.FormatVersion.Minor > 255 {
		return "", nil, errors.New("custom PCB profile uses an unsupported format or major version")
	}
	needsExtendedProfile := profile.FixedFunctions.FaultLED != nil || profile.FixedFunctions.OutputEnable != nil ||
		(profile.FixedFunctions.StatusLED != nil && profile.FixedFunctions.StatusLED.Device != "")
	for _, port := range profile.Ports {
		for _, mode := range port.Modes {
			needsExtendedProfile = needsExtendedProfile || mode.PullControl != nil
		}
	}
	if needsExtendedProfile && profile.FormatVersion.Major == 1 && profile.FormatVersion.Minor < 1 {
		return "", nil, errors.New("this PCB profile uses extended capabilities and must declare format 1.1 or 2.0")
	}
	if profile.FormatVersion.Major == 2 || profile.FormatVersion.Minor >= 1 {
		// Local development packages carry the same explicit profile-capability
		// declaration, but use the firmware's -dev suffix until release.
		compatible, err := versionAtLeast(strings.TrimSuffix(pkg.Manifest.Version, "-dev"), "2.7.0")
		if err != nil || !compatible {
			return "", nil, errors.New("this PCB profile requires OpenTurbine 2.7.0 or newer; use the matching firmware setup package")
		}
	}
	expectedChip := "esp32"
	targetID := byte(1)
	if target == "esp32s3dev" || target == "esp32s3n8r2" {
		expectedChip, targetID = "esp32-s3", 2
	}
	if targetID == 1 && (profile.FormatVersion.Major != 1 || profile.FormatVersion.Minor > 0) {
		return "", nil, errors.New("Classic ESP32 supports format 1.0 PCB profiles; newer capabilities require S3")
	}
	if profile.Target.Chip != expectedChip {
		return "", nil, fmt.Errorf("custom PCB profile is for %s, but the detected board is %s",
			profile.Target.Chip, expectedChip)
	}
	if !validStableID(profile.Board.ID, 40) || !pcbTextFits(profile.Board.Name, 47, true) ||
		!pcbTextFits(profile.Board.Revision, 15, true) ||
		!pcbTextFits(profile.Board.Manufacturer, 31, false) || !pcbTextFits(profile.Board.Description, 95, false) {
		return "", nil, errors.New("custom PCB profile has invalid board identity fields")
	}
	if len(profile.Buses) > 8 || len(profile.Devices) > 24 ||
		len(profile.Ports) < 1 || len(profile.Ports) > 48 {
		return "", nil, errors.New("custom PCB profile exceeds firmware bus, device, or port limits")
	}
	catalogPath, err := packageFile(pkg, "", "pcb_profiles/targets/"+expectedChip+".json")
	if err != nil {
		return "", nil, fmt.Errorf("setup package lacks the %s pin catalog", expectedChip)
	}
	var catalog pcbTargetCatalog
	catalogBytes, readErr := os.ReadFile(catalogPath)
	if readErr != nil || json.Unmarshal(catalogBytes, &catalog) != nil || catalog.Chip != expectedChip {
		return "", nil, fmt.Errorf("setup package has an invalid %s pin catalog", expectedChip)
	}
	validPins, inputOnly, straps := map[int]bool{}, map[int]bool{}, map[int]bool{}
	for _, pin := range catalog.GPIO {
		validPins[pin] = true
	}
	for _, pin := range catalog.InputOnlyGPIO {
		inputOnly[pin] = true
	}
	for _, pin := range catalog.StrappingGPIO {
		straps[pin] = true
	}
	warnings := []string{}
	gpioOwners := map[int]string{}
	checkPin := func(pin int, output bool, owner string) error {
		if pin == -1 {
			return nil
		}
		if !validPins[pin] {
			return fmt.Errorf("%s uses GPIO %d, which does not exist on %s", owner, pin, expectedChip)
		}
		if output && inputOnly[pin] {
			return fmt.Errorf("%s uses input-only GPIO %d as an output", owner, pin)
		}
		if straps[pin] {
			warnings = append(warnings, fmt.Sprintf("%s uses boot-strapping GPIO %d", owner, pin))
		}
		return nil
	}
	claimPin := func(pin int, owner string, sameOwnerOK bool) error {
		if pin == -1 {
			return nil
		}
		if prior, exists := gpioOwners[pin]; exists && !(sameOwnerOK && prior == owner) {
			return fmt.Errorf("GPIO %d is claimed by both %s and %s", pin, prior, owner)
		}
		gpioOwners[pin] = owner
		return nil
	}
	allIDs, busIDs, deviceIDs := map[string]bool{}, map[string]bool{}, map[string]bool{}
	busKinds := map[string]string{}
	claimID := func(id, owner string) error {
		if !validStableID(id, 24) {
			return fmt.Errorf("%s has an invalid stable ID", owner)
		}
		if allIDs[id] {
			return fmt.Errorf("stable ID %q is used more than once", id)
		}
		allIDs[id] = true
		return nil
	}
	for _, bus := range profile.Buses {
		if err := claimID(bus.ID, "bus"); err != nil {
			return "", nil, err
		}
		if bus.Kind != "i2c" && bus.Kind != "spi" && bus.Kind != "uart" && bus.Kind != "onewire" {
			return "", nil, fmt.Errorf("bus %s has unsupported kind %q", bus.ID, bus.Kind)
		}
		if len(bus.Pins) == 0 {
			return "", nil, fmt.Errorf("bus %s has no pins", bus.ID)
		}
		requiredPins := map[string][]string{
			"i2c": {"sda", "scl"}, "spi": {"sck", "miso"},
			"uart": {"tx"}, "onewire": {"data"},
		}[bus.Kind]
		requiredValues := map[int]bool{}
		for _, name := range requiredPins {
			pin, exists := bus.Pins[name]
			if !exists || pin < 0 || requiredValues[pin] {
				return "", nil, fmt.Errorf("bus %s has missing or duplicated required %s pins", bus.ID, bus.Kind)
			}
			requiredValues[pin] = true
		}
		for name, pin := range bus.Pins {
			output := name == "sck" || name == "mosi" || name == "sda" || name == "scl" || name == "tx"
			if err := checkPin(pin, output, "bus "+bus.ID+"."+name); err != nil {
				return "", nil, err
			}
			if err := claimPin(pin, "bus "+bus.ID+"."+name, false); err != nil {
				return "", nil, err
			}
		}
		busIDs[bus.ID] = true
		busKinds[bus.ID] = bus.Kind
	}
	for _, device := range profile.Devices {
		if err := claimID(device.ID, "device"); err != nil {
			return "", nil, err
		}
		if !validStableID(device.Driver, 24) {
			return "", nil, fmt.Errorf("device %s has invalid driver", device.ID)
		}
		if device.Bus != "" && !busIDs[device.Bus] {
			return "", nil, fmt.Errorf("device %s refers to missing bus", device.ID)
		}
		if device.Address != nil && (*device.Address < 0 || *device.Address > 127) {
			return "", nil, fmt.Errorf("device %s has invalid I2C address", device.ID)
		}
		if device.Select.GPIO != nil {
			if err := checkPin(*device.Select.GPIO, true, "device "+device.ID+" select"); err != nil {
				return "", nil, err
			}
			if err := claimPin(*device.Select.GPIO, "device "+device.ID+" select", false); err != nil {
				return "", nil, err
			}
		}
		deviceIDs[device.ID] = true
	}
	checkFixedOutput := func(name string, gpio int, safeDemand *float64, kind string) error {
		if safeDemand == nil || *safeDemand != 0 {
			return fmt.Errorf("fixed function %s requires safe_demand 0", name)
		}
		if name == "status_led" && kind != "" && kind != "gpio" && kind != "neopixel" {
			return errors.New("fixed status LED type must be gpio or neopixel")
		}
		if err := checkPin(gpio, true, "fixed function "+name); err != nil {
			return err
		}
		if err := claimPin(gpio, "fixed function "+name, false); err != nil {
			return err
		}
		return nil
	}
	deviceChannelOwners := map[string]string{}
	for key, fixed := range map[string]*pcbFixedOutput{"status_led": profile.FixedFunctions.StatusLED, "fault_led": profile.FixedFunctions.FaultLED, "output_enable": profile.FixedFunctions.OutputEnable} {
		if fixed == nil {
			continue
		}
		if key != "status_led" && profile.Target.Chip != "esp32-s3" {
			return "", nil, errors.New("these fixed PCB functions require ESP32-S3")
		}
		if key == "output_enable" && fixed.ActiveHigh == nil {
			return "", nil, errors.New("output_enable requires active_high")
		}
		if fixed.Device != "" {
			if fixed.Type != "" && fixed.Type != "gpio" {
				return "", nil, errors.New("expander-backed indicators must use plain GPIO type")
			}
			if profile.Target.Chip != "esp32-s3" {
				return "", nil, errors.New("expander-backed fixed indicators require ESP32-S3")
			}
			valid := false
			for _, device := range profile.Devices {
				if device.ID == fixed.Device && (device.Driver == "tca9534" || device.Driver == "tca9554") && device.Address != nil && *device.Address >= 0x20 && *device.Address <= 0x27 {
					valid = true
				}
			}
			if !valid || key == "output_enable" || fixed.Channel < 0 || fixed.Channel > 7 || fixed.SafeDemand == nil || *fixed.SafeDemand != 0 {
				return "", nil, fmt.Errorf("invalid fixed I2C endpoint %s", key)
			}
			resource := fmt.Sprintf("%s:%d", fixed.Device, fixed.Channel)
			if deviceChannelOwners[resource] != "" {
				return "", nil, errors.New("fixed outputs share an I2C channel")
			}
			deviceChannelOwners[resource] = "fixed " + key
			continue
		}
		if fixed.GPIO == nil || *fixed.GPIO < 0 {
			return "", nil, fmt.Errorf("fixed function %s needs an assigned GPIO", key)
		}
		if err := checkFixedOutput(key, *fixed.GPIO, fixed.SafeDemand, fixed.Type); err != nil {
			return "", nil, err
		}
	}
	if fixed := profile.FixedFunctions.Buzzer; fixed != nil {
		if err := checkFixedOutput("buzzer", fixed.GPIO, fixed.SafeDemand, ""); err != nil {
			return "", nil, err
		}
	}
	if fixed := profile.FixedFunctions.ServoOutputEnable; fixed != nil {
		if fixed.ActiveHigh == nil {
			return "", nil, errors.New("fixed function servo_output_enable requires active_high")
		}
		if err := checkFixedOutput("servo_output_enable", fixed.GPIO, fixed.SafeDemand, ""); err != nil {
			return "", nil, err
		}
	}
	if fixed := profile.FixedFunctions.SupplyVoltage; fixed != nil {
		if !pcbTextFits(fixed.Label, 31, false) {
			return "", nil, errors.New("fixed function supply_voltage label exceeds its UTF-8 storage limit")
		}
		if fixed.Divider < 1 || fixed.Divider > 100 {
			return "", nil, errors.New("fixed function supply_voltage divider must be 1..100")
		}
		if fixed.ReferenceMV != 0 && (fixed.ReferenceMV < 1000 || fixed.ReferenceMV > 5500) {
			return "", nil, errors.New("fixed function supply_voltage reference_mv must be 1000..5500")
		}
		if err := checkPin(fixed.GPIO, false, "fixed function supply_voltage"); err != nil {
			return "", nil, err
		}
		if err := claimPin(fixed.GPIO, "fixed function supply_voltage", false); err != nil {
			return "", nil, err
		}
	}
	for name, serial := range map[string]*struct {
		Bus string `json:"bus"`
	}{
		"cluster_serial": profile.FixedFunctions.ClusterSerial,
		"mavlink":        profile.FixedFunctions.MAVLink,
	} {
		if serial != nil && busKinds[serial.Bus] != "uart" {
			return "", nil, fmt.Errorf("fixed function %s must refer to a UART bus", name)
		}
	}
	knownAdapters := map[string]bool{
		"digital_input": true, "analog_input": true, "pcnt_input": true, "rc_pwm_input": true,
		"pwm_duty_input": true, "spi_thermocouple": true, "onewire_temperature": true,
		"i2c_digital_input": true, "i2c_adc_input": true, "i2c_adc_digital_input": true,
		"i2c_load_cell":  true,
		"digital_output": true, "relay_output": true, "pwm_output": true, "servo_output": true,
		"i2c_digital_output": true,
	}
	for _, port := range profile.Ports {
		if err := claimID(port.ID, "port"); err != nil {
			return "", nil, err
		}
		if !pcbTextFits(port.Label, 31, true) || !pcbTextFits(port.Connector, 23, false) || !pcbTextFits(port.Description, 79, false) || len(port.Modes) < 1 || len(port.Modes) > 4 {
			return "", nil, fmt.Errorf("port %s has invalid label or mode count", port.ID)
		}
		modeIDs := map[string]bool{}
		nativeOutputLevels := map[int]bool{}
		for _, mode := range port.Modes {
			if !validStableID(mode.ID, 24) || modeIDs[mode.ID] {
				return "", nil, fmt.Errorf("port %s has invalid or duplicate mode ID", port.ID)
			}
			modeIDs[mode.ID] = true
			if !knownAdapters[mode.Adapter] {
				warnings = append(warnings, fmt.Sprintf("port %s mode %s requires a newer firmware adapter %q", port.ID, mode.ID, mode.Adapter))
			}
			if strings.HasPrefix(mode.Adapter, "i2c_") && (mode.Device == "" || mode.Endpoint.GPIO != nil) {
				return "", nil, fmt.Errorf("port %s requires one fitted I2C device endpoint", port.ID)
			}
			if mode.Device != "" && !deviceIDs[mode.Device] {
				return "", nil, fmt.Errorf("port %s refers to missing device", port.ID)
			}
			if mode.Pull != "" && mode.Pull != "none" && mode.Pull != "up" && mode.Pull != "down" {
				return "", nil, fmt.Errorf("port %s mode %s has invalid pull setting", port.ID, mode.ID)
			}
			if mode.ReferenceMV != 0 && (mode.ReferenceMV < 1000 || mode.ReferenceMV > 5500) {
				return "", nil, fmt.Errorf("port %s mode %s reference_mv must be 1000..5500", port.ID, mode.ID)
			}
			isOutput := strings.HasSuffix(mode.Adapter, "_output") || mode.Adapter == "relay_output" ||
				mode.Adapter == "pwm_output" || mode.Adapter == "servo_output"
			hasDefault := mode.Default.ID != "" || mode.Default.Name != "" ||
				mode.Default.Role != "" || mode.Default.Purpose != ""
			if hasDefault && (!validStableID(mode.Default.ID, 19) ||
				!pcbTextFits(mode.Default.Name, 23, true) ||
				!pcbTextFits(mode.Default.Role, 17, true) ||
				!pcbTextFits(mode.Default.Purpose, 19, true)) {
				return "", nil, fmt.Errorf("port %s mode %s has an incomplete or invalid default assignment",
					port.ID, mode.ID)
			}
			if mode.Endpoint.GPIO != nil {
				if control := mode.PullControl; control != nil {
					if profile.Target.Chip != "esp32-s3" {
						return "", nil, errors.New("external PCB pull control requires ESP32-S3")
					}
					valid := false
					for _, device := range profile.Devices {
						if device.ID == control.Device && (device.Driver == "tca9534" || device.Driver == "tca9554") && device.Address != nil && *device.Address >= 0x20 && *device.Address <= 0x27 {
							valid = true
						}
					}
					if !valid || control.Channel < 0 || control.Channel > 7 || control.ActiveHigh == nil || isOutput {
						return "", nil, fmt.Errorf("invalid pull control on %s", port.ID)
					}
					resource := fmt.Sprintf("%s:%d", control.Device, control.Channel)
					owner := "pull " + port.ID
					if prior := deviceChannelOwners[resource]; prior != "" && prior != owner {
						return "", nil, fmt.Errorf("pull control conflicts with %s", prior)
					}
					deviceChannelOwners[resource] = owner
				}
				if err := checkPin(*mode.Endpoint.GPIO, isOutput, "port "+port.ID+"/"+mode.ID); err != nil {
					return "", nil, err
				}
				if err := claimPin(*mode.Endpoint.GPIO, "port "+port.ID, true); err != nil {
					return "", nil, err
				}
			}
			if mode.Device != "" {
				resource := fmt.Sprintf("%s:%d", mode.Device, mode.Channel)
				if prior, exists := deviceChannelOwners[resource]; exists && prior != port.ID {
					return "", nil, fmt.Errorf("device channel %s is claimed by ports %s and %s", resource, prior, port.ID)
				}
				deviceChannelOwners[resource] = port.ID
			}
			if isOutput && (mode.SafeDemand == nil || *mode.SafeDemand < 0 || *mode.SafeDemand > 1) {
				return "", nil, fmt.Errorf("output port %s/%s has no valid power-on safe demand", port.ID, mode.ID)
			}
			if isOutput && mode.Endpoint.GPIO != nil && !strings.HasPrefix(mode.Adapter, "i2c_") {
				activeHigh := true
				if mode.ActiveHigh != nil {
					activeHigh = *mode.ActiveHigh
				}
				proportional := mode.Adapter == "pwm_output" || mode.Adapter == "servo_output"
				physicalLevel := !activeHigh
				if !proportional {
					physicalLevel = (*mode.SafeDemand >= 0.5) == activeHigh
				}
				pin := *mode.Endpoint.GPIO
				if prior, exists := nativeOutputLevels[pin]; exists && prior != physicalLevel {
					return "", nil, fmt.Errorf("multipurpose port %s output modes disagree on GPIO %d boot-safe level", port.ID, pin)
				}
				nativeOutputLevels[pin] = physicalLevel
			}
		}
	}
	if power := profile.FixedFunctions.PowerStage; power != nil {
		if profile.FormatVersion.Major != 2 || pkg.Manifest.PCBProfileMaxFormatMajor < 2 || expectedChip != "esp32-s3" {
			return "", nil, errors.New("protected power stage requires format 2.0 and a matching new firmware package")
		}
		if power.Driver == "drv8353s" && !pkg.Manifest.PCBProfileDRV8353S {
			return "", nil, errors.New("DRV8353S requires a firmware package with DRV8353S support")
		}
		enable := profile.FixedFunctions.OutputEnable
		if enable == nil || enable.Mode != "health_heartbeat" || enable.FrequencyHz != 100 || enable.ActiveHigh == nil || !*enable.ActiveHigh ||
			(power.Driver != "drv8350s" && power.Driver != "drv8353s") || power.SPIHz != 100000 || power.MaximumPWMHz != 20000 || len(power.INH) != 6 {
			return "", nil, errors.New("invalid protected power-stage settings or heartbeat")
		}
		controlOK, spiOK := false, false
		for _, device := range profile.Devices {
			if device.ID == power.ControlDevice && device.Driver == "tca9534" && device.Address != nil && *device.Address == 0x21 {
				for _, bus := range profile.Buses {
					if bus.ID == device.Bus && bus.Kind == "i2c" && bus.FrequencyHz == 100000 {
						controlOK = true
					}
				}
			}
		}
		for _, bus := range profile.Buses {
			if bus.ID == power.SPIBus && bus.Kind == "spi" {
				_, hasMOSI := bus.Pins["mosi"]
				_, hasMISO := bus.Pins["miso"]
				spiOK = hasMOSI && hasMISO
			}
		}
		if !controlOK || !spiOK {
			return "", nil, errors.New("power-stage control expander or SPI bus is missing")
		}
		seen := map[int]bool{}
		for _, pin := range power.INH {
			if seen[pin] || !validPins[pin] || inputOnly[pin] {
				return "", nil, errors.New("power stage needs six unique output GPIOs")
			}
			seen[pin] = true
			found := false
			for _, port := range profile.Ports {
				for _, mode := range port.Modes {
					if mode.Endpoint.GPIO != nil && *mode.Endpoint.GPIO == pin {
						found = true
						if (mode.Adapter != "pwm_output" && mode.Adapter != "relay_output") || mode.SafeDemand == nil || *mode.SafeDemand != 0 || (mode.ActiveHigh != nil && !*mode.ActiveHigh) {
							return "", nil, errors.New("power-stage endpoints need safe active-high PWM/on-off connectors")
						}
					}
					if mode.Device == power.ControlDevice || (mode.PullControl != nil && mode.PullControl.Device == power.ControlDevice) {
						return "", nil, errors.New("power-stage expander is reserved for chip selects and phase enables")
					}
				}
			}
			if !found {
				return "", nil, errors.New("power INH has no named connector")
			}
		}
	} else if profile.FormatVersion.Major == 2 || (profile.FixedFunctions.OutputEnable != nil && profile.FixedFunctions.OutputEnable.Mode == "health_heartbeat") {
		return "", nil, errors.New("format 2.0/health heartbeat requires a protected power stage")
	}
	// Re-marshal to a bounded canonical payload; encoding/json sorts map keys in
	// the source object, matching the source-tool container semantics.
	var canonical any
	if err := json.Unmarshal(source, &canonical); err != nil {
		return "", nil, err
	}
	payload, err := json.Marshal(canonical)
	if err != nil {
		return "", nil, err
	}
	payload = append(payload, '\n')
	if len(payload) > 24*1024 || len(payload)+32 > targetInfo.PCBProfile.Size {
		return "", nil, errors.New("custom PCB profile is larger than the firmware or partition limit")
	}
	header := make([]byte, 32)
	copy(header[0:4], []byte("OTPB"))
	header[4] = 1
	header[5] = 1
	header[6] = byte(profile.FormatVersion.Major)
	header[7] = byte(profile.FormatVersion.Minor)
	header[8] = targetID
	header[9] = 1
	binary.LittleEndian.PutUint16(header[10:12], 32)
	binary.LittleEndian.PutUint32(header[12:16], uint32(len(payload)))
	binary.LittleEndian.PutUint32(header[16:20], crc32.ChecksumIEEE(payload))
	out, err := os.CreateTemp(pkg.Root, "custom-pcb-profile-*.bin")
	if err != nil {
		return "", nil, err
	}
	outPath := out.Name()
	if _, err = out.Write(append(header, payload...)); err != nil {
		out.Close()
		os.Remove(outPath)
		return "", nil, err
	}
	if err = out.Close(); err != nil {
		os.Remove(outPath)
		return "", nil, err
	}
	return outPath, warnings, nil
}

func flashUSB(esptool, port, target string, pkg *Package, pcbProfilePath string, logf func(string), activity func(string, string), progress func(int)) error {
	t, ok := pkg.Manifest.Targets[target]
	if !ok {
		return fmt.Errorf("setup package does not contain files for this board")
	}
	if len(t.USBFlash) == 0 {
		return fmt.Errorf("setup package does not contain USB install instructions")
	}

	chip := map[string]string{"esp32dev": "esp32", "esp32s3dev": "esp32s3", "esp32s3n8r2": "esp32s3"}[target]
	if chip == "" {
		return fmt.Errorf("unsupported USB target %s; board was not erased", target)
	}
	args := []string{"--chip", chip, "--port", port, "--baud", "921600", "write-flash", "-z"}
	entries := append([]FlashEntry(nil), t.USBFlash...)
	if pcbProfilePath != "" {
		entries = append(entries, FlashEntry{Address: t.PCBProfile.Address, File: pcbProfilePath})
	}
	segmentSizes := make([]int64, 0, len(entries))
	seenAddresses := map[string]bool{}
	type flashRange struct {
		start, end uint64
		file       string
	}
	ranges := make([]flashRange, 0, len(entries)+1)
	if activity != nil {
		activity("Checking install files and board", "Checking image checksums, flash capacity and PCB profile placement before erasing.\n\nNothing has been erased yet.")
	}
	flashBytes, flashErr := detectedFlashBytes(esptool, port, target)
	if flashErr != nil {
		return fmt.Errorf("could not verify board flash size: %w; board was not erased", flashErr)
	}
	profileStart, _ := strconv.ParseUint(strings.TrimPrefix(strings.ToLower(t.PCBProfile.Address), "0x"), 16, 64)
	profileEnd := profileStart + uint64(t.PCBProfile.Size)
	for index, e := range entries {
		address := strings.ToLower(strings.TrimSpace(e.Address))
		if !regexp.MustCompile(`^0x[0-9a-f]+$`).MatchString(address) {
			return fmt.Errorf("setup package contains invalid flash address %q; board was not erased", e.Address)
		}
		if seenAddresses[address] {
			return fmt.Errorf("setup package contains duplicate flash address %s; board was not erased", address)
		}
		seenAddresses[address] = true
		start, parseErr := strconv.ParseUint(strings.TrimPrefix(address, "0x"), 16, 64)
		if parseErr != nil {
			return fmt.Errorf("invalid flash address %s; board was not erased", address)
		}
		p := e.File
		if index < len(t.USBFlash) && filepath.IsAbs(p) {
			return fmt.Errorf("manifest image path must be package-relative: %s; board was not erased", p)
		}
		if !filepath.IsAbs(p) {
			var err error
			p, err = packageFile(pkg, target, e.File)
			if err != nil {
				return fmt.Errorf("%w; board was not erased", err)
			}
		}
		if index < len(t.USBFlash) {
			if e.SHA256 == "" {
				return fmt.Errorf("manifest image %s has no SHA-256; board was not erased", e.File)
			}
			if err := verifySHA256(p, e.SHA256); err != nil {
				return fmt.Errorf("%w; board was not erased", err)
			}
		}
		if info, statErr := os.Stat(p); statErr == nil {
			if index < len(t.USBFlash) && info.Size() != e.Bytes {
				return fmt.Errorf("image %s is %d bytes, manifest says %d; board was not erased", e.File, info.Size(), e.Bytes)
			}
			end := start + uint64(info.Size())
			if end < start || end > flashBytes {
				return fmt.Errorf("image %s range 0x%x-0x%x exceeds detected target flash plan; board was not erased", e.File, start, end)
			}
			if index < len(t.USBFlash) && start < profileEnd && end > profileStart {
				return fmt.Errorf("image %s overlaps the PCB-profile partition; board was not erased", e.File)
			}
			for _, prior := range ranges {
				if start < prior.end && end > prior.start {
					return fmt.Errorf("flash ranges overlap: %s and %s; board was not erased", prior.file, e.File)
				}
			}
			ranges = append(ranges, flashRange{start, end, e.File})
			segmentSizes = append(segmentSizes, info.Size())
		} else {
			return fmt.Errorf("image %s cannot be read; board was not erased", e.File)
		}
		args = append(args, address, p)
	}
	logf("Package validation passed; all flash files are present")

	logf("Erasing board for clean USB install / reinstall")
	eraseCtx, eraseCancel := context.WithTimeout(context.Background(), 4*time.Minute)
	eraseCmd := exec.CommandContext(eraseCtx, esptool, "--chip", chip, "--port", port, "erase_flash")
	prepareEsptoolCommand(eraseCmd)
	eraseOut, eraseErr := commandWithActivity(eraseCmd, func(elapsed time.Duration) {
		if activity != nil {
			activity("Erasing selected board", fmt.Sprintf("Erasing %s on %s for a fresh installation.\n\nElapsed: %ds. Erasing can take a minute or more; keep USB and power connected.", friendlyTarget(target), port, int(elapsed.Seconds())))
		}
	})
	eraseCancel()
	if eraseErr != nil {
		return fmt.Errorf("USB erase failed: %v. Details: %s", eraseErr, strings.TrimSpace(string(eraseOut)))
	}
	logf("Writing board software over USB")
	if activity != nil {
		activity("Connecting to write software", "The erase finished. Connecting to the bootloader to write and verify OpenTurbine.\n\nKeep USB and power connected.")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, esptool, args...)
	prepareEsptoolCommand(cmd)
	w := &esptoolProgressWriter{progress: progress, segmentSizes: segmentSizes}
	cmd.Stdout = w
	cmd.Stderr = w
	err := cmd.Run()
	if err != nil {
		return fmt.Errorf("USB install failed: %v. Details: %s", err, strings.TrimSpace(w.String()))
	}
	if progress != nil {
		progress(100)
	}
	return nil
}

// This check runs on the flash-capacity response immediately before erase.
// A prior selection is not evidence that the same chip is still on that port.
func validateUSBTarget(port, expected, output string) error {
	board, err := parseDetectedBoard(port, output, nil)
	if err != nil || board.Target == "" {
		return fmt.Errorf("could not confirm the selected chip on %s; reconnect the intended board and select it again", port)
	}
	if board.Target != expected {
		return fmt.Errorf("board on %s changed: selected %s, connected %s; select the intended board again", port, friendlyTarget(expected), board.Chip)
	}
	return nil
}

func detectedFlashBytes(esptool, port, target string) (uint64, error) {
	var combined strings.Builder
	for _, command := range []string{"flash-id", "flash_id"} {
		ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
		cmd := exec.CommandContext(ctx, esptool, "--port", port, command)
		prepareEsptoolCommand(cmd)
		out, err := cmd.CombinedOutput()
		cancel()
		combined.Write(out)
		if err != nil {
			if esptoolCommandUnsupported(string(out)) {
				continue
			}
			break
		}
		if err := validateUSBTarget(port, target, string(out)); err != nil {
			return 0, err
		}
		match := regexp.MustCompile(`(?i)(?:detected\s+)?flash\s+size\s*:\s*([0-9]+)\s*(MB|KB)`).FindStringSubmatch(string(out))
		if len(match) == 3 {
			value, _ := strconv.ParseUint(match[1], 10, 64)
			if strings.EqualFold(match[2], "MB") {
				value <<= 20
			} else {
				value <<= 10
			}
			if value > 0 {
				return value, nil
			}
		}
	}
	return 0, fmt.Errorf("esptool did not report flash capacity: %s", oneLine(combined.String()))
}

func packageFile(pkg *Package, target, name string) (string, error) {
	if strings.TrimSpace(name) == "" {
		return "", fmt.Errorf("setup package has a missing file name")
	}
	tries := []string{}
	if target != "" {
		tries = append(tries, filepath.Join(pkg.Root, target, filepath.FromSlash(name)))
	}
	tries = append(tries, filepath.Join(pkg.Root, filepath.FromSlash(name)))
	for _, p := range tries {
		root, rootErr := filepath.Abs(pkg.Root)
		candidate, candidateErr := filepath.Abs(p)
		if rootErr != nil || candidateErr != nil {
			continue
		}
		rel, relErr := filepath.Rel(root, candidate)
		if relErr != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
			return "", fmt.Errorf("setup package file escapes package root: %s", name)
		}
		if fileExists(p) {
			return p, nil
		}
	}
	return "", fmt.Errorf("setup package is missing %s", name)
}

func verifySHA256(path, expected string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return err
	}
	got := hex.EncodeToString(h.Sum(nil))
	expected = strings.ToLower(strings.TrimSpace(expected))
	if got != expected {
		return fmt.Errorf("setup package checksum failed for %s", filepath.Base(path))
	}
	return nil
}

func chooseTargetForOTA(pkg *Package, expectedECU string) (string, error) {
	target, err := detectTargetFromDeviceInfo(expectedECU)
	if errors.Is(err, errUpdateECU) {
		return "", err
	}
	if err == nil && target != "" {
		if _, ok := pkg.Manifest.Targets[target]; ok {
			return target, nil
		}
		return "", fmt.Errorf("setup package does not contain the detected firmware target %s", target)
	}
	// Older OpenTurbine builds predate /api/device_info but expose the build
	// platform in /api/hardware. Use that read-only identity before suggesting
	// an erasing USB reinstall.
	target, err = detectTargetFromHardware(expectedECU)
	if errors.Is(err, errUpdateECU) {
		return "", err
	}
	if err == nil && target != "" {
		if _, ok := pkg.Manifest.Targets[target]; ok {
			return target, nil
		}
	}
	if strings.TrimSpace(pkg.Manifest.FirmwareOTA) != "" {
		return "", nil
	}
	if len(pkg.Manifest.Targets) == 1 {
		for k := range pkg.Manifest.Targets {
			return k, nil
		}
	}
	return "", errors.New("target not known")
}

func targetFromIdentity(target, chip string) (string, error) {
	t := strings.ToLower(strings.TrimSpace(target))
	if t == "esp32dev" || t == "esp32s3dev" || t == "esp32s3n8r2" {
		return t, nil
	}
	chip = strings.ToLower(strings.TrimSpace(chip))
	if strings.Contains(chip, "s3") {
		return "esp32s3dev", nil
	}
	if strings.Contains(chip, "esp32-c3") || strings.Contains(chip, "esp32-c6") ||
		strings.Contains(chip, "esp32-s2") || strings.Contains(chip, "esp32-h2") {
		return "", fmt.Errorf("unsupported ESP chip")
	}
	if strings.Contains(chip, "esp32") {
		return "esp32dev", nil
	}
	return "", fmt.Errorf("unknown target")
}

func detectTargetFromDeviceInfo(expectedECU string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", ecuBaseURL+"/api/device_info", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("device_info returned %s", resp.Status)
	}
	if err := checkUpdateECU(resp, expectedECU, true); err != nil {
		return "", err
	}
	var v struct {
		Target string `json:"target"`
		Chip   string `json:"chip"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&v); err != nil {
		return "", err
	}
	return targetFromIdentity(v.Target, v.Chip)
}

func detectTargetFromHardware(expectedECU string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", ecuBaseURL+"/api/hardware", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("hardware identity returned %s", resp.Status)
	}
	if err := checkUpdateECU(resp, expectedECU, true); err != nil {
		return "", err
	}
	var v struct {
		Platform       string `json:"platform"`
		FirmwareTarget string `json:"firmware_target"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&v); err != nil {
		return "", err
	}
	if v.FirmwareTarget != "" {
		return targetFromIdentity(v.FirmwareTarget, "")
	}
	switch strings.ToLower(strings.TrimSpace(v.Platform)) {
	case "esp32s3", "esp32-s3", "esp32s3dev":
		return "esp32s3dev", nil
	case "esp32", "esp32dev":
		return "esp32dev", nil
	default:
		return "", fmt.Errorf("unknown hardware platform")
	}
}

func firmwarePath(pkg *Package, target string) (string, error) {
	if target != "" {
		if t, ok := pkg.Manifest.Targets[target]; ok && t.FirmwareOTA != "" {
			path, err := packageFile(pkg, target, t.FirmwareOTA)
			if err != nil {
				return "", err
			}
			if t.FirmwareSHA256 == "" {
				return "", fmt.Errorf("setup package firmware has no SHA-256")
			}
			if err := verifySHA256(path, t.FirmwareSHA256); err != nil {
				return "", err
			}
			return path, nil
		}
	}
	if pkg.Manifest.FirmwareOTA != "" {
		return packageFile(pkg, "", pkg.Manifest.FirmwareOTA)
	}
	if target != "" {
		if p, err := packageFile(pkg, target, "firmware.bin"); err == nil {
			return p, nil
		}
	}
	if p, err := packageFile(pkg, "", "firmware.bin"); err == nil {
		return p, nil
	}
	return "", fmt.Errorf("setup package is missing the board software file")
}

func webAssetPaths(pkg *Package, target string) ([]string, error) {
	var root string
	if target != "" {
		if t, ok := pkg.Manifest.Targets[target]; ok && t.WebAssets != "" {
			p := filepath.Join(pkg.Root, target, filepath.FromSlash(t.WebAssets))
			if fileExists(p) {
				return extractAssetsZipIfNeeded(p)
			}
			if dirExists(p) {
				root = p
			}
			if root == "" {
				p = filepath.Join(pkg.Root, filepath.FromSlash(t.WebAssets))
				if fileExists(p) {
					return extractAssetsZipIfNeeded(p)
				}
				if dirExists(p) {
					root = p
				}
			}
		}
	}
	if root == "" && pkg.Manifest.WebAssets != "" {
		p := filepath.Join(pkg.Root, filepath.FromSlash(pkg.Manifest.WebAssets))
		if fileExists(p) {
			return extractAssetsZipIfNeeded(p)
		}
		if dirExists(p) {
			root = p
		}
	}
	if root == "" && target != "" {
		root = filepath.Join(pkg.Root, target)
	}
	if root == "" || !dirExists(root) {
		root = pkg.Root
	}
	var paths []string
	for _, name := range webAssets {
		p := filepath.Join(root, name)
		if !fileExists(p) {
			return nil, fmt.Errorf("setup package is missing dashboard file %s", name)
		}
		paths = append(paths, p)
	}
	return paths, nil
}

func extractAssetsZipIfNeeded(zipPath string) ([]string, error) {
	if !strings.HasSuffix(strings.ToLower(zipPath), ".zip") {
		return nil, fmt.Errorf("dashboard files entry is not a folder or .zip")
	}
	root := filepath.Join(os.TempDir(), "openturbine_assets_"+fmt.Sprintf("%d", time.Now().UnixNano()))
	if err := unzip(zipPath, root); err != nil {
		return nil, err
	}
	var paths []string
	for _, name := range webAssets {
		p := filepath.Join(root, name)
		if !fileExists(p) {
			return nil, fmt.Errorf("dashboard package is missing %s", name)
		}
		paths = append(paths, p)
	}
	return paths, nil
}

func waitForECU(timeout time.Duration) error {
	return waitForECUWithProgress(timeout, nil)
}

func waitForECUWithProgress(timeout time.Duration, report func(string)) error {
	return waitForECUIdentityWithProgress(timeout, "", report, nil)
}

func waitForUpdatedECUWithProgress(timeout time.Duration, version, target, buildID, expectedECU string, report func(string)) error {
	// A same-image update already has the expected version/build before reboot.
	// Maintenance readiness stays false until the completed upload restarts.
	expected := firmwareIdentity{Project: "OpenTurbine", Version: version, Target: target, BuildID: buildID, OTAAllowed: true}
	return waitForECUIdentityWithProgress(timeout, expectedECU, report, &expected)
}

func waitForECUIdentityWithProgress(timeout time.Duration, expectedECU string, report func(string), expected *firmwareIdentity) error {
	deadline := time.Now().Add(timeout)
	parent, stop := context.WithDeadline(context.Background(), deadline)
	defer stop()
	var last error
	for time.Now().Before(deadline) {
		if report != nil {
			report(fmt.Sprintf("Waiting for OpenTurbine identity — %s remaining…", time.Until(deadline).Round(time.Second)))
		}
		ctx, cancel := context.WithTimeout(parent, 3*time.Second)
		req, _ := http.NewRequestWithContext(ctx, "GET", ecuBaseURL+"/api/device_info", nil)
		resp, err := http.DefaultClient.Do(req)
		if err == nil {
			var identity firmwareIdentity
			err = json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&identity)
			resp.Body.Close()
			cancel()
			if resp.StatusCode >= 200 && resp.StatusCode < 300 && err == nil && identity.Project == "OpenTurbine" {
				if err := checkUpdateECU(resp, expectedECU, true); err != nil {
					return err
				}
				if expected == nil || identity == *expected {
					return nil
				}
				if !identity.OTAAllowed {
					last = errors.New("board is still completing the update or is not ready for maintenance")
				} else {
					last = fmt.Errorf("waiting for version %s, target %s, build %s; board currently reports %s, %s, %s", expected.Version, expected.Target, expected.BuildID, identity.Version, identity.Target, identity.BuildID)
				}
			} else {
				last = fmt.Errorf("not a ready OpenTurbine identity (HTTP %d)", resp.StatusCode)
			}
		} else {
			cancel()
			last = err
		}
		select {
		case <-parent.Done():
			return last
		case <-time.After(2 * time.Second):
		}
	}
	if last != nil {
		return last
	}
	return fmt.Errorf("board did not respond")
}

func checkSafeStatus(expectedECU string) error {
	mode, statusErr := fetchECUMode("/api/status", expectedECU)
	if errors.Is(statusErr, errUpdateECU) {
		return statusErr
	}
	if statusErr != nil || mode == "" {
		// Compatibility path for releases older than /api/status.
		mode, statusErr = fetchECUMode("/api/data", expectedECU)
	}
	if errors.Is(statusErr, errUpdateECU) {
		return statusErr
	}
	if statusErr != nil || mode == "" {
		return fmt.Errorf("The tool could not verify that the engine is stopped, so the update was not started. Open the Dashboard, confirm the ECU is in STANDBY or FAULT, then try again. Details: %v", statusErr)
	}
	if mode != "STANDBY" && mode != "FAULT" {
		return fmt.Errorf("The board reports %s. Stop the engine and wait for STANDBY (or FAULT) before updating.", mode)
	}
	return nil
}

func fetchECUMode(path, expectedECU string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", ecuBaseURL+path, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("%s returned %s", path, resp.Status)
	}
	if err := checkUpdateECU(resp, expectedECU, true); err != nil {
		return "", err
	}
	var payload struct {
		Mode string `json:"mode"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return "", fmt.Errorf("%s returned invalid status data: %w", path, err)
	}
	mode := strings.ToUpper(strings.TrimSpace(payload.Mode))
	if mode == "" {
		return "", fmt.Errorf("%s did not report engine mode", path)
	}
	return mode, nil
}

func backupConfig() (string, string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", ecuBaseURL+"/api/ecu_config", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", "", fmt.Errorf("backup returned %s", resp.Status)
	}

	ecu := resp.Header.Get(updateECUHeader)
	if !validUpdateECU(ecu) {
		return "", "", errors.New("The board did not identify itself. Open the board dashboard before trying again.")
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024+1))
	if err != nil {
		return "", "", fmt.Errorf("could not read engine file backup: %w", err)
	}
	if len(data) > 2*1024*1024 {
		return "", "", fmt.Errorf("engine file backup is unexpectedly large")
	}
	var engineFile struct {
		Hardware json.RawMessage `json:"hardware"`
		Settings json.RawMessage `json:"settings"`
	}
	if err := json.Unmarshal(data, &engineFile); err != nil {
		return "", "", fmt.Errorf("board returned an invalid engine file: %w", err)
	}
	validSection := func(raw json.RawMessage) bool {
		trimmed := strings.TrimSpace(string(raw))
		return len(trimmed) >= 2 && strings.HasPrefix(trimmed, "{") && strings.HasSuffix(trimmed, "}")
	}
	if !validSection(engineFile.Hardware) || !validSection(engineFile.Settings) {
		return "", "", fmt.Errorf("board backup is incomplete: hardware or settings section is missing")
	}
	var hardwareIdentity, settingsIdentity struct {
		ProfileID string `json:"profile_id"`
	}
	if json.Unmarshal(engineFile.Hardware, &hardwareIdentity) != nil ||
		json.Unmarshal(engineFile.Settings, &settingsIdentity) != nil ||
		hardwareIdentity.ProfileID == "" || hardwareIdentity.ProfileID != settingsIdentity.ProfileID {
		return "", "", fmt.Errorf("board backup has missing or mismatched engine profile IDs")
	}
	dir, err := newBackupDirectory(backupDir(), time.Now())
	if err != nil {
		return "", "", err
	}
	p := filepath.Join(dir, "ecu_config.json")
	f, err := os.Create(p)
	if err != nil {
		return "", "", err
	}
	_, copyErr := f.Write(data)
	closeErr := f.Close()
	if copyErr != nil {
		return "", "", copyErr
	}
	if closeErr != nil {
		return "", "", closeErr
	}
	note := "This complete engine file contains the OpenTurbine board Wi-Fi password. Keep it private.\r\n"
	_ = os.WriteFile(filepath.Join(dir, "README.txt"), []byte(note), 0644)
	return p, ecu, nil
}

func fileExists(p string) bool { st, err := os.Stat(p); return err == nil && !st.IsDir() }
func dirExists(p string) bool  { st, err := os.Stat(p); return err == nil && st.IsDir() }

func setupToolDataDir() string {
	if p := os.Getenv("LOCALAPPDATA"); p != "" {
		return filepath.Join(p, "OpenTurbine", "SetupTool")
	}
	return filepath.Join(userDocumentsDir(), "OpenTurbine", "SetupTool")
}

func userDocumentsDir() string {
	if p := os.Getenv("USERPROFILE"); p != "" {
		return filepath.Join(p, "Documents")
	}
	if p := os.Getenv("HOME"); p != "" {
		return filepath.Join(p, "Documents")
	}
	return "."
}

// Each snapshot owns a directory, even when two backups happen in one second.
func newBackupDirectory(base string, now time.Time) (string, error) {
	if err := os.MkdirAll(base, 0755); err != nil {
		return "", err
	}
	return os.MkdirTemp(base, now.Format("2006-01-02_15-04-05")+"-")
}

func backupDir() string { return filepath.Join(userDocumentsDir(), "OpenTurbine", "Backups") }
