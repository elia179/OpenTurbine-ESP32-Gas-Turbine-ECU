# OpenTurbine WebUI Redesign & Implementation Plan

> Kept as a record. This plan led to the 3.0.0 interface. The preview pictures it mentions are only in the Git history.

This document reviews the current browser interface on `dev/ui-preview-1` and defines an **operator-first, jargon-free, clutter-free** UI design and implementation specification for OpenTurbine.

> [!IMPORTANT]
> **Target Persona — Non-Technical Builders & Operators**: The primary user is a hobby turbine builder, RC pilot, or mechanical experimenter—**not** the firmware maintainer or an embedded electronics engineer. They think in physical engine terms (*Engine Speed*, *Exhaust Temp*, *Fuel Pump*, *Starter*, *Oil Pressure*), not microcontroller internals (*ADC1_CH4*, *mV*, *PCNT*, *LEDC 10-bit*, *PI gain*, *LittleFS*, *NDJSON*).
>
> **Scope & Safety Boundary**: This plan upgrades the WebUI presentation, guided workflow, plain-English terminology, and responsive scaling (360px phones through 4K displays) while preserving 100% of firmware safety gates, REST API contracts, the Classic ESP32 LittleFS flash budget, and the automated UI audit suite (`tools/ui_*.cjs`).

---

## 1. Review of the Current WebUI (`dev/ui-preview-1`)

Reference baseline screenshots on this branch: `preview/README.md` (`index1440.png` / `index390.png` through `system1440.png` / `system390.png`).

### 1.1 What Already Works Well (Preserve These Foundations)
1. **Zero-Dependency Offline Architecture**: Pure HTML/CSS/vanilla JS served directly as `.gz` files from ESP32 LittleFS over AP Wi-Fi (`192.168.4.1`) with shared sequential asset boot (`data_src/pages/boot.css`, `data_src/pages/boot.js`, `data_src/theme.js`).
2. **Safety-Conscious Operational Logic**: Promoted Dashboard `START` / `STOP` controls, live pre-start interlock verification (`#start-confirm-overlay`), stale-telemetry grayscale dimming (`body.telemetry-stale`), first-run beta safety acknowledgement (`#beta-ack-overlay`), save-diff recap modals (`.save-recap-card`), and reboot-reconnect tracking (`OTShowRebootOverlay`).
3. **Hardware-Derived Progressive Disclosure**: Cards on Dashboard, Calibration, Tools, Controllers, and Safety dynamically adapt to fitted channels in `channel_registry`.
4. **6-Theme Token System**: Built-in CSS custom-property palettes in `data_src/style.css` and `data_src/theme.js` (`carbon`, `ember`, `slate`, `midnight`, `contrast`, `daylight`) persist across devices via `/api/theme`.

### 1.2 Core UX & Responsive Problems to Solve

1. **9 Top-Level Engineering Tabs Confuse Non-Technical Users**:
   - The navigation strip (`Dashboard | Hardware | Calibration | Controllers | Safety | Sequence | Tools | Log | System`) mirrors internal firmware data structures rather than user goals. Setting up a single fuel pump requires jumping across **six separate top-level tabs** without guided progression.
2. **Embedded-Systems Jargon Overload**:
   - Primary views routinely expose raw `mV`, `ADC`, `GPIO` strapping notes, `LEDC` bit depth, `hysteresis`, `expo`, `NDJSON`, `LittleFS KB`, and `loop Hz` on the default surface instead of plain-English engine concepts with an optional *Show technical details* disclosure.
3. **Visual Clutter & "Orange-Top-Border Fatigue"**:
   - Section wrappers and cards rely heavily on bright orange top borders, gradient washes, dense `10px–11px` micro-labels, and permanently visible `"No unsaved changes"` save bars that overlap content at the bottom of the viewport.
4. **Non-Dashboard Header Blindness**:
   - When browsing `Hardware`, `Controllers`, `Safety`, `Sequence`, or `Log`, the sticky top bar only shows a tiny `Connected` dot—hiding the live Engine Mode (`STANDBY` / `STARTUP` / `RUNNING` / `FAULT`) and offering no immediate emergency `STOP` button if the engine is active.
