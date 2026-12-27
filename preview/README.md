# OpenTurbine UI development preview 1

This branch contains the full project. Final Classic and S3 hardware checks are pending. The firmware string still reads 2.8.0. Identify this preview by its branch and commit.

## Run locally

Use Node.js 24. No npm install or ECU is needed for the simulator.

```sh
git clone --branch dev/ui-preview-1 https://github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU.git
cd OpenTurbine-ESP32-Gas-Turbine-ECU
node tools/ui_mock_server.mjs
```

Open [the dashboard](http://127.0.0.1:8765/). Keep the server on localhost and use sample data. Stop with Ctrl+C. Restarting resets simulated ECU data. Browser preferences may persist.

## Contribute

Create a topic branch with `git switch -c ui/my-change`. Without write access, fork the repo with **Copy the main branch only** unchecked and clone the preview branch from your fork instead. Push your topic branch and target **dev/ui-preview-1** in the original repo with your pull request.

- Shared styles, themes and dashboard logic live in `data_src/style.css`, `theme.js` and `app.js`.
- Edit Hardware, Sequence, Controllers, Safety and System in `data_src/pages/`. Safety shares the Controllers shell. The board and simulator route `/safety.html` to it.
- Edit Dashboard, Calibration, Tools and Log directly in their HTML files in `data_src/`. Shared loading code comes from `pages/boot.js` and `pages/boot.css`.
- After changing page sources run `python tools/build_web_sources.py` and reload the browser.

## Build and check

Use Python 3.13 and Node.js 24 at the repository root.

```sh
python -m pip install -r tools/requirements-web.txt
npm ci
npx playwright install chromium firefox webkit
python tools/gzip_data.py
node tools/ui_smoke_test.cjs
npm run audit:ui
```

Commit regenerated files in `data_src/` and `data/` with the source edits. Check phone and desktop layouts and keep the Classic filesystem budget in mind. For firmware install PlatformIO 6.1.19 and run `pio run -e esp32dev` or `pio run -e esp32s3dev`. See [CI](../.github/workflows/ci.yml) for full checks and dependencies.

## Screenshots

Desktop and phone examples use simulated readings. The default simulator profile may differ.

### Dashboard

![Dashboard desktop](index1440.png)

![Dashboard phone](index390.png)

### Hardware

![Hardware desktop](hardware1440.png)

![Hardware phone](hardware390.png)

### Calibration

![Calibration desktop](calibration1440.png)

![Calibration phone](calibration390.png)

### Controllers

![Controllers desktop](controllers1440.png)

![Controllers phone](controllers390.png)

### Safety

![Safety desktop](safety1440.png)

![Safety phone](safety390.png)

### Sequence

![Sequence desktop](sequence1440.png)

![Sequence phone](sequence390.png)

### Tools

![Tools desktop](tools1440.png)

![Tools phone](tools390.png)

### Log

![Log desktop](log1440.png)

![Log phone](log390.png)

### System

![System desktop](system1440.png)

![System phone](system390.png)
