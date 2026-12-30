//go:build windows

package main

import (
	"fmt"
	"math"
	"strings"
	"syscall"
	"unsafe"
)

// The setup tool uses the same colours, type sizes and button styles as the
// ECU web interface (data_src/style.css, Carbon theme). Every screen is one
// page: a top bar, a title, an optional progress line, cards that scroll, and a
// fixed action bar.
var (
	colBg          = rgb(0x10, 0x10, 0x12)
	colSurface     = rgb(0x17, 0x17, 0x1a)
	colSurface2    = rgb(0x1d, 0x1d, 0x20)
	colSurface3    = rgb(0x26, 0x26, 0x29)
	colBorder      = rgb(0x31, 0x31, 0x35)
	colBorderLight = rgb(0x42, 0x42, 0x4a)
	colText        = rgb(0xf5, 0xf5, 0xf7)
	colText2       = rgb(0xce, 0xcd, 0xd4)
	colDim         = rgb(0xa0, 0xa0, 0xa8)
	colGreen       = rgb(0x33, 0xcf, 0x7a)
	colRed         = rgb(0xff, 0x4d, 0x5f)
	colYellow      = rgb(0xff, 0xcf, 0x4d)
	colAccent      = rgb(0xee, 0x76, 0x20)
	colOnAccent    = rgb(0x24, 0x10, 0x03)
)

const (
	topBarHeight = 56
	pageMargin   = 28
	pageMaxWidth = 980
	buttonHeight = 42
	buttonGap    = 10
)

type buttonStyle int

const (
	buttonPlain buttonStyle = iota
	buttonPrimary
	buttonDanger
	buttonDisabled
)

type uiButton struct {
	label, action string
	style         buttonStyle
}

// listChoice is one selectable row: a detected board or a hardware package.
type listChoice struct {
	label, detail, action string
	enabled, selected     bool
}

// page is everything a screen shows. Screens only fill it in; one function
// lays it out, so spacing and buttons stay the same everywhere.
type page struct {
	title, subtitle string
	marker          uint32 // coloured dot before the title; 0 = none
	step, total     int
	progress        int
	body, detail    string
	logs            []string // shown under "Details" when not nil
	choices         []listChoice
	left, right     []uiButton
}

// ---------------- GDI+ shapes ----------------

var (
	gdiplus                   = syscall.NewLazyDLL("gdiplus.dll")
	procGdiplusStartup        = gdiplus.NewProc("GdiplusStartup")
	procGdipCreateFromHDC     = gdiplus.NewProc("GdipCreateFromHDC")
	procGdipDeleteGraphics    = gdiplus.NewProc("GdipDeleteGraphics")
	procGdipSetSmoothingMode  = gdiplus.NewProc("GdipSetSmoothingMode")
	procGdipSetPixelOffset    = gdiplus.NewProc("GdipSetPixelOffsetMode")
	procGdipCreateSolidFill   = gdiplus.NewProc("GdipCreateSolidFill")
	procGdipDeleteBrush       = gdiplus.NewProc("GdipDeleteBrush")
	procGdipCreatePath        = gdiplus.NewProc("GdipCreatePath")
	procGdipDeletePath        = gdiplus.NewProc("GdipDeletePath")
	procGdipAddPathArcI       = gdiplus.NewProc("GdipAddPathArcI")
	procGdipClosePathFigure   = gdiplus.NewProc("GdipClosePathFigure")
	procGdipFillPath          = gdiplus.NewProc("GdipFillPath")
	procDrawIconEx            = user32.NewProc("DrawIconEx")
	procGetKeyState           = user32.NewProc("GetKeyState")
	gdiplusReady              bool
	paintDPI                  = 96 // DPI of the frame being painted. UI thread only.
	gdiplusToken              uintptr
	gdiplusStartupInputBuffer = struct {
		version                  uint32
		debugCallback            uintptr
		suppressThread, noCodecs int32
	}{version: 1}
)

func startGdiplus() {
	if gdiplusReady || procGdiplusStartup.Find() != nil {
		return
	}
	status, _, _ := procGdiplusStartup.Call(uintptr(unsafe.Pointer(&gdiplusToken)), uintptr(unsafe.Pointer(&gdiplusStartupInputBuffer)), 0)
	gdiplusReady = status == 0
}