5. **Poor Scaling at Viewport Extremes (Small Phones & High-Res 2K/4K Displays)**:
   - **High-Res / 4K (`2560px–3840px`)**: Fixed `14px` base font sizing and narrow containers strand tiny `10px` labels in the center of large empty margins instead of scaling typography, gauges, and multi-column grids fluidly.
   - **Small Phones (`320px–430px`)**: A 9-link horizontal top bar clips off-screen (`scrollbar-width: none`), twin metadata strings collide inside narrow cards, and multi-badge headers wrap into tall vertical stacks.

---

## 2. Target UX Architecture: Simple, Guided & Jargon-Free

### 2.1 Consolidate 9 Engineering Tabs into **4 Everyday Destinations**

Instead of 9 competing top-level links, the primary navigation presents **4 plain-English destinations**—while keeping all existing `.html.gz` routes in firmware (`WEB_ASSETS[]` + `/safety.html`) intact under the hood:

```mermaid
flowchart TD
    Nav["Global Header: 4 Clear Destinations (+ Live Status Pill & Active STOP)"]
    Nav --> Run["1. Run (index.html)\nSpacious live gauges + Start / STOP"]
    Nav --> Setup["2. Engine Setup (Guided 6-Step Wizard)\nLinear stepper with Back / Next buttons"]
    Nav --> History["3. Run History (log.html)\nPlain-English past runs + interactive graph"]
    Nav --> Settings["4. Settings (system.html)\nEngine name, Wi-Fi, Theme, Backup & Update"]

    Setup --> S1["Step 1: Connected Parts\n(hardware.html)"]
    S1 --> S2["Step 2: Calibrate\n(calibration.html)"]
    S2 --> S3["Step 3: Test Parts\n(tools.html)"]
    S3 --> S4["Step 4: Safety Limits\n(safety.html)"]
    S4 --> S5["Step 5: Throttle & Helpers\n(controllers.html)"]
    S5 --> S6["Step 6: Startup Flow\n(sequence.html)"]
```

- **Zero Breaking Route Changes**:
  - `hardware.html`, `calibration.html`, `tools.html`, `safety.html`, `controllers.html`, and `sequence.html` remain individual routes served by `WebServer.cpp`, so `upload_web_assets.py` and all `tools/ui_*.cjs` tests continue to load their exact URLs.
  - Visually, all six render under the active **`Engine Setup`** top tab with a shared **Guided Setup Stepper Header** (`1. Connected Parts` → `2. Calibrate` → `3. Test Parts` → `4. Safety Limits` → `5. Throttle & Helpers` → `6. Startup Flow`) and **`← Back`** / **`Next Step →`** footer buttons.

### 2.2 Progressive Disclosure: Plain English First, Electronics Optional

| Technical Concept (Hidden by Default) | Plain-English Primary UI | Where Technical Details Live |
| --- | --- | --- |
| `TOT` / `TIT` / `N1 RPM` | **Exhaust Temperature** (`592 °C`) · **Engine Speed** (`58,200 RPM`) *(with subtle `(TOT)` / `(N1)` tag when multiple sensors are fitted)* | Expandable card details |
| `ADC 1,482 mV`, `R²`, `Cubic Poly`, `1,360 µs` | **"Reading: 2.4 bar"** · **"Throttle Stick: 36%"** + live response curve graph | Optional `Show technical details` switch |
| `Expo 0.70`, `Mapped Input 0..1 -> 0.12..1` | **Throttle Stick Feel**: *Gentle Low-End (Recommended)* / *Balanced* / *Direct Linear* presets + live curve graph | `Fine-tune numbers (Advanced)` disclosure |
| `Hysteresis 5 °C, op >= 85` | Natural sentence: **"Turn `Cooling Fan` ON above `85` °C (turns off below `80` °C)"** | Inline sentence fields |
| `GPIO 34 · Input-Only · PCNT · 1 PPR` | **Plugged Into**: *"Port: RPM IN"* (on PCB profile) or *"Pin 34"* with visual board diagram | `Electrical & signal settings` inside Edit dialog |
| `LittleFS 418/576 KB`, `Core-1 984 Hz`, `NDJSON` | **"Controller Health: Normal"** + single **"Save Backup File"** button | Collapsed `Technical Diagnostics` drawer at bottom of Settings |

