---
layout: document
title: Install OpenTurbine
description: Install OpenTurbine on a supported ESP32 board from your browser or with the Windows Setup Tool, then connect to its Wi-Fi dashboard.
lede: Install from your browser over USB, then open the dashboard over the board's Wi-Fi. No programming tools are needed.
---

{% include safety-note.html %}

Does your board already run OpenTurbine? [Update it](#update-a-board-that-already-runs-openturbine) to keep your setup. A new installation erases the board.

After installation, choose a level in [Guided Builds]({{ '/guided-builds/' | relative_url }}) to connect and configure one item at a time. Start with the basic level if electronics or the Hardware page is new to you.

## 1. Prepare the board

You need:

- A Classic ESP32 board with at least 4 MB flash, or an ESP32-S3 DevKitC-1-compatible board with at least 8 MB flash. The universal S3 image runs on 8 MB and 16 MB modules and does not require PSRAM.
- A Windows, macOS or Linux computer with a current version of Chrome, Edge, Opera or Firefox (151 or newer).
- A USB **data cable**. A charge-only cable can power the board but cannot install firmware.

Keep fuel, ignition energy, starter power and actuator/load power physically disconnected during installation.

## 2. Install from your browser

<div class="cta-row"><a class="button" href="{{ '/install/' | relative_url }}">Open the browser installer</a></div>

Connect the board, choose it in the browser's list and choose what kind of board it is. The installer checks the files, writes them and has the board confirm what was written. If the board already runs OpenTurbine, the page offers to keep your setup.

For a PCB with its own `.otpcb.json` profile, choose **My own PCB** and select the file. The page checks the profile before anything is erased.

The newest version is chosen for you. An older one is available from the **Version** list.

<p class="expected"><strong>Expected:</strong> the page says <strong>OpenTurbine is installed</strong>.</p>

<p class="inline-help">Board not in the list? <a href="{{ '/troubleshooting/#board-does-not-appear-as-a-com-port' | relative_url }}">Use board-detection help.</a> Installation failed? <a href="{{ '/troubleshooting/#flashing-fails' | relative_url }}">Open flashing help.</a></p>

## 3. Open the dashboard

Join the Wi-Fi network created by the board. It is called `OpenTurbine` on a development board, `openturbine-s3-20261125` on OpenTurbine PCB V2 and `openturbine-s3-20261102` on PCB v1.0. Remain connected even if Windows says the network has no internet, and open [`http://192.168.4.1`](http://192.168.4.1) in a browser.

<p class="expected"><strong>Expected:</strong> the OpenTurbine dashboard loads and shows the ECU state.</p>

<p class="inline-help">Wi-Fi missing or dashboard not loading? See <a href="{{ '/troubleshooting/#openturbine-wi-fi-is-missing' | relative_url }}">Wi-Fi help</a> or <a href="{{ '/troubleshooting/#dashboard-does-not-open' | relative_url }}">dashboard help</a>.</p>

## 4. Continue with your own hardware

OpenTurbine does not require one fixed engine layout. Describe only the sensors and actuators your system actually has, then configure and test them in this order:

**Hardware → check/calibrate inputs → test outputs → Controllers & protection → Sequence → dry checks → backup**

Return to Hardware for each device you add. Calibration and Tools are used as needed; you do not finish the ECU by visiting each tab once. Set the engine name and Wi-Fi password on System early, then use its backup controls at each completed milestone.

Start with [Build 1: configure a basic turbojet]({{ '/guided-builds/basic/' | relative_url }}) for wiring, configured cards and checks in order. The [complete User Guide]({{ '/user-guide/' | relative_url }}) is the detailed reference; the [single-shaft overview]({{ '/example-system/' | relative_url }}) shows the overall relationships.

Do not connect fuel or ignition energy until the independent stop and every configured shutdown path have been dry-tested.

## Install with the Windows Setup Tool

Use this Windows program for guided USB driver help, or if you prefer a program to a web page.

1. [Download `OpenTurbineSetupTool.exe` for Windows]({{ site.data.project.windows_download_url }}). This is the tool from release 2.7.16. It downloads the newest OpenTurbine by itself.
2. Open it while the computer is connected to the internet. If Windows displays a warning, see [Windows blocks the Setup Tool]({{ '/troubleshooting/' | relative_url }}#windows-blocks-the-setup-tool). Do not disable Windows protection.
3. Connect the board and choose **Clean install / reinstall**. This erases the selected board.
4. Select the board and its development-board or PCB profile, then confirm the erase. Keep USB connected until the tool finishes.

If a USB driver is missing, the tool opens the matching official CP210x/WCH vendor download page. Install the driver, reconnect the board and choose **Try Again**. If a COM port is busy, close serial monitors.

## Update a board that already runs OpenTurbine

These ways keep your setup. The engine must be in STANDBY, with fuel and ignition isolated.

- **With a USB cable:** open the [browser installer]({{ '/install/' | relative_url }}), find the board and choose **Update and keep my setup**. The page saves a copy of your setup to your Downloads folder first.
- **Over Wi-Fi, also with a phone:** [update from the ECU's own System page]({{ '/troubleshooting/' | relative_url }}#update-in-the-browser-without-the-setup-tool).
- **With the Windows Setup Tool:** choose **Update and keep my setup**. The tool saves a complete engine-file backup first. Switch to the ECU Wi-Fi when it asks. It handles both restarts and checks the installed files. If Windows leaves that network, reconnect when prompted. Keep ECU power connected throughout.

<p class="expected"><strong>Expected:</strong> System shows the new version, and your hardware and settings are still there.</p>

<p class="document-nav"><a href="{{ '/guided-builds/basic/' | relative_url }}">Begin Build 1</a><a href="{{ '/user-guide/' | relative_url }}">Open the User Guide</a><a href="{{ '/hardware/' | relative_url }}">Hardware requirements</a><a href="{{ '/troubleshooting/' | relative_url }}">Troubleshooting</a></p>
