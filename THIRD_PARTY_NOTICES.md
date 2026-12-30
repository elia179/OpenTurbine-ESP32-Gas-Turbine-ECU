# Third-party notices

The recommended Windows setup package bundles Espressif's official standalone
`esptool.exe`, version 5.3.0 (commit `c94e362`). Its complete GPL license is
included in the package as `tools/esptool-LICENSE`.

- Project: Espressif esptool
- Source: https://github.com/espressif/esptool/tree/v5.3.0
- License: GPL-2.0-or-later
- Binary archive: `esptool-v5.3.0-windows-amd64.zip`, pinned by SHA-256 in
  `.github/workflows/release.yml`.

The corresponding source and license terms are available at the source link.
OpenTurbine itself is licensed under the MIT License in `LICENSE`.

## Browser installer

The website serves Espressif's `esptool-js` 0.8.1 bundle unchanged from
`site/assets/vendor/esptool-js/`. It contains pako, atob-lite and Espressif's
flasher stubs.

- Source: https://github.com/espressif/esptool-js/tree/v0.8.1 (Apache-2.0, see `LICENSE` beside the bundle)
- pako: https://github.com/nodeca/pako (MIT and Zlib)
- atob-lite: https://github.com/hughsk/atob-lite (MIT)
- esp-flasher-stub: https://github.com/espressif/esp-flasher-stub (Apache-2.0 or MIT)

`site/assets/vendor/littlefs/littlefs-image.wasm` is littlefs 2.11, built by
`tools/littlefs_wasm/build.sh`. It keeps the saved setup during an update.

- Source: https://github.com/littlefs-project/littlefs (BSD-3-Clause, see `LICENSE.md` beside the file)

## Generated MAVLink bindings

`libraries/OpenTurbineMavlink/src/protocol/` and `protocol/openturbine.py` are
produced by pymavlink 2.4.50. Generated output is distributed under the MAVLink
MIT generated-code exception; see `libraries/OpenTurbineMavlink/GENERATED-LICENSE.txt`.
The generator is a development dependency and is not linked into the firmware.
`protocol/generation.json` records the input hashes.

The generated-code license is reproduced here so binary distributions retain it:

Copyright (C) the ArduPilot project
http://ardupilot.org/

Permission is hereby granted, free of charge, to any person obtaining a copy
of the generated software (the "Generated Software"), to deal
in the Generated Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Generated Software, and to permit persons to whom the Generated
Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Generated Software.

THE GENERATED SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.  IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE GENERATED SOFTWARE OR THE USE OR OTHER DEALINGS
IN THE GENERATED SOFTWARE.
