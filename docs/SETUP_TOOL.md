# OpenTurbine Setup Tool

Release packages must contain firmware and web assets built from the same commit
and must report the packaged version/target/build during post-install verification.

Setup Tool 0.9.0 uses package schema 5. It offers Classic ESP32, generic S3, and a separate S3 N8R2 image for 2 MB Quad PSRAM. OpenTurbine PCB v1.0 selects the N8R2 image. OpenTurbine PCB V2 selects the generic S3 image for 8 MB flash. Use the profile that matches the PCB revision.

Wi-Fi updates ask for the initial connection once, then check both restarts automatically. If a long Wi-Fi interruption expires the dashboard transfer, the tool rechecks that the engine is safe and restarts the complete dashboard set once. It does not resend firmware; a second failure or a safety rejection stops the update.
Verification reports identity and per-file progress, retries transient reads and
offers verification-only retry after uploads have finished. USB setup reports the
current port and elapsed activity, rechecks the chip before erase, and distinguishes
checking, erasing, writing and verification. The tool
must never claim success on an identity or asset-content mismatch.

The Windows setup tool provides
two deliberately distinct paths: **Clean install
/ reinstall** erases a blank or previously used board over USB, while **Update
and keep my setup** updates an existing OpenTurbine board over Wi-Fi without a
factory reset. Users download only:

```text
OpenTurbineSetupTool.exe
```

The repository root [`README.md`](../README.md) is a short gateway; the detailed
user installation and operating guide is [`USER_GUIDE.md`](USER_GUIDE.md).
Focused browser and SmartScreen troubleshooting is
in [`WINDOWS_FLASHER_INSTALL.md`](WINDOWS_FLASHER_INSTALL.md). The rest of this
file is for setup-tool developers and release packagers.

The setup tool does not redistribute or silently install USB-serial drivers.
If Windows cannot see the board, it identifies the likely bridge family and
opens the official Silicon Labs or WCH download page. The user installs the
vendor package, reconnects the board, and retries detection. ESP32-S3 native USB
normally needs no separate driver.

On launch, the app looks for a local `OpenTurbine_Recommended.zip` next to the
EXE first. If it is not there, it downloads this release asset:

```text
https://github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU/releases/latest/download/OpenTurbine_Recommended.zip
```

Publish `OpenTurbine_Recommended.zip.sha256` beside it so the tool can verify
the download. After publishing, the release workflow follows the public default URLs, verifies the downloaded ZIP and EXE against their checksums, and checks the package version, source commit, and three board targets. The browser installer offers this release and the last release of the two series before it (`choose` in `tools/prepare_web_installer.py`). Branch and pull request CI remains separate from the release-tag gate.

## Firmware Support

Current firmware exposes:

```http
GET /api/device_info
```

This endpoint reports the board target (`esp32dev` or `esp32s3dev`), chip name,
firmware version, current state, whether outputs are active, and whether OTA is
currently allowed. The setup tool uses it during Wi-Fi updates when a package
contains both ESP32 and ESP32-S3 firmware.

## Build The Recommended Package

Run the complete release gate first. It assembles split web sources, compresses
the web assets, runs browser, firmware, and package tests, builds all three
firmware targets and their LittleFS images, and checks memory and partition margins:

```bash
python tools/run_release_checks.py
```

The equivalent manual build steps begin with web-source assembly and then build
all three firmware targets and their LittleFS images:

```bash
python tools/build_web_sources.py
python -m pip install -r tools/requirements-web.txt
python tools/gzip_data.py
pio run -e esp32dev
pio run -e esp32dev -t buildfs
pio run -e esp32s3dev
pio run -e esp32s3dev -t buildfs
pio run -e esp32s3n8r2
pio run -e esp32s3n8r2 -t buildfs
```

Then create the release ZIP:

```bash
python tools/build_setup_package.py ^
  --esptool C:\path\to\esptool.exe
```

The script writes:

```text
dist/setup_tool/OpenTurbine_Recommended.zip
dist/setup_tool/OpenTurbine_Recommended.zip.sha256
```

## Release Checklist

Before packaging a release, also follow [`V2_MIGRATION.md`](V2_MIGRATION.md) and
verify a clean Development-board install, bundled official PCB profile install,
custom chip-matched profile install, and Wi-Fi update of an existing v2 ECU.

Attach these assets to the GitHub release:

```text
OpenTurbineSetupTool.exe
OpenTurbineSetupTool.exe.sha256
OpenTurbine_Recommended.zip
OpenTurbine_Recommended.zip.sha256
```

## Code Signing

Public Windows releases should be Authenticode-signed when a trusted signing
credential is available. An
unsigned or new low-reputation EXE can trigger Microsoft Defender SmartScreen,
browser download warnings, or Windows 11 Smart App Control. A signature does not
guarantee that Microsoft will immediately stop warning on a brand-new app, but it
gives Windows a verified publisher identity and lets reputation carry forward
across releases signed by the same publisher.