// fillRound draws one smooth filled shape in device pixels.
func fillRound(graphics uintptr, l, t, r, b, radius int, color uint32) {
	w, h := r-l, b-t
	if w <= 0 || h <= 0 {
		return
	}
	d := radius * 2
	if d > w {
		d = w
	}
	if d > h {
		d = h
	}
	if d < 1 {
		d = 1
	}
	var path, brush uintptr
	procGdipCreatePath.Call(0, uintptr(unsafe.Pointer(&path)))
	degrees := func(v float32) uintptr { return uintptr(math.Float32bits(v)) }
	arc := func(x, y int, start float32) {
		procGdipAddPathArcI.Call(path, uintptr(x), uintptr(y), uintptr(d), uintptr(d), degrees(start), degrees(90))
	}
	arc(l, t, 180)
	arc(r-d, t, 270)
	arc(r-d, b-d, 0)
	arc(l, b-d, 90)
	procGdipClosePathFigure.Call(path)
	// COLORREF is 0x00BBGGRR; GDI+ wants 0xAARRGGBB.
	argb := 0xff000000 | (color&0xff)<<16 | color&0xff00 | color>>16&0xff
	procGdipCreateSolidFill.Call(uintptr(argb), uintptr(unsafe.Pointer(&brush)))
	procGdipFillPath.Call(graphics, brush, path)
	procGdipDeleteBrush.Call(brush)
	procGdipDeletePath.Call(path)
}

func drawPanel(hdc uintptr, r rect, fillColor, borderColor uint32, radius int) {
	if !gdiplusReady {
		brush, _, _ := procCreateSolidBrush.Call(uintptr(fillColor))
		pen, _, _ := procCreatePen.Call(psSolid, 1, uintptr(borderColor))
		oldB, _, _ := procSelectObject.Call(hdc, brush)
		oldP, _, _ := procSelectObject.Call(hdc, pen)
		procRoundRect.Call(hdc, uintptr(r.left), uintptr(r.top), uintptr(r.right), uintptr(r.bottom), uintptr(radius*2), uintptr(radius*2))
		procSelectObject.Call(hdc, oldB)
		procSelectObject.Call(hdc, oldP)
		procDeleteObject.Call(brush)
		procDeleteObject.Call(pen)
		return
	}
	px := func(v int32) int { return scaleForDPI(int(v), paintDPI) }
	saved, _, _ := procSaveDC.Call(hdc)
	procSetMapMode.Call(hdc, 1) // GDI+ draws in device pixels.
	var graphics uintptr
	procGdipCreateFromHDC.Call(hdc, uintptr(unsafe.Pointer(&graphics)))
	procGdipSetSmoothingMode.Call(graphics, 4)
	procGdipSetPixelOffset.Call(graphics, 4)
	rad, edge := scaleForDPI(radius, paintDPI), 0
	if borderColor != fillColor {
		edge = maxInt(1, paintDPI/96)
		fillRound(graphics, px(r.left), px(r.top), px(r.right), px(r.bottom), rad, borderColor)
	}
	fillRound(graphics, px(r.left)+edge, px(r.top)+edge, px(r.right)-edge, px(r.bottom)-edge, rad-edge, fillColor)
	procGdipDeleteGraphics.Call(graphics)
	procRestoreDC.Call(hdc, saved)
}

func fill(hdc uintptr, r rect, color uint32) {
	brush, _, _ := procCreateSolidBrush.Call(uintptr(color))
	procFillRect.Call(hdc, uintptr(unsafe.Pointer(&r)), brush)
	procDeleteObject.Call(brush)
}

func drawDot(hdc uintptr, x, y, size int, color uint32) {
	drawPanel(hdc, rect{int32(x), int32(y), int32(x + size), int32(y + size)}, color, color, size)
}

// lighten moves a colour a little towards white for the pointer-over state.
func lighten(color uint32) uint32 {
	mix := func(shift uint) uint32 {
		v := color >> shift & 0xff
		return (v + (255-v)/9) << shift
	}
	return mix(0) | mix(8) | mix(16)
}

// ---------------- Text ----------------

func text(hdc uintptr, s string, r rect, font uintptr, color uint32, flags uintptr) {
	old, _, _ := procSelectObject.Call(hdc, font)
	procSetTextColor.Call(hdc, uintptr(color))
	procSetBkMode.Call(hdc, transparent)
	p := utf16Ptr(s)
	procDrawTextW.Call(hdc, uintptr(unsafe.Pointer(p)), ^uintptr(0), uintptr(unsafe.Pointer(&r)), flags)
	procSelectObject.Call(hdc, old)
}

