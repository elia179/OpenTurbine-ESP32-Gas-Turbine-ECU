---
layout: default
title: Install from your browser
description: Install or update OpenTurbine on a Classic ESP32 or ESP32-S3 board from Chrome, Edge or Firefox on Windows, macOS or Linux. No program to download.
permalink: /install/
---
<link rel="stylesheet" href="{{ '/assets/css/installer.css' | relative_url }}?v={{ site.time | date: '%s' }}">
<div class="shell installer-page document">
<header class="installer-header">
<h1>Install or update OpenTurbine</h1>
<p class="lede">Connect the board with USB. This page does the rest.</p>
</header>

<section class="installer" id="installer" aria-label="Installer" data-state="start" data-package="{{ '/install/package/' | relative_url }}" data-library="{{ '/assets/vendor/esptool-js/esptool-js-0.8.1.js' | relative_url }}" data-littlefs="{{ '/assets/vendor/littlefs/littlefs-image.wasm' | relative_url }}">
<div class="installer-top">
<ol class="installer-steps" data-steps aria-label="Steps"><li aria-current="step"><span>Connect</span></li><li><span>Choose</span></li><li><span>Install</span></li><li><span>Done</span></li></ol>
<label class="installer-version" data-version-box hidden><span>Version</span> <select data-version></select></label>
</div>
<p class="installer-older" data-older hidden></p>
<noscript><p>The installer needs JavaScript. You can also use the <a href="{{ '/get-started/' | relative_url }}#install-with-the-windows-setup-tool">Windows Setup Tool</a>.</p></noscript>

<div class="installer-screen" data-screen="unsupported" hidden>
<h2>Open this page on a computer</h2>
<p>This browser cannot reach USB boards. Use a Windows, macOS or Linux computer with a current version of <strong>Chrome</strong>, <strong>Edge</strong>, <strong>Opera</strong> or <strong>Firefox</strong> (151 or newer). Safari, phones and tablets cannot connect to USB boards.</p>
<p>Does your board already run OpenTurbine? You can also <a href="{{ '/troubleshooting/' | relative_url }}#update-in-the-browser-without-the-setup-tool">update it over its own Wi-Fi</a>.</p>
</div>

<div class="installer-screen" data-screen="start">
<h2 tabindex="-1">Connect your board</h2>
<ol class="installer-todo">
<li><strong>Unplug everything it controls:</strong> pumps, starter, igniter, valves, servos and relays. Outputs can switch briefly.</li>
<li><strong>Connect the board to this computer</strong> with a USB data cable.</li>
<li><strong>Select the button</strong> and choose the board in the browser's list. Nothing is changed yet.</li>
</ol>
<div class="installer-actions"><button class="button" type="button" data-connect disabled>Find my board</button></div>
<p class="installer-hint">The list often names the USB chip, such as CP2102, CH340 or USB JTAG, and not the word ESP32.</p>
<details class="installer-missing" data-missing><summary>Board not in the list?</summary>
<ol>
<li>Try another USB cable and another USB port. Many cables only charge. On an ESP32-S3 board with two sockets, use the one marked <strong>USB</strong>: it needs no driver.</li>
<li><span data-os="windows mac"><strong>Install the driver for the board's USB chip.</strong> Classic ESP32 boards mostly have a CP2102 or a CH340, ESP32-S3 boards a CP2102 or a CH343. The name is printed on the small chip near the USB socket.</span> <span data-os="windows">Device Manager may also show it under <strong>Other devices</strong>. Without its driver, the browser cannot see the board, so this page cannot tell you which one it is.</span> <span data-os="windows mac"><strong>Not sure?</strong> Install both drivers for your board type. An extra driver does no harm.</span>
<ul class="installer-drivers" data-os="windows mac">
<li><a href="https://www.silabs.com/software-and-tools/usb-to-uart-bridge-vcp-drivers?tab=downloads" target="_blank" rel="noopener">CP210x driver</a><span>CP2102, CP2104. From Silicon Labs.</span><span data-os="windows">Extract the ZIP, right-click <code>silabser.inf</code> and select <strong>Install</strong>.</span></li>
<li data-os="windows"><a href="https://www.wch-ic.com/downloads/CH341SER_EXE.html" target="_blank" rel="noopener">CH340 driver</a><span>CH340, CH341. From WCH, for Windows.</span></li>
<li data-os="windows"><a href="https://www.wch-ic.com/downloads/CH343SER_EXE.html" target="_blank" rel="noopener">CH343 driver</a><span>CH343, CH9102. From WCH, for Windows.</span></li>
<li data-os="mac"><a href="https://www.wch-ic.com/downloads/CH34XSER_MAC_ZIP.html" target="_blank" rel="noopener">CH34x driver for Mac</a><span>CH340, CH341, CH343, CH9102. From WCH.</span></li>
<li><a href="https://ftdichip.com/drivers/vcp-drivers/" target="_blank" rel="noopener">FTDI driver</a><span>FT232, FT231. From FTDI.</span></li>
</ul>
<span data-os="linux">Linux has these drivers already, but your user may need <a href="#linux-serial">permission to use serial ports</a>.</span></li>
<li>Unplug the board, connect it again and select <strong>Find my board</strong>.</li>
</ol>
<p>Still missing? <button class="installer-link" type="button" data-connect-any disabled>Show every serial port</button></p>
</details>
</div>

