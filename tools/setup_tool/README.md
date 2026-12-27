# OpenTurbine Setup Tool

Setup Tool 0.9.0 uses package schema 5 and offers Classic ESP32, generic S3,
and S3 N8R2 development-board images. OpenTurbine PCB v1.0 selects the N8R2
image automatically. OpenTurbine PCB V2 selects generic S3. Wi-Fi updates
preserve the reported memory variant and reject a package that lacks its image.

OpenTurbine 2.7.0 with Setup Tool 0.7.9 shows final reconnect/identity/file-verification progress, retries transient reads and offers verification-only retry after uploads finish. The real Classic keep-setup Wi-Fi update has passed with preserved configuration and byte-matched web assets. Both Classic and S3 have also passed the one-confirmation automatic reconnect flow. The assembled PCB remains a separate qualification item; see the [iteration record](../../docs/internal/MAVLINK_REPLACEMENT_PLAN.md).

Windows setup/update helper for OpenTurbine boards.

Version 0.9.0 uses the same dark style as the ECU pages. Every screen has the
same three parts: a title with the current step, one scrolling area, and a
fixed bar with the actions. Tab moves between the actions and Enter or Space
uses the chosen one. No action is chosen when a screen opens, so Enter alone can
never confirm an erase. Drawing is in `ui_paint.go`.

`ui_render_test.go` draws every screen at several window sizes and checks that
no action is cut off or covered. Set `OT_RENDER_DIR` to a folder to keep the
pictures for review.

Version 0.7.9 scales its custom layout, fonts and mouse hit testing with the
monitor DPI and follows Windows' suggested bounds on monitor changes. The Wi-Fi update asks for the initial connection once, then automatically waits
for the expected version, chip target, build identity and maintenance readiness
after each restart. It asks again only if those checks fail. Verification retry
has a distinct action label; completion lists
the version, board target and number of verified web files. The drawing model
follows [Microsoft's GDI mapping guidance](https://learn.microsoft.com/en-us/windows/win32/gdi/application-defined-mapping-modes).

The home screen separates **Clean install / reinstall** (USB, erases the entire
selected board) from **Update and keep my setup** (Wi-Fi, backs up and retains
the existing engine setup). Do not weaken this distinction in release builds.

The final erase button names the action explicitly. The flash-capacity response
must confirm the selected chip before erase, and erase/write commands are bound
to that chip family. A missing or changed chip stops the install before erase.

USB detection shows the current COM port, scan position and elapsed time. Clean
installation distinguishes file/capacity checks, erasing, and writing/verification.
Only unsupported esptool command spelling triggers the legacy compatibility retry;
a failed connection is not repeated unnecessarily. Errors retain the failed stage
and distinguish a busy port, boot mode and transfer/verification problems.

The tool does not redistribute or silently install serial drivers. If Windows
cannot see a board, the GUI identifies the likely USB bridge and opens the
official Silicon Labs or WCH download page for the user.

Build from this directory:

```powershell
python -X utf8 generate_icon.py
go test ./...
go run github.com/akavel/rsrc@v0.10.2 -ico OpenTurbineSetupTool.ico -manifest OpenTurbineSetupTool.manifest -o rsrc_windows_amd64.syso
go build -ldflags="-H windowsgui -s -w" -o OpenTurbineSetupTool.exe .
```

`rsrc_windows_amd64.syso` embeds the tracked `.ico` and manifest. Regenerate it
after changing either source file; CI also regenerates it before release builds.

See [Setup Tool release documentation](../../docs/SETUP_TOOL.md) for the
signing policy and repository configuration. Signed releases verify
Authenticode before generating the checksum.

The app downloads `OpenTurbine_Recommended.zip` from the latest GitHub release,
or uses a checksum-verified cached copy. A local
`OpenTurbine_Recommended.zip` placed next to the EXE remains the explicit
offline override. If a Classic ESP32 is not detected, unplug it, hold BOOT
while plugging it back in, and keep BOOT held through the retry until writing
starts.

Build the recommended ZIP from the repository root:

```powershell
python tools/build_setup_package.py `
  --esptool "$env:USERPROFILE\.platformio\penv\Scripts\esptool.exe"
```

The generated manifest includes `package_schema: 5`; the EXE and ZIP must come
from the same release family. The ZIP also includes OpenTurbine's license and
the bundled esptool third-party notice.

Release assets:

```text
OpenTurbineSetupTool.exe
OpenTurbineSetupTool.exe.sha256
OpenTurbine_Recommended.zip
OpenTurbine_Recommended.zip.sha256
OpenTurbine_PCB_v1.0.otpcb.json
OpenTurbine_PCB_v1.0.otpcb.json.sha256
```

Upload chunks require an explicit JSON `ok:true` acknowledgement. A successful
HTTP status alone does not confirm that data was accepted. Lost transport
responses retry only the exact offset; malformed/rejected acknowledgements
stop with an explanation. Engine backups always create a unique timestamped
directory, including when multiple snapshots are made in the same second.


The release pipeline launches the freshly built Windows EXE and checks its
initial window and message loop before publishing. This invokes no install or
update action. After publication it follows the public download URLs and
checks the released ZIP, EXE, and firmware manifest. Managed Windows signing
policies can reject unsigned builds. Set `WINDOWS_SIGNING_REQUIRED=true` in
GitHub to require signing before publication.