func measureText(hdc uintptr, value string, font uintptr, width int, flags uintptr) (int, int) {
	if value == "" {
		return 0, 0
	}
	r := rect{0, 0, int32(maxInt(1, width)), 1}
	old, _, _ := procSelectObject.Call(hdc, font)
	p := utf16Ptr(value)
	procDrawTextW.Call(hdc, uintptr(unsafe.Pointer(p)), ^uintptr(0), uintptr(unsafe.Pointer(&r)), flags|dtNoPrefix|dtCalcRect)
	procSelectObject.Call(hdc, old)
	return int(r.right - r.left), int(r.bottom - r.top)
}

func measureTextHeight(hdc uintptr, value string, font uintptr, width int) int {
	_, h := measureText(hdc, value, font, width, dtWordBreak)
	return maxInt(1, h)
}

func textWidth(hdc uintptr, value string, font uintptr) int {
	w, _ := measureText(hdc, value, font, 10000, dtSingleLine)
	return w
}

type richLine struct {
	kind, value string // kind: "gap", "heading", "bullet", "number", "text"
	marker      string
}

// parseRich reads the small markup used in screen texts: "## heading",
// "• item", "1. item" and plain paragraphs separated by blank lines.
func parseRich(value string) []richLine {
	var lines []richLine
	for _, raw := range strings.Split(strings.TrimSpace(value), "\n") {
		s := strings.TrimSpace(raw)
		switch {
		case s == "":
			if len(lines) > 0 && lines[len(lines)-1].kind != "gap" {
				lines = append(lines, richLine{kind: "gap"})
			}
		case strings.HasPrefix(s, "## "):
			lines = append(lines, richLine{kind: "heading", value: s[3:]})
		case strings.HasPrefix(s, "• "):
			lines = append(lines, richLine{kind: "bullet", value: strings.TrimPrefix(s, "• ")})
		case len(s) > 3 && s[0] >= '1' && s[0] <= '9' && s[1:3] == ". ":
			lines = append(lines, richLine{kind: "number", marker: s[:2], value: s[3:]})
		default:
			lines = append(lines, richLine{kind: "text", value: s})
		}
	}
	return lines
}

// breakLongWords splits a word that is wider than its line, such as a backup
// path, so that no part of it is cut off. Paths break after a backslash.
func breakLongWords(value string, fits func(string) bool) string {
	words := strings.Split(value, " ")
	for i, word := range words {
		var parts []string
		for rest := []rune(word); len(rest) > 0; {
			end := len(rest)
			for end > 1 && !fits(string(rest[:end])) {
				end--
			}
			if end < len(rest) {
				if cut := strings.LastIndex(string(rest[:end]), "\\"); cut > 0 {
					end = len([]rune(string(rest[:end])[:cut+1]))
				}
			}
			parts, rest = append(parts, string(rest[:end])), rest[end:]
		}
		words[i] = strings.Join(parts, "\n")
	}
	return strings.Join(words, " ")
}

// richText lays out a text block and returns its height. draw=false measures.
func (ui *NativeUI) richText(hdc uintptr, value string, x, y, width int, color uint32, draw bool) int {
	top := y
	for _, l := range parseRich(value) {
		if l.kind == "gap" {
			y += 12
			continue
		}
		font, indent, after, c := ui.fontBody, 0, 4, color
		switch l.kind {
		case "heading":
			font, after, c = ui.fontButton, 6, colText
		case "bullet":
			indent = 18
		case "number":
			indent = 24
		}
		l.value = breakLongWords(l.value, func(part string) bool { return textWidth(hdc, part, font) <= width-indent })
		h := measureTextHeight(hdc, l.value, font, width-indent)
		if draw {
			if l.kind == "bullet" {
				drawDot(hdc, x+4, y+8, 5, colDim)
			} else if l.kind == "number" {
				text(hdc, l.marker, rect{int32(x), int32(y), int32(x + indent), int32(y + h)}, font, colDim, dtLeft|dtSingleLine|dtNoPrefix)
			}
			text(hdc, l.value, rect{int32(x + indent), int32(y), int32(x + width), int32(y + h)}, font, c, dtLeft|dtWordBreak|dtNoPrefix)
		}
		y += h + after
	}
	return y - top
}

// ---------------- Buttons ----------------

func (ui *NativeUI) buttonWidth(hdc uintptr, b uiButton) int {
	return maxInt(96, textWidth(hdc, b.label, ui.fontButton)+36)
}