### 2.3 The "3-Element Card" Anti-Clutter Rule & Dark Cockpit Chrome
1. **Sentence-Case Typography**: Replace `ALL-CAPS TRACKED MICRO-LABELS` with calm, readable sentence-case titles (`Engine Speed`, `Exhaust Temperature`, `Oil Pressure`).
2. **Maximum 3 Visual Layers Per Telemetry Card**:
   - **(1) Header**: Friendly name + single plain-English status pill (*Normal*, *Getting Hot*, *Over Limit*, *Flame Lit*).
   - **(2) Primary Reading**: Large tabular numeral (`58,200 RPM`) with `font-variant-numeric: tabular-nums lining-nums` so live 3 Hz updates never jitter horizontally.
   - **(3) Visual Zone Meter + Trend Graph**: Crisp `14px` segmented zone bar (green safe band, amber warning band, red limit tick + danger hatch) + smooth `<canvas>` trend line (calm steel-blue stroke by default, shifting to amber/red *only* when approaching or exceeding a limit) + **one** concise caption (`Safe limit: 100,000 RPM · Highest this run: 61,400 RPM`).
3. **Calm Dark-Cockpit Borders**: Remove decorative `3px` orange top borders from cards and sections. Use neutral matte surfaces (`--surface`, `--surface-2`, `1px solid var(--border)`) so green, amber, and red carry immediate operational meaning.
4. **Dirty-Only Save Dock**: Completely hidden when no edits exist (never blocking bottom cards); slides smoothly into view only when a field is modified.

---

## 3. Fluid Responsive Scaling: 360px Phones to 4K Displays

```mermaid
flowchart LR
    Phone["Small Phone (320-760px)\n- 15px root font\n- 1-col hero gauges, 2x2 vitals grid\n- 4-tab bottom thumb bar + full-width Start/STOP"]
    Desktop["Laptop / Tablet (761-1599px)\n- 16-17.5px fluid root font\n- 2-col hero gauges + 4-col vitals row\n- Centered 4-pill top nav + Status/STOP pill"]
    Ultra4K["High-Res 2K / 4K (1600-3840px)\n- Fluid clamp() scales root up to 21px\n- Wide 102rem container (no tiny text in black void)\n- 2-col master + live-graph setup workspaces"]
    Phone --> Desktop --> Ultra4K
```

### 3.1 CSS Fluid Scale Specification
- **Fluid Root Typography**:
  ```css
  html { font-size: clamp(15px, 0.36vw + 11.8px, 21px); }
  ```
  - Scales proportionally from `15px` on compact phones (`375px`) to `17px` on standard laptops (`1440px`) and `21px` on 4K monitors (`3840px`), sizing every `rem`-based card, gauge, input, and canvas label cleanly.
- **Minimum Font Size Floor**: No visible label may drop below `0.78rem` (`~12px` on phone, `~16px` on 4K).
- **Fluid Container Width**: `max-width: min(95vw, 102rem)` (`~1630px–2140px` at 4K), avoiding narrow fixed columns surrounded by empty black space.
- **Mobile Ergonomics (`≤ 760px`)**:
  - Top bar holds only `Engine Name`, `Status Pill`, and active `STOP` (`52px` single row, zero horizontal overflow).
  - Bottom fixed `3.8rem` navigation bar holds the 4 primary tabs (`Run`, `Setup`, `History`, `Settings`).
  - Inside `Setup`, step pills wrap cleanly into 2 compact rows so all steps remain visible without hidden horizontal swiping.
  - Secondary vitals on `Run` render in a compact `2×2` grid above `390px` so operators see key engine health without endless scrolling.

---

## 4. Screen-by-Screen Specification

### 4.1 `Run` — Engine Cockpit (`data_src/index.html` + `data_src/app.js`)
1. **Top Command & Status Card**:
   - Plain-English state headline and guidance:
     - `STANDBY`: **"Ready to Start"** — *"All sensors healthy · Emergency stop button released."*
     - `STARTUP`: **"Starting Engine (Step 4 of 6)"** — *"Waiting for exhaust to warm above 120 °C…"* with a single clean progress bar.
     - `RUNNING`: **"Engine Running Normally"** — *"Idle control and automatic safety protections are active."*
     - `FAULT`: **"Automatic Safety Stop — [Plain-English Cause]"** — clear explanation of what happened and what to check before clicking `Reset Safety Stop`.
   - Unit quick-toggles (`°C / °F`, `bar / psi`), guarded **`Start Engine`** button (opens a simple pre-start readiness dialog), and oversized **`STOP`** button.
