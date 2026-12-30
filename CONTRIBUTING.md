# Contributing to OpenTurbine

You can change and test the whole web interface without an ECU. The simulator serves the real pages with sample data.

## Try the interface

Use Node.js 24. The simulator needs no installed packages.

```sh
git clone https://github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU.git
cd OpenTurbine-ESP32-Gas-Turbine-ECU
node tools/ui_mock_server.mjs
```

Open [http://127.0.0.1:8765/](http://127.0.0.1:8765/) and stop with Ctrl+C. Restarting resets the simulated ECU. Browser preferences may persist.

## Where the interface lives

| What | Edit |
| --- | --- |
| Colours, shared layout, themes, dashboard logic | `data_src/style.css`, `theme.js`, `app.js`, `ui_dialog.js` |
| Dashboard, Calibration, Tools, Log | their HTML files in `data_src/` |
| Hardware, Sequence, Controllers, Safety, System | `data_src/pages/` (Safety shares the Controllers page) |
| Windows Setup Tool | `tools/setup_tool/` ([guide](tools/setup_tool/README.md)) |

After changing anything in `data_src/pages/`, run `python tools/build_web_sources.py` and reload the browser. Do not edit the generated `hardware.html`, `sequence.html`, `controllers.html`, `config.html` or `system.html` directly.

The pages must work on a phone and a computer, in dark and light appearance, and without an internet connection. All twelve compressed files together must stay within the Classic ESP32 storage budget. The release checks enforce it.

## Build and check

Use Python 3.13 and Node.js 24 from the repository root.

```sh
python -m pip install -r tools/requirements-web.txt
npm ci
npx playwright install chromium firefox webkit
python tools/gzip_data.py
node tools/ui_smoke_test.cjs
npm run audit:ui
```

Commit the regenerated files in `data_src/` and `data/` together with your source edits.

For firmware, install PlatformIO 6.1.19 and run `pio run -e esp32dev`, `pio run -e esp32s3dev` or `pio run -e esp32s3n8r2`. `python tools/run_release_checks.py` runs everything. On a pull request, GitHub runs the same checks as parallel jobs, and **Required safety gate** turns green when all of them pass. [Developer documentation](docs/README.md) describes the release steps.

## Send a change

1. Create a topic branch, for example `git switch -c ui/my-change`. Fork the repository first if you have no write access.
2. Keep one topic per pull request and describe what the user will notice.
3. Say which checks you ran, and whether the change was tried on a real board. Changes to control, protection or outputs need a bench test before release.

Questions about wiring or a particular engine belong in [Discussions](https://github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU/discussions).