func (ui *NativeUI) drawButton(hdc uintptr, r rect, b uiButton) {
	ui.mu.Lock()
	hover, focused := ui.hoverAction == b.action && b.action != "", ui.focusAction == b.action && b.action != ""
	ui.mu.Unlock()
	background, border, ink := colSurface3, colBorderLight, colText
	switch b.style {
	case buttonPrimary:
		background, border, ink = colAccent, colAccent, colOnAccent
	case buttonDanger:
		border, ink = colYellow, colYellow
	case buttonDisabled:
		background, border, ink = colSurface2, colBorder, colBorderLight
		hover = false
	}
	if hover {
		background = lighten(background)
		if b.style == buttonPrimary {
			border = background
		}
	}
	if focused {
		drawPanel(hdc, rect{r.left - 3, r.top - 3, r.right + 3, r.bottom + 3}, colText, colText, 10)
	}
	drawPanel(hdc, r, background, border, 8)
	text(hdc, b.label, r, ui.fontButton, ink, dtCenter|dtVCenter|dtSingleLine|dtNoPrefix)
	if b.style != buttonDisabled {
		ui.addZone(r, b.action)
	}
}

// layoutRows places buttons on as many right- or left-aligned rows as needed.
func (ui *NativeUI) actionRows(hdc uintptr, left, right []uiButton, width int) [][2][]uiButton {
	size := func(list []uiButton) int {
		total := 0
		for i, b := range list {
			if i > 0 {
				total += buttonGap
			}
			total += ui.buttonWidth(hdc, b)
		}
		return total
	}
	if len(left)+len(right) == 0 {
		return nil
	}
	if size(left)+size(right)+buttonGap*2 <= width {
		return [][2][]uiButton{{left, right}}
	}
	var rows [][2][]uiButton
	var row []uiButton
	for _, b := range left {
		if len(row) > 0 && size(append(append([]uiButton(nil), row...), b)) > width {
			rows = append(rows, [2][]uiButton{row, nil})
			row = nil
		}
		row = append(row, b)
	}
	// Keep the main action alone on the bottom row, where the hand expects it.
	if len(row) > 0 {
		rows = append(rows, [2][]uiButton{row, nil})
	}
	return append(rows, [2][]uiButton{nil, right})
}

// ---------------- Page layout ----------------

func (ui *NativeUI) paintTopBar(hdc uintptr, w int, mode string, ready bool) {
	fill(hdc, rect{0, 0, int32(w), topBarHeight}, colSurface)
	fill(hdc, rect{0, topBarHeight - 1, int32(w), topBarHeight}, colBorder)
	x := pageMargin
	if ui.appIcon != 0 {
		procDrawIconEx.Call(hdc, uintptr(x), 15, ui.appIcon, 26, 26, 0, 0, 3)
		x += 36
	}
	const name = "OpenTurbine Setup"
	text(hdc, name, rect{int32(x), 0, int32(w), topBarHeight}, ui.fontHeading, colText, dtLeft|dtVCenter|dtSingleLine|dtNoPrefix)
	x += textWidth(hdc, name, ui.fontHeading) + 10
	text(hdc, appVersion, rect{int32(x), 2, int32(w), topBarHeight}, ui.fontSmall, colDim, dtLeft|dtVCenter|dtSingleLine|dtNoPrefix)
	status, color := "", colDim
	switch {
	case mode == "new":
		status, color = "USB install, erases the board", colYellow
	case mode == "update":
		status, color = "Wi-Fi update, keeps your setup", colGreen
	case ready:
		status, color = "Package ready", colGreen
	}
	if status != "" {
		right := w - pageMargin
		left := right - textWidth(hdc, status, ui.fontSmall)
		text(hdc, status, rect{int32(left), 0, int32(right), topBarHeight}, ui.fontSmall, colText2, dtLeft|dtVCenter|dtSingleLine|dtNoPrefix)
		drawDot(hdc, left-15, topBarHeight/2-4, 8, color)
	}
}

func contentColumn(w int) (int, int) {
	width := w - pageMargin*2
	if width > pageMaxWidth {
		width = pageMaxWidth
	}
	left := (w - width) / 2
	return left, left + width
}