2. **Hero Gauges (2 Spacious Cards)**:
   - **Engine Speed (`RPM`)** and **Exhaust Temperature (`°C` / `°F`)** following the 3-element rule with `14px` zone bars and `<canvas>` trend graphs.
3. **Engine Vitals Row (4 Summary Tiles)**:
   - **Fuel & Flame** (`36%` · *Flame Lit · Valve open*), **Oil Pressure** (`2.4 bar` · *Oil temp 74 °C*), **Battery** (`12.4 V` · *Good*), and **Thrust / Switches** (adapting automatically to fitted hardware).
   - Move flash-byte counters, boot counts, and raw event strings out of the primary cockpit into `Settings` / `Run History`.

### 4.2 `Engine Setup` — Guided 6-Step Flow
All setup pages share the top stepper bar plus a **`Show technical details`** toggle (unchecked by default):

1. **Step 1: Connected Parts (`hardware.html`)**:
   - Two clean card grids: **Sensors & Controls** and **Pumps, Valves & Starter**.
   - Each card shows friendly name (*Main Fuel Pump*), plain purpose (*Meters fuel flow to control engine power*), friendly port/pin badge (*Port: FUEL PUMP*, with `GPIO 21 · ESC` revealed when technical details are enabled), and `Change`.
   - `+ Add a Part` groups choices by physical part type (*Temperature Sensor*, *Speed Sensor*, *Fuel Pump*, *Shutoff Valve*, *Cooling Fan*) rather than raw IC/driver names.
2. **Step 2: Calibrate (`calibration.html`)**:
   - Clickable part selector tiles at the top (*Oil Pressure*, *Fuel Pump Start %*, *Throttle Stick*, *Flame Sensor*).
   - 2-column layout: 3-step plain-English checklist on the left + live `<canvas>` response curve with current-reading marker on the right.
3. **Step 3: Test Parts (`tools.html`)**:
   - Safe bench-test cards (*Prime & Test Oil Pump*, *Test Igniter Spark*, *Spin Starter Motor*, *Click Fuel Shutoff Valve*) with **inline live physical readouts** (*Oil Pressure: 2.2 bar*, *Engine Speed: 4,850 RPM*) right inside each card.
   - Sticky top **`STOP TEST`** countdown banner whenever an output test is active.
   - Developer / Bench bypass controls stay collapsed in a bottom `"Advanced Bench Overrides"` accordion unless active.
4. **Step 4: Safety Limits (`safety.html`)**:
   - Clean 2-column visual limit cards (*Maximum Engine Speed*, *Maximum Exhaust Temperature*, *Minimum Oil Pressure*, *Minimum Battery Voltage*) explaining both gradual fuel pullback and immediate safety shutdown in plain sentences.
5. **Step 5: Throttle & Helpers (`controllers.html`)**:
   - **Idle Speed Target** + **Throttle Stick Feel** preset selector (*Gentle Low-End*, *Balanced*, *Direct Linear*) paired with a live `<canvas>` stick-to-fuel curve preview.
   - **Automatic Accessory Helpers** phrased as natural fill-in-the-blank sentences (*"Turn `Cooling Fan` ON above `85` °C"*), with full custom multi-rule controllers available under *Advanced*.
6. **Step 6: Startup Flow (`sequence.html`)**:
   - Numbered plain-English vertical flow (*1. Prime oil pressure* → *2. Spin starter motor* → *3. Turn on igniter & open fuel valve* → *4. Wait for exhaust to warm up* → *5. Accelerate smoothly to idle* → *6. Check steady idle*) with starter templates and a side detail panel for the selected step.

### 4.3 `Run History` (`data_src/log.html`)
- Plain-English run outcome cards (*"Run #16 · Normal Stop · 1m 36s"*, *"Run #15 · Did Not Light — exhaust stayed below 120 °C for 7s"*).
- Multi-scale `<canvas>` run graph with simple color-coded trace pills (**`Speed`**, **`Exhaust Temp`**, **`Fuel %`**, **`Oil Pressure`**) and an interactive hover/touch cursor bar displaying exact engineering units at any second without `×100` scaling multipliers.
- Single **`Download Run File (.csv)`** primary action; raw NDJSON and recorder bitmask tuning move into a collapsed *Advanced Logging Settings* section.

