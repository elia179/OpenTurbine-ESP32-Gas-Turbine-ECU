---
layout: document
title: Install from your browser
description: Install OpenTurbine on a Classic ESP32 or ESP32-S3 board from Chrome, Edge or Firefox on Windows, macOS or Linux. No program to download.
lede: Connect the board with USB and install OpenTurbine from this page. There is no program to download.
permalink: /install/
---

{% include safety-note.html %}

<div class="installer" id="installer" data-package="{{ '/install/package/' | relative_url }}" data-library="{{ '/assets/vendor/esptool-js/esptool-js-0.8.1.js' | relative_url }}">
<noscript><p>The installer needs JavaScript. You can also use the <a href="{{ '/get-started/' | relative_url }}#install-with-the-windows-setup-tool">Windows Setup Tool</a>.</p></noscript>
<p class="installer-version" data-version hidden></p>
<div data-screen="unsupported" hidden>
<h2>This browser cannot reach USB boards</h2>
<p>Open this page on a Windows, macOS or Linux computer in a current version of <strong>Chrome</strong>, <strong>Edge</strong>, <strong>Opera</strong> or <strong>Firefox</strong> (151 or newer). Safari, iPhone and iPad cannot connect to USB boards.</p>
</div>
<div data-screen="start">
<h2>1. Connect the board</h2>
<ol>
<li>Disconnect pumps, starter, igniter, valves, servos and relays. Outputs can switch briefly during the installation.</li>
<li>Connect the board to this computer with a USB <strong>data</strong> cable.</li>
<li>Select <strong>Find my board</strong> and choose the board in the browser's list. Firefox first asks whether this site may use serial ports. Nothing is erased yet.</li>
</ol>
<div class="installer-actions"><button class="button" type="button" data-connect disabled>Find my board</button><button class="button secondary" type="button" data-connect-any disabled>Show every serial port</button></div>
<p class="quiet">The list often shows the USB chip, such as CP2102, CH340 or USB JTAG/serial, and not the word ESP32. If it is empty, see <a href="{{ '/troubleshooting/' | relative_url }}#board-does-not-appear-as-a-com-port">board-detection help</a>.</p>
</div>
<div data-screen="choose" hidden>
<h2 tabindex="-1">2. Which board is this?</h2>
<p><strong data-found></strong> Nothing is erased yet.</p>
<fieldset class="installer-boards"><legend class="sr-only">Board</legend><div data-boards></div></fieldset>
<p class="installer-warning"><strong>Everything on this board will be erased:</strong> settings, calibration, logs, the Wi-Fi password and any PCB profile. To keep your setup, <a href="{{ '/get-started/' | relative_url }}#update-a-board-that-already-runs-openturbine">update the board instead</a>.</p>
<label class="installer-confirm"><input type="checkbox" data-confirm> <span>Erase everything on this board and install OpenTurbine</span></label>
<div class="installer-actions"><button class="button" type="button" data-install disabled>Erase and install</button><button class="button secondary" type="button" data-cancel>Cancel</button></div>
</div>
<div data-screen="working" hidden>
<h2 tabindex="-1" data-work-title>Working</h2>
<p data-work-text></p>
<progress max="100" data-progress aria-label="Installation progress"></progress>
</div>
<div data-screen="done" hidden>
<h2 tabindex="-1">OpenTurbine is installed</h2>
<p data-done-text></p>
<ol>
<li>Join the board's Wi-Fi with your computer or phone. The name is <strong data-wifi-name>OpenTurbine</strong> and there is no password yet. A message about no internet is normal.</li>
<li>Open <a href="http://192.168.4.1">http://192.168.4.1</a>.</li>
<li>Set the engine name and a Wi-Fi password on the System page.</li>
</ol>
<p>If the Wi-Fi does not appear within a minute, press the board's RESET button once.</p>
<div class="installer-actions"><a class="button" href="{{ '/guided-builds/' | relative_url }}">Set up the ECU step by step</a><button class="button secondary" type="button" data-again>Install another board</button></div>
</div>
<div data-screen="error" hidden>
<h2 tabindex="-1" data-error-title></h2>
<p data-error-text></p>
<div class="installer-actions"><button class="button" type="button" data-retry>Try again</button></div>
</div>
<p class="sr-only" role="status" aria-live="polite" data-status></p>
<details class="installer-log" data-log-box hidden><summary>Technical details</summary><pre data-log tabindex="0"></pre></details>
</div>

## What you need

- A Classic ESP32 board with at least 4 MB flash, or an ESP32-S3 DevKitC-1-compatible board with at least 8 MB flash.
- A Windows, macOS or Linux computer with a current version of Chrome, Edge, Opera or Firefox (151 or newer), and an internet connection until the installation has finished.
- A USB data cable. A charge-only cable can power the board but cannot install anything.

On Linux, your user may need permission to use serial ports. If the board is listed but cannot be opened, add your user to the `dialout` group (`uucp` on Arch), then sign out and in again.

## What the installer does

The page checks every file against the published release before it erases the board, writes the files over USB and then has the board confirm what was written. The files are the same as in the [official release]({{ site.data.project.releases_url }}/latest). Nothing is read from your board or sent anywhere.

It has been tested on Windows with Edge, on a Classic ESP32 and an ESP32-S3. Other browsers, macOS and Linux have not had a full installation test yet. If it does not work with your browser or board, please [tell us]({{ site.data.project.repository_url }}/issues/new?template=setup_help.yml) and include the technical details from the page.

## When to use something else

- **To keep your setup:** [update the board]({{ '/get-started/' | relative_url }}#update-a-board-that-already-runs-openturbine). This page always erases it.
- **For a PCB with its own `.otpcb.json` profile:** use the [Windows Setup Tool]({{ '/get-started/' | relative_url }}#install-with-the-windows-setup-tool). This page includes the official OpenTurbine PCB profiles only.

<p class="document-nav"><a href="{{ '/guided-builds/basic/' | relative_url }}">Begin Build 1</a><a href="{{ '/hardware/' | relative_url }}">Hardware requirements</a><a href="{{ '/troubleshooting/' | relative_url }}">Troubleshooting</a></p>

<script type="module" src="{{ '/assets/js/installer.js' | relative_url }}?v={{ site.time | date: '%s' }}"></script>