// paintPageHead draws title, subtitle and progress. It returns the next y.
func (ui *NativeUI) paintPageHead(hdc uintptr, p page, left, right int) int {
	y := topBarHeight + 24
	x := left
	if p.marker != 0 {
		drawDot(hdc, x, y+11, 12, p.marker)
		x += 24
	}
	h := measureTextHeight(hdc, p.title, ui.fontTitle, right-x)
	text(hdc, p.title, rect{int32(x), int32(y), int32(right), int32(y + h)}, ui.fontTitle, colText, dtLeft|dtWordBreak|dtNoPrefix)
	y += h + 4
	if p.subtitle != "" {
		h = measureTextHeight(hdc, p.subtitle, ui.fontBody, right-left)
		text(hdc, p.subtitle, rect{int32(left), int32(y), int32(right), int32(y + h)}, ui.fontBody, colDim, dtLeft|dtWordBreak|dtNoPrefix)
		y += h + 4
	}
	if p.total > 0 {
		y += 10
		progress := maxInt(0, p.progress)
		if progress > 100 {
			progress = 100
		}
		text(hdc, fmt.Sprintf("Step %d of %d", maxInt(1, p.step), p.total), rect{int32(left), int32(y), int32(right), int32(y + 20)}, ui.fontSmall, colText2, dtLeft|dtSingleLine|dtNoPrefix)
		text(hdc, fmt.Sprintf("%d%%", progress), rect{int32(left), int32(y), int32(right), int32(y + 20)}, ui.fontSmall, colText2, dtRight|dtSingleLine|dtNoPrefix)
		y += 26
		track := rect{int32(left), int32(y), int32(right), int32(y + 6)}
		drawPanel(hdc, track, colSurface3, colSurface3, 3)
		if progress > 0 {
			track.right = track.left + int32(maxInt(6, (right-left)*progress/100))
			drawPanel(hdc, track, colAccent, colAccent, 3)
		}
		y += 8
	}
	return y + 16
}

// paintActionBar draws the fixed bottom bar and returns its top.
func (ui *NativeUI) paintActionBar(hdc uintptr, p page, left, right, w, h int) int {
	rows := ui.actionRows(hdc, p.left, p.right, right-left)
	if len(rows) == 0 {
		return h - 12
	}
	top := h - 28 - len(rows)*buttonHeight - (len(rows)-1)*buttonGap
	fill(hdc, rect{0, int32(top), int32(w), int32(h)}, colSurface)
	fill(hdc, rect{0, int32(top), int32(w), int32(top + 1)}, colBorder)
	y := top + 14
	for _, row := range rows {
		x := left
		for _, b := range row[0] {
			bw := ui.buttonWidth(hdc, b)
			ui.drawButton(hdc, rect{int32(x), int32(y), int32(x + bw), int32(y + buttonHeight)}, b)
			x += bw + buttonGap
		}
		x = right
		for i := len(row[1]) - 1; i >= 0; i-- {
			bw := ui.buttonWidth(hdc, row[1][i])
			ui.drawButton(hdc, rect{int32(x - bw), int32(y), int32(x), int32(y + buttonHeight)}, row[1][i])
			x -= bw + buttonGap
		}
		y += buttonHeight + buttonGap
	}
	return top
}

// scrollArea clips drawing to the space between head and action bar, draws the
// content at its scroll offset and keeps buttons outside that space unclickable.
func (ui *NativeUI) scrollArea(hdc uintptr, left, right, top, bottom, height, offset int, draw func(y int)) {
	limit := maxInt(0, height-(bottom-top))
	ui.setScrollMax(limit)
	if offset > limit {
		offset = limit
	}
	ui.mu.Lock()
	first := len(ui.zones)
	ui.mu.Unlock()
	saved, _, _ := procSaveDC.Call(hdc)
	procIntersectClipRect.Call(hdc, uintptr(left-6), uintptr(top), uintptr(right+6), uintptr(bottom))
	draw(top - offset)
	procRestoreDC.Call(hdc, saved)
	ui.mu.Lock()
	visible := ui.zones[:first]
	for _, z := range ui.zones[first:] {
		if z.r.top < int32(top) {
			z.r.top = int32(top)
		}
		if z.r.bottom > int32(bottom) {
			z.r.bottom = int32(bottom)
		}
		if z.r.bottom-z.r.top >= 12 {
			visible = append(visible, z)
		}
	}
	ui.zones = visible
	ui.mu.Unlock()
	if limit == 0 {
		return
	}
	track := bottom - top - 8
	thumb := maxInt(28, track*track/(track+limit))
	y := top + 4 + (track-thumb)*offset/limit
	drawPanel(hdc, rect{int32(right + 10), int32(y), int32(right + 16), int32(y + thumb)}, colBorderLight, colBorderLight, 3)
}