For a zero-budget open-source project, the preferred route to investigate is
[SignPath Foundation](https://signpath.org/), which offers free signing for
accepted open-source projects. Acceptance is not automatic. Its published
conditions include an OSI-approved license, a maintained and already released
project, public documentation, repository 2FA, a code-signing policy with named
roles, verifiable CI-built artifacts, and manual release approval. If accepted,
integrate SignPath into the release workflow and retain the existing rule that
publication stops unless the returned Authenticode signature verifies.

Use a production OV/EV code-signing certificate issued by a CA trusted by
Windows. For local signing from a PFX:

```powershell
$env:WINDOWS_SIGNING_CERT_PASSWORD = "pfx-password"
.\tools\sign_windows_setup_tool.ps1 `
  -ExePath .\dist\setup_tool\OpenTurbineSetupTool.exe `
  -CertificatePath C:\secure\OpenTurbineCodeSigning.pfx `
  -CertificatePassword $env:WINDOWS_SIGNING_CERT_PASSWORD
```

For a certificate already installed in the Windows certificate store, or on a
local hardware token exposed through the certificate store:

```powershell
.\tools\sign_windows_setup_tool.ps1 `
  -ExePath .\dist\setup_tool\OpenTurbineSetupTool.exe `
  -CertificateThumbprint "certificate-thumbprint"
```

Generate `OpenTurbineSetupTool.exe.sha256` only after signing:

```powershell
$hash = (Get-FileHash .\dist\setup_tool\OpenTurbineSetupTool.exe -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  OpenTurbineSetupTool.exe" | Set-Content -Encoding ascii .\dist\setup_tool\OpenTurbineSetupTool.exe.sha256
Get-AuthenticodeSignature .\dist\setup_tool\OpenTurbineSetupTool.exe
```

GitHub Actions can sign the setup tool automatically when these repository
secrets are configured:

```text
WINDOWS_SIGNING_CERT_BASE64   base64-encoded PFX file
WINDOWS_SIGNING_CERT_PASSWORD PFX password
```

Set the repository variable `WINDOWS_SIGNING_REQUIRED=true` to require signing before publication. Leave it unset or set it to `false` to allow a release without signing when neither secret is configured. Such a release does not include the Setup Tool, because Windows Smart App Control can block an unsigned one; the website then keeps linking to the tool of release 2.7.16 (`windows_download_url` in `site/_data/project.yml`). Point that link to the new release when a signed tool is published. A partial secret configuration fails before the build. The workflow summary and published release notes record the signing mode. When both secrets are configured, the workflow signs the EXE, verifies Authenticode, and then generates its SHA-256 checksum. Use the same order if signing with a cloud HSM or USB token.

References:

- Microsoft SmartScreen reputation for Windows app developers: https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation
- Microsoft Smart App Control overview: https://learn.microsoft.com/en-us/windows/apps/develop/smart-app-control/overview
- Microsoft SignTool reference: https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool
- SignPath Foundation free open-source signing: https://signpath.org/
- SignPath Foundation eligibility conditions: https://signpath.org/terms.html

The ZIP must contain:

```text
manifest.json
LICENSE
THIRD_PARTY_NOTICES.md
SBOM.spdx.json
tools/esptool.exe
tools/esptool-LICENSE
esp32dev/bootloader.bin
esp32dev/partitions.bin
esp32dev/boot_app0.bin
esp32dev/firmware.bin
esp32dev/littlefs.bin
esp32dev/web_assets/*.gz
esp32s3dev/bootloader.bin
esp32s3dev/partitions.bin
esp32s3dev/boot_app0.bin
esp32s3dev/firmware.bin
esp32s3dev/littlefs.bin
esp32s3dev/web_assets/*.gz
esp32s3n8r2/bootloader.bin
esp32s3n8r2/partitions.bin
esp32s3n8r2/boot_app0.bin
esp32s3n8r2/firmware.bin
esp32s3n8r2/littlefs.bin
esp32s3n8r2/web_assets/*.gz
```

The generated `manifest.json` must include `package_schema: 5`,
`setup_tool_version`, and `minimum_setup_tool_version`. The package schema
protects the flashing/layout contract. Schema 5 requires Setup Tool 0.8.0 or
newer so the N8R2 image cannot be confused with the generic S3 image. Later
packages remain compatible when their declared minimum is met.
`setup_tool_version` records which tool
source built the package; it is informational for modern packages rather than
an exact-match requirement.

On each normal launch, the tool downloads and verifies the current
`releases/latest` package. If GitHub is temporarily unavailable, it can use a
previously verified cached package from `%LOCALAPPDATA%\\OpenTurbine\\SetupTool`.
The cache is accepted only when its `.sha256` sidecar still matches the ZIP.
A ZIP deliberately placed beside the EXE is a local/offline override and
therefore stays pinned until it is replaced or removed. During USB detection,
Classic ESP32 boards that do not answer normally should be unplugged, then
plugged back in while holding BOOT; keep BOOT held through the retry until the
tool starts writing.

Recommended driver sources:

- CP210x: [Silicon Labs CP210x USB to UART Bridge VCP Drivers](https://www.silabs.com/software-and-tools/usb-to-uart-bridge-vcp-drivers?tab=downloads).
- CH340/CH341/CH343: [WCH CH341SER Windows USB serial driver](https://www.wch-ic.com/downloads/ch341ser_zip.html).

## Local Tryout

Before publishing a release, place a real `OpenTurbine_Recommended.zip` next to
`OpenTurbineSetupTool.exe` and double-click the EXE. The app will use the local
package first.

Setup and flash diagnostics are written under:

```text
%LOCALAPPDATA%\OpenTurbine\SetupTool\logs
```

For a remote test PC, `tools/setup_tool/collect_driver_diagnostics.ps1` can be
run manually to create a read-only diagnostics ZIP from PnPUtil, the serial-port
registry, and the tail of `%WINDIR%\INF\setupapi.dev.log`.

Use a blank or sacrificial board for the first USB install test. For Wi-Fi
updates, the tool backs up `ecu_config.json` into:

```text
Documents\OpenTurbine\Backups
```

Treat backups as private because they can contain the board Wi-Fi password.

The clean-PC USB driver hardware test checklist is
[`WINDOWS_USB_DRIVER_ACCEPTANCE.md`](WINDOWS_USB_DRIVER_ACCEPTANCE.md).