<div class="installer-screen" data-screen="choose" hidden>
<div class="installer-found"><p><strong data-board-name></strong><span data-board-text></span></p></div>
<h2 tabindex="-1" data-choose-title>What would you like to do?</h2>
<fieldset class="installer-ways" data-ways><legend class="sr-only">Update or start fresh</legend>
<label class="installer-option" data-update-card><input type="radio" name="way" value="update"><span><strong><span data-update-title></span><em>Recommended</em></strong><small data-update-text></small><small data-update-copy>A copy of your setup is saved to your Downloads folder first. It includes the Wi-Fi password.</small></span></label>
<label class="installer-option"><input type="radio" name="way" value="fresh"><span><strong>Start fresh</strong><small data-fresh-text></small></span></label>
</fieldset>
<div data-fresh>
<fieldset class="installer-boards"><legend>Choose your board</legend><div class="installer-options" data-boards></div></fieldset>
<div class="installer-own" data-own hidden>
<label for="own-profile">PCB profile file</label>
<input id="own-profile" type="file" accept=".json,application/json" data-own-file>
<p data-own-result role="status"></p>
</div>
<label class="installer-confirm"><input type="checkbox" data-confirm><span><strong>Erase everything on this board</strong><small>This removes any settings, calibration, logs, Wi-Fi password and PCB profile.</small><small data-fresh-copy>A copy of your setup is saved to your Downloads folder first.</small></span></label>
</div>
<div class="installer-actions"><button class="button" type="button" data-update hidden>Update the board</button><button class="button" type="button" data-install disabled>Erase and install</button><button class="button secondary" type="button" data-cancel>Cancel</button></div>
</div>

<div class="installer-screen installer-working" data-screen="working" hidden>
<div class="installer-ring is-waiting" data-ring role="progressbar" aria-label="Progress" aria-valuemin="0" aria-valuemax="100"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="52"/><circle cx="60" cy="60" r="52" pathLength="100"/></svg><strong data-percent></strong></div>
<div>
<h2 tabindex="-1" data-work-title>Working</h2>
<p data-work-text></p>
<ol class="installer-stages" data-stages></ol>
</div>
</div>

<div class="installer-screen installer-done" data-screen="done" hidden>
<div class="installer-result">
<div class="installer-ring is-complete" aria-hidden="true"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="52"/><circle cx="60" cy="60" r="52" pathLength="100"/></svg><svg class="installer-tick" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>
<div>
<h2 tabindex="-1" data-done-title>OpenTurbine is installed</h2>
<p data-done-text></p>
</div>
</div>
<div class="installer-wifi"><span>Join this Wi-Fi</span><strong data-wifi-name>OpenTurbine</strong><small><span data-wifi-lock></span> A message about no internet is normal.</small></div>
<ol class="installer-todo">
<li>Join the board's Wi-Fi with this computer or your phone.</li>
<li>Open <a href="http://192.168.4.1">http://192.168.4.1</a>.</li>
<li data-only="fresh">On the System page, set the engine name and a Wi-Fi password.</li>
<li data-only="update" hidden>Check your setup, then test the inputs, outputs and stop in Tools before you run the engine.</li>
</ol>
<p class="installer-hint">No Wi-Fi after a minute? Press the board's RESET button once.</p>
<div class="installer-actions"><a class="button" data-only="fresh" href="{{ '/guided-builds/' | relative_url }}">Set up the ECU step by step</a><a class="button" data-only="update" hidden href="http://192.168.4.1">Open the dashboard</a><button class="button secondary" type="button" data-again>Another board</button></div>
</div>