func (ui *NativeUI) paintPage(hdc uintptr, p page, w, h, offset int) {
	left, right := contentColumn(w)
	top := ui.paintPageHead(hdc, p, left, right)
	bottom := ui.paintActionBar(hdc, p, left, right, w, h) - 16
	const pad = 20
	inner := right - left - pad*2

	// Measure first so a short message gets a short card.
	card := 0
	if p.body != "" {
		card += ui.richText(hdc, p.body, 0, 0, inner, colText2, false)
	}
	detailGap := 0
	if p.detail != "" {
		if card > 0 {
			detailGap = 14
		}
		card += detailGap + ui.richText(hdc, p.detail, 0, 0, inner, colDim, false)
	}
	log := ""
	if p.logs != nil {
		log = "## Details\n" + latestLogs(p.logs, 40)
		if len(p.logs) == 0 {
			log = "## Details\nNo details yet."
		}
	}
	logHeight := 0
	if log != "" {
		logHeight = ui.richText(hdc, log, 0, 0, inner, colDim, false)
	}
	height := 0
	if card > 0 {
		card += pad*2 - 4
		height = card
	}
	rows := make([]int, len(p.choices))
	for i, c := range p.choices {
		rows[i] = 50
		if c.detail != "" {
			rows[i] = 48 + measureTextHeight(hdc, c.detail, ui.fontSmall, inner-24)
		}
		height += rows[i] + 10
	}
	if len(p.choices) > 0 && card > 0 {
		height += 12
	}
	if logHeight > 0 {
		height += logHeight + pad*2 + 8
	}

	ui.scrollArea(hdc, left, right, top, bottom, height, offset, func(y int) {
		if card > 0 {
			drawPanel(hdc, rect{int32(left), int32(y), int32(right), int32(y + card)}, colSurface, colBorder, 12)
			ty := y + pad
			if p.body != "" {
				ty += ui.richText(hdc, p.body, left+pad, ty, inner, colText2, true)
			}
			if p.detail != "" {
				ui.richText(hdc, p.detail, left+pad, ty+detailGap, inner, colDim, true)
			}
			y += card
			if len(p.choices) > 0 {
				y += 12
			}
		}
		for i, c := range p.choices {
			ui.paintChoice(hdc, c, rect{int32(left), int32(y), int32(right), int32(y + rows[i])})
			y += rows[i] + 10
		}
		if logHeight > 0 {
			y += 12
			drawPanel(hdc, rect{int32(left), int32(y), int32(right), int32(y + logHeight + pad*2 - 4)}, colSurface, colBorder, 12)
			ui.richText(hdc, log, left+pad, y+pad, inner, colDim, true)
		}
	})
}

func (ui *NativeUI) paintChoice(hdc uintptr, c listChoice, r rect) {
	ui.mu.Lock()
	hover, focused := ui.hoverAction == c.action && c.action != "", ui.focusAction == c.action && c.action != ""
	ui.mu.Unlock()
	background, border, ink := colSurface, colBorder, colText
	switch {
	case !c.enabled:
		ink = colDim
	case c.selected:
		background, border = colSurface2, colAccent
	case hover:
		background, border = colSurface2, colBorderLight
	}
	if focused {
		border = colText
	}
	drawPanel(hdc, r, background, border, 10)
	// A round mark shows that exactly one row can be chosen.
	mark := rect{r.left + 16, r.top + 16, r.left + 34, r.top + 34}
	markBorder := colBorderLight
	if c.selected {
		markBorder = colAccent
	}
	drawPanel(hdc, mark, colBg, markBorder, 9)
	if c.selected {
		drawDot(hdc, int(mark.left)+5, int(mark.top)+5, 8, colAccent)
	}
	text(hdc, c.label, rect{r.left + 46, r.top + 14, r.right - 16, r.top + 38}, ui.fontButton, ink, dtLeft|dtSingleLine|dtNoPrefix)
	if c.detail != "" {
		text(hdc, c.detail, rect{r.left + 46, r.top + 37, r.right - 16, r.bottom - 6}, ui.fontSmall, colDim, dtLeft|dtWordBreak|dtNoPrefix)
	}
	if c.enabled && c.action != "" {
		ui.addZone(r, c.action)
	}
}

// ---------------- Start screen ----------------

type startCard struct {
	tag, heading string
	points       []string
	button       uiButton
	tagColor     uint32
}