### 4.4 `Settings` (`data_src/pages/config.shell.html` — `system` surface)
- Four clean cards: **Engine Name & Wi-Fi Password**, **Screen Theme** (highlighting **Outdoor Daylight** for bright sun), **Backup & Restore My Setup**, and **Controller Health & Updates**.
- Technical diagnostics (`LittleFS` partition breakdown, Core-1 loop Hz, MAVLink telemetry, Factory Reset) live inside a collapsed **`Technical Diagnostics & Reset`** drawer at the bottom.

---

## 5. ESP32 Budget, Compatibility & Phased Implementation Roadmap

### 5.1 Hard Firmware & Test Invariants
1. **Classic ESP32 LittleFS Budget (`partitions.csv` + `tools/check_firmware_budget.py`)**:
   - Total `littlefs` partition on 4 MB Classic ESP32 (`esp32dev`) is `0x90000` (576 KiB), with `0x23000` (~140 KiB) reserved free working/log space. Total `data/*.gz` payload must remain comfortably within **≤ 436 KiB**.
2. **Fixed `WEB_ASSETS[]` Whitelist & Sequential Loading**:
   - Keep the exact 12 `.gz` asset filenames in `data/` (`index`, `hardware`, `controllers`, `calibration`, `sequence`, `log`, `tools`, `system` `.html.gz` + `style.css.gz`, `theme.js.gz`, `ui_dialog.js.gz`, `app.js.gz`) and `/safety.html` routing in `WebServer.cpp`.
   - Maintain single-request-at-a-time sequential asset loading (`data_src/pages/boot.js` + `data_src/theme.js`) so Classic ESP32 `AsyncTCP` and `LargeReadBudget` are never flooded by parallel requests.
3. **UI Audit & Documentation Generator Compatibility**:
   - Preserve existing semantic DOM `#id`s, `data-*` hooks, `localStorage` keys, and `const ALL_CONFIG_SCHEMA` in `data_src/pages/config-schema.js` (parsed by `tools/generate_site_config_reference.cjs`) so `npm run audit:ui` (`tools/run_ui_audits.cjs`) passes without weakening safety regressions.
   - Keep underlying `<a href="/hardware.html">` .. `<a href="/sequence.html">` links accessible inside the Setup navigation DOM so existing link-traversal audits continue to resolve every route.

### 5.2 Execution Phases
1. **Phase 1 — Asset Deduplication & Modularization (Freeing LittleFS Headroom)**:
   - Deduplicate inline CSS from `data_src/pages/config.shell.html` into `data_src/style.css`, consolidate shared label/unit helpers into `theme.js` / `app.js`, and split monolithic `calibration.html`, `tools.html`, and `log.html` into `data_src/pages/*` via `tools/build_web_sources.py`.
   - Verify `python tools/gzip_data.py` reduces total `data/*.gz` size before adding new UI components.
2. **Phase 2 — Fluid Small-to-4K Design System & 4-Destination Shell**:
   - Implement fluid root typography (`clamp(15px, 0.36vw + 11.8px, 21px)`), `min(95vw, 102rem)` layout containers, calm Dark-Cockpit card chrome, dirty-only `.save-bar`, global live Status + active `STOP` header pill, mobile 4-tab bottom bar, and the shared 6-step `Engine Setup` stepper header.
3. **Phase 3 — De-Cluttered `Run` Cockpit**:
   - Upgrade `data_src/index.html` and `data_src/app.js` with plain-English state headlines, 3-element Hero Gauge cards (`14px` zone bars + muted-until-alert `<canvas>` trend lines), and the 4-tile Engine Vitals grid.
4. **Phase 4 — Guided Plain-English `Engine Setup` (`Hardware` → `Sequence`)**:
   - Apply friendly part names, `Show technical details` progressive disclosure, `<canvas>` calibration & throttle-feel response curves, inline live feedback on `Test Parts`, visual `Safety Limits` cards, natural-sentence helper rules, and plain-English `Startup Flow` templates + `Back / Next` step navigation.
5. **Phase 5 — Simplified `Run History` & `Settings` + Full Verification Gate**:
   - Upgrade `log.html` with plain-English run cards and the 4-pill interactive hover `<canvas>` graph; simplify `system.html` into the 4-card layout with collapsed technical diagnostics.
   - Run `python tools/gzip_data.py`, `npm run audit:ui`, `python tools/run_release_checks.py`, and regenerate preview/site screenshots (`preview/*.png` and `node tools/capture_public_screenshots.cjs`).