<div class="installer-screen" data-screen="error" hidden>
<h2 tabindex="-1" data-error-title></h2>
<p data-error-text></p>
<div class="installer-actions"><button class="button" type="button" data-retry>Try again</button><a class="button secondary" href="{{ '/troubleshooting/' | relative_url }}#flashing-fails">Get help</a></div>
</div>

<p class="sr-only" role="status" aria-live="polite" data-status></p>
<details class="installer-log" data-log-box hidden><summary>Technical details</summary><pre data-log tabindex="0"></pre></details>
</section>

<p class="installer-safety"><strong>Before you run an engine:</strong> check every input, output, limit and stop in Tools with fuel and ignition disconnected. See the <a href="{{ '/safety/' | relative_url }}">safety guide</a>.</p>

<section class="installer-help" aria-label="Help">
<h2>Good to know</h2>
<details><summary>What do I need?</summary>
<ul>
<li>A Classic ESP32 board with at least 4 MB flash, or an ESP32-S3 DevKitC-1-compatible board with at least 8 MB flash.</li>
<li>A Windows, macOS or Linux computer with a current version of Chrome, Edge, Opera or Firefox (151 or newer).</li>
<li>An internet connection until the installation has finished.</li>
<li>A USB data cable. A charge-only cable powers the board but cannot install anything.</li>
</ul>
</details>
<details><summary>My board is not in the list</summary>
<p>Open <strong>Board not in the list?</strong> under the <strong>Find my board</strong> button. It has the cable checks and the official USB drivers.</p>
<p id="linux-serial">On Linux, your user may need permission to use serial ports. Add your user to the <code>dialout</code> group (<code>uucp</code> on Arch), then sign out and in again.</p>
</details>
<details><summary>What happens to my setup during an update?</summary>
<p>The page reads the setup from the board, saves a copy to your Downloads folder and writes the new version with your setup already in place. The PCB profile is not touched. If the update is interrupted, keep the page open and select <strong>Try again</strong>.</p>
<p>The copy can be restored later on the ECU's System page, under <strong>Backup and restore</strong>. It contains your Wi-Fi password, so look at it before you share it.</p>
</details>
<details><summary>Can I install an older version?</summary>
<p>Yes. Choose it from the <strong>Version</strong> list before you install. The newest version has the latest fixes, so use an older one only if you have a reason.</p>
<p>Going back to an older version means starting fresh, because it may not understand the setup of a newer one. The page saves a copy of your setup to your Downloads folder first, so you can restore it if you return to the newer version.</p>
</details>
<details><summary>Is my data sent anywhere?</summary>
<p>No. The page downloads the files of the <a href="{{ site.data.project.releases_url }}/latest">official release</a> and checks them. What it reads from your board stays in your browser.</p>
</details>
<details><summary>Where has it been tested?</summary>
<p>On Windows with Edge, on a Classic ESP32 and an ESP32-S3: new installations, updates that keep the setup, interrupted updates and going back to an older version. The boards had no engine or loads connected. Other browsers, macOS and Linux have not had a full installation test yet. If it does not work for you, please <a href="{{ site.data.project.repository_url }}/issues/new?template=setup_help.yml">tell us</a> and include the technical details from the page.</p>
</details>
<details><summary>Other ways to install or update</summary>
<ul>
<li><a href="{{ '/troubleshooting/' | relative_url }}#update-in-the-browser-without-the-setup-tool">Update over Wi-Fi</a> from the ECU's own System page, also with a phone.</li>
<li><a href="{{ '/get-started/' | relative_url }}#install-with-the-windows-setup-tool">Windows Setup Tool</a>, a program for Windows.</li>
</ul>
</details>
</section>
</div>
<script type="module" src="{{ '/assets/js/installer.js' | relative_url }}?v={{ site.time | date: '%s' }}"></script>