var startCards = []startCard{
	{"USB cable", "Clean install / reinstall", []string{
		"For a new board, or to start over.",
		"Erases settings, calibration, logs and the Wi-Fi password.",
		"Finds the chip for you and asks again before erasing.",
	}, uiButton{"Erase board and install", "new", buttonDanger}, colYellow},
	{"Wi-Fi", "Update and keep my setup", []string{
		"For a board that already runs OpenTurbine.",
		"Keeps settings, calibration, logs and the Wi-Fi password.",
		"Saves a complete backup on this computer first.",
	}, uiButton{"Update and keep setup", "update", buttonPrimary}, colGreen},
}

func (ui *NativeUI) paintHome(hdc uintptr, p page, w, h, offset int) {
	left, right := contentColumn(w)
	top := ui.paintPageHead(hdc, p, left, right)
	const pad, gap = 22, 16
	stacked := right-left < 760
	cardW := right - left
	if !stacked {
		cardW = (right - left - gap) / 2
	}
	inner := cardW - pad*2
	cardH := 0
	for _, c := range startCards {
		cardH = maxInt(cardH, 62+ui.richText(hdc, "• "+strings.Join(c.points, "\n• "), 0, 0, inner, colText2, false)+16+buttonHeight+pad*2-4)
	}
	height := cardH
	if stacked {
		height = cardH*2 + gap
	}
	ui.scrollArea(hdc, left, right, top, h-16, height, offset, func(y int) {
		for i, c := range startCards {
			x, cy := left+i*(cardW+gap), y
			if stacked {
				x, cy = left, y+i*(cardH+gap)
			}
			drawPanel(hdc, rect{int32(x), int32(cy), int32(x + cardW), int32(cy + cardH)}, colSurface, colBorder, 12)
			tx, ty := x+pad, cy+pad
			drawDot(hdc, tx, ty+5, 8, c.tagColor)
			text(hdc, c.tag, rect{int32(tx + 16), int32(ty), int32(x + cardW), int32(ty + 20)}, ui.fontSmall, colDim, dtLeft|dtSingleLine|dtNoPrefix)
			text(hdc, c.heading, rect{int32(tx), int32(ty + 24), int32(tx + inner), int32(ty + 54)}, ui.fontHeading, colText, dtLeft|dtSingleLine|dtNoPrefix)
			ui.richText(hdc, "• "+strings.Join(c.points, "\n• "), tx, ty+62, inner, colText2, true)
			by := cy + cardH - pad - buttonHeight
			ui.drawButton(hdc, rect{int32(tx), int32(by), int32(tx + inner), int32(by + buttonHeight)}, c.button)
		}
	})
}

// ---------------- Screens ----------------

// render draws one complete frame in logical (96 DPI) coordinates.
func (ui *NativeUI) render(hdc uintptr, w, h int) {
	ui.mu.Lock()
	s := ui.screen
	mode := ui.mode
	p := page{title: ui.title, subtitle: ui.subtitle, step: ui.step, total: ui.totalSteps, progress: ui.progress, body: ui.body, detail: ui.detail}
	primary, secondary, backupPath := ui.primary, ui.secondary, ui.backupPath
	if ui.showDetails {
		p.logs = append([]string{}, ui.logs...)
	}
	boards := append([]detectedBoard(nil), ui.boards...)
	pcbChoices := append([]pcbProfileChoice(nil), ui.pcbChoices...)
	drivers := append([]driverChoice(nil), ui.driverChoices...)
	selected := ui.selectedPCBProfile
	offset := ui.scrollOffset
	ui.zones = nil
	ui.mu.Unlock()

	fill(hdc, rect{0, 0, int32(w), int32(h)}, colBg)
	ui.paintTopBar(hdc, w, mode, s == screenHome && strings.Contains(p.subtitle, "verified"))

	details := uiButton{label: "Show details", action: "details"}
	if p.logs != nil {
		details.label = "Hide details"
	}
	copyLog := uiButton{label: "Copy log", action: "copyLog"}
	cancel := uiButton{label: "Cancel", action: "cancelUSB"}

	switch s {
	case screenHome:
		ui.paintHome(hdc, p, w, h, offset)
		return
	case screenSafety:
		p.logs = nil
		p.left = []uiButton{{label: "Back", action: "back"}}
		p.right = []uiButton{{label: primary, action: primaryButtonAction(primary), style: buttonPrimary}}
	case screenRunning:
		p.left = []uiButton{details, copyLog}
	case screenWait:
		p.marker = colAccent
		p.left = []uiButton{{label: "Cancel", action: "cancelWait"}, details, copyLog}
		style := buttonPrimary
		if primary == eraseButtonLabel {
			p.marker, style = colYellow, buttonDanger
		}
		p.right = []uiButton{{label: primary, action: primaryButtonAction(primary), style: style}}
	case screenDone:
		p.marker = colGreen
		if backupPath != "" && !strings.Contains(p.body, backupPath) {
			p.body += "\n\n## Backup\n" + backupPath
		}
		folder := "Open log folder"
		if backupPath != "" {
			folder = "Open backup folder"
		}
		p.left = []uiButton{details, copyLog, {label: folder, action: "openBackup"}}
		p.right = []uiButton{{label: "Back to start", action: "home"}, {label: "Open dashboard", action: "openDashboard", style: buttonPrimary}}
	case screenError:
		p.marker = colRed
		p.left = []uiButton{details, copyLog}
		switch secondary {
		case "Choose package":
			p.left = append(p.left, uiButton{label: secondary, action: "choosePackage"})
		case "":
			p.left = append(p.left, uiButton{label: "Open folder", action: "openBackup"})
		default:
			p.left = append(p.left, uiButton{label: secondary, action: "openBackup"})
		}
		if primary == "" {
			primary = "Back to start"
		}
		p.right = []uiButton{{label: primary, action: primaryButtonAction(primary), style: buttonPrimary}}
	case screenDriverHelp:
		p.marker = colRed
		p.left = []uiButton{cancel, details}
		for _, choice := range drivers {
			action := map[driverKind]string{driverCP210x: "driverCP210x", driverWCH: "driverWCH"}[choice.Kind]
			if action == "" {
				continue
			}
			label := choice.Label
			if label == "" {
				label = "Install " + string(choice.Kind)
			}
			p.left = append(p.left, uiButton{label: label, action: action})
		}
		p.right = []uiButton{{label: "Try again", action: "retryUSB", style: buttonPrimary}}
	case screenBoardChoice:
		p.subtitle = "Nothing is erased yet. Not sure which one it is? Unplug the other boards and scan again."
		for i, b := range boards {
			p.choices = append(p.choices, listChoice{label: b.Chip, detail: "Connected on " + b.Port, action: fmt.Sprintf("selectBoard:%d", i), enabled: true})
		}
		p.left = []uiButton{cancel}
		p.right = []uiButton{{label: "Scan again", action: "rescanUSB"}}
	case screenPCBProfileChoice:
		for _, c := range pcbChoices {
			p.choices = append(p.choices, listChoice{label: c.Label, detail: c.Detail, action: c.Action, enabled: c.Enabled, selected: c.Enabled && c.Action == selected})
		}
		p.left = []uiButton{cancel}
		next := uiButton{label: "Continue", action: "pcbProfileContinue", style: buttonPrimary}
		if selected == "" {
			next.style = buttonDisabled
		}
		p.right = []uiButton{next}
	}
	ui.paintPage(hdc, p, w, h, offset)
}

// ---------------- Keyboard ----------------

const (
	vkTab    = 0x09
	vkReturn = 0x0D
	vkShift  = 0x10
	vkSpace  = 0x20
	vkPrior  = 0x21
	vkNext   = 0x22
	vkUp     = 0x26
	vkDown   = 0x28
)

// handleNavigationKey moves between the visible buttons and activates one.
// Nothing is focused until Tab is pressed, so a held Enter key can never walk
// through the erase confirmation.
func (ui *NativeUI) handleNavigationKey(key uintptr) bool {
	switch key {
	case vkUp:
		ui.scroll(160)
	case vkDown:
		ui.scroll(-160)
	case vkPrior:
		ui.scroll(960)
	case vkNext:
		ui.scroll(-960)
	case vkTab:
		state, _, _ := procGetKeyState.Call(vkShift)
		ui.moveFocus(state&0x8000 != 0)
	case vkReturn, vkSpace:
		ui.mu.Lock()
		action := ui.focusAction
		shown := false
		for _, z := range ui.zones {
			shown = shown || z.action == action
		}
		ui.mu.Unlock()
		if action == "" || !shown {
			return false
		}
		ui.activate(action)
	default:
		return false
	}
	return true
}

func (ui *NativeUI) moveFocus(back bool) {
	ui.mu.Lock()
	if n := len(ui.zones); n > 0 {
		at := -1
		for i, z := range ui.zones {
			if z.action == ui.focusAction {
				at = i
			}
		}
		if back {
			at = (maxInt(at, 0) + n - 1) % n
		} else {
			at = (at + 1) % n
		}
		ui.focusAction = ui.zones[at].action
	}
	ui.mu.Unlock()
	ui.invalidate()
}
