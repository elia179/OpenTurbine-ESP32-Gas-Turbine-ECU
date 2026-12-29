---
layout: document
title: OpenTurbine user guide and reference
description: A source-matched, step-by-step guide to building, wiring, configuring, calibrating, dry-testing and operating an OpenTurbine ESP32 turbine ECU.
lede: Follow the complete setup workflow, or jump directly to a wiring, controller, calibration or sequence reference.
---

{% include safety-note.html %}

For wiring diagrams and configured-card examples, follow [Guided Builds]({{ '/guided-builds/' | relative_url }}). Use this page for the full setup procedure and field reference.

Use the manuals and limits for your actual turbine, sensors and drivers. Have a competent person inspect the wiring before any fuel or ignition test.

Keep fuel disconnected, ignition energy disabled, starter/load power isolated, and the turbine unable to move throughout setup, calibration and dry testing. Use low-energy bench loads only where the specific exercise calls for them. A browser STOP button is not an emergency stop.

<details class="guide-contents" id="guide-contents" markdown="1"><summary>Full setup order</summary>

1. [Words used in this guide](#part-1-words-used-in-this-guide)
2. [What you need](#part-2-what-you-need)
3. [How the system is connected](#part-3-how-the-system-is-connected)
4. [Install OpenTurbine and connect](#part-4-install-openturbine-and-connect)
5. [Wire the ECU power and emergency stop](#part-5-wire-the-ecu-power-and-emergency-stop)
6. [Wire inputs and sensors](#part-6-wire-inputs-and-sensors)
7. [Wire outputs and actuators](#part-7-wire-outputs-and-actuators)
8. [Describe the hardware in the dashboard](#part-8-describe-the-hardware-in-the-dashboard)
9. [Understand controllers and safety functions](#part-9-understand-controllers-and-safety-functions)
10. [Calibrate inputs and outputs](#part-10-calibrate-inputs-and-outputs)
11. [Configure Controllers and System](#part-11-configure-controllers-and-system)
12. [Build startup and shutdown sequences](#part-12-build-startup-and-shutdown-sequences)
13. [Use custom controllers](#part-13-use-custom-controllers)
14. [Dry-test the complete ECU](#part-14-dry-test-the-complete-ecu)
15. [Prepare for a first fueled test](#part-15-prepare-for-a-first-fueled-test)
16. [Operate, back up, update and diagnose](#part-16-operate-back-up-update-and-diagnose)

</details>

## Part 1: Words used in this guide

You only need these basic ideas to begin:

- **ECU** means electronic control unit. Here it is the ESP32 board running OpenTurbine.
- **GPIO** means a numbered electrical pin on the ESP32. The Hardware page only offers pins valid for the selected board.
- **Input** is information entering the ECU: temperature, RPM, pressure, a switch, or a throttle command.
- **Output** is a low-power command leaving the ECU. It tells a separate driver, relay, ESC or servo what to do.
- **Sensor** measures something. Its raw electrical signal often needs a converter or conditioner before the ESP32 can read it.
- **Actuator** does something physical: a pump, starter, valve, igniter, fan or servo.
- **Driver** has two meanings in this guide. An electrical output driver carries load current; a USB driver lets Windows communicate with the ESP32.
- **N1** is the gas-generator/core shaft speed. **N2** is a separate free power-turbine/output shaft speed where fitted.
- **TOT/EGT** is turbine-outlet/exhaust gas temperature. **TIT** is turbine-inlet temperature. Use the measurement and limit specified by the engine documentation.
- **ADC** converts a safe analog voltage into a number. The ESP32 ADC pin must never receive more than its permitted voltage.
- **PWM** is rapid on/off switching used to request a proportional output. A servo/ESC signal is a different pulse format and must be selected as such.
- **Active LOW** means the function is active when the signal is connected to ground. **Active HIGH** means active when voltage is present.
- **Pull-up** gently holds an unconnected digital input HIGH. A switch can then connect it to ground to make it active LOW.
- **Closed loop** means the ECU measures the result and adjusts an output to reach a target. Open loop sends a fixed output without measuring the result.
- **Fail-safe** is the state selected for a missing signal or software fault. **Independent emergency stop** is separate hardware that removes hazardous energy even if the ECU has failed.

## Part 2: What you need

### Required for the normal supported path

- A Classic ESP32 board with at least 4 MB flash, or an ESP32-S3 DevKitC-1-compatible board with at least 8 MB flash. The universal S3 image works on 8 MB and 16 MB modules without requiring PSRAM.
- A Windows computer and a USB **data** cable. A charge-only cable will power the board but cannot install firmware.
- A clean regulated ECU power supply within the board maker's limits, with a fuse.
- A multimeter and the datasheets for the board, every sensor, every converter and every output driver.
- Correct connectors, wire sizes, strain relief, enclosure, fuses and transient protection for the environment.
- A hardwired emergency-stop circuit that removes fuel or relevant load power independently of the ESP32.

### Add only what the engine actually needs

Common minimum instrumentation is N1 speed plus TOT or TIT. Oil-lubricated systems commonly add oil pressure. The firmware supports many more inputs and outputs, but fitting every possible item does not automatically make a better system. Every added part creates another wiring, calibration and failure path.

Do not use solderless breadboards for a fueled or vibrating turbine installation. They are useful only for low-energy bench learning.

## Part 3: How the system is connected

Click or tap the diagram to enlarge it.

<figure>
  <img class="system-diagram" src="{{ '/assets/images/ecu-wiring-overview.svg' | relative_url }}" width="1000" height="600" alt="OpenTurbine wiring overview showing conditioned sensor inputs, ESP32 ECU, protected output drivers, separate fused load power and independent emergency stop">
  <figcaption>The Hardware page chooses the GPIO numbers. This diagram shows the electrical pattern: condition inputs, use drivers for outputs, separate load power, and provide a hardwired stop.</figcaption>
</figure>

There are four paths to keep separate:

1. **ECU power:** supply → fuse → regulator → ESP32 VIN and GND.
2. **Sensor signals:** sensor → required conditioner/converter → selected ESP32 input GPIO.
3. **Output signals:** selected ESP32 output GPIO → driver/ESC/relay input. The GPIO carries only a command.
4. **Load power:** separately fused supply → emergency-stop/contact path where required → driver → pump, valve, starter or ignition load.

Use a deliberate star-ground or similarly engineered return scheme. Starter, pump and ignition current must not flow through the sensor ground path. If an interface is intentionally isolated, follow its isolation design and do not add a ground that defeats it.

<span id="part-7-install-openturbine-and-connect"></span>
## Part 4: Install OpenTurbine and connect

If this ECU previously ran a pre-2.0 build, keep its engine file only as a
reference and follow the
[v2 migration guide](https://github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU/blob/main/docs/V2_MIGRATION.md).
Version 2.0 intentionally changed the hardware model and several startup/safety
settings; recommission it instead of assuming an old file is safe.

1. Download the [guided Windows Setup Tool]({{ '/get-started/' | relative_url }}).
2. Disconnect all load power. Connect exactly one intended ESP32 by USB.
3. For a blank board choose **Clean install / reinstall**. It erases that board. For an existing working ECU, make a backup and choose **Update and keep my setup**.
4. If the tool identifies a CP210x or WCH USB bridge without a COM port, open its matching official vendor download page, install the driver yourself, reconnect and choose **Try Again**. If a COM port exists but the board does not respond, close serial monitors and follow the BOOT/RESET instructions.
5. For a clean USB install, choose the matching hardware profile and review **Erase board and install**. For a Wi-Fi update, confirm the initial ECU network connection once; restart and file checks then run automatically.
6. After installation, join the Wi-Fi network created by the ECU and browse to `http://192.168.4.1`.
7. Complete the safety acknowledgement and first-run prompts.

Use one dashboard tab for the most responsive live readings, especially on Classic ESP32. The dashboard automatically retries when the ECU is busy. Close spare tabs if the message persists.

If the Wi-Fi appears but the page does not, stay connected to that network and type the numeric address directly. See [Troubleshooting]({{ '/troubleshooting/' | relative_url }}) if needed.

<span id="part-4-wire-the-ecu-power-and-emergency-stop"></span>
## Part 5: Wire the ECU power and emergency stop

<span id="41-build-the-power-path"></span>
### 5.1 Build the power path

1. Read the exact ESP32 board's VIN/5V and 3V3 limits. Do not guess from another board.
2. With power off, connect the regulated supply positive through an appropriately rated fuse to the board input specified by its manufacturer.
3. Connect the supply negative to the planned ECU ground point.
4. Leave every sensor, driver and load disconnected.
5. Set a current-limited bench supply conservatively, power the board, and measure its input and 3.3 V rail.
6. Remove power before adding each new circuit.

Never feed external voltage into an unpowered ESP32 GPIO. It can back-power and damage the board.

<span id="42-build-the-independent-stop"></span>
### 5.2 Build the independent stop

The emergency stop must directly remove the energy that can keep fuel flowing or a hazardous load operating. A common pattern uses a normally closed fuel valve or a power contactor whose coil circuit passes through a latching emergency-stop button. The exact components and ratings depend on the system.

Test these cases without fuel:

- stop pressed while the ECU is running normally;
- ESP32 unplugged or frozen;
- Wi-Fi and browser unavailable;
- output driver signal wire shorted or disconnected; and
- power restored after a stop.

The safe result must not depend on code executing.

<p class="guide-return"><a href="#guide-contents">Back to contents</a></p>

<span id="part-5-wire-inputs-and-sensors"></span>
## Part 6: Wire inputs and sensors

<span id="51-the-rule-for-every-input"></span>
### 6.1 The rule for every input

Before connecting a signal to the ESP32, answer all five questions from its datasheet:

1. What powers the sensor?
2. What is the lowest and highest possible output, including a fault?
3. Is it digital, analog voltage, pulse/frequency, RC PWM, SPI, 1-Wire, I²C or a load-cell bridge?
4. Does it need a divider, pull-up, filter, comparator, isolator or converter?
5. Which ground/reference must be shared?

Measure the conditioned output before attaching it to the GPIO. ESP32 GPIO uses 3.3 V logic and is not 5 V tolerant.

<span id="52-typical-wiring-by-electrical-type"></span>
### 6.2 Typical wiring by electrical type

Click or tap this diagram to enlarge it. These four patterns cover conditioned pressure, pulse speed, a simple switch and a thermocouple converter. They use the same terminal labels and colors as the Guided Builds; replace each generic GPIO label with the pin saved on Hardware.

<figure>
  <img class="system-diagram" src="{{ '/assets/images/sensor-switch-wiring.svg' | relative_url }}?v={{ site.time | date: '%s' }}" width="2000" height="1200" alt="Four wiring patterns showing a conditioned pressure input, Hall pulse input, active-low switch and MAX31855 thermocouple converter">
  <figcaption>Input patterns: coral is power, grey is ground and green is signal. Confirm every voltage from the actual component datasheet before connecting the ESP32.</figcaption>
</figure>

<div class="table-wrap"><table>
<thead><tr><th>Electrical type selected in Hardware</th><th>Connection pattern</th><th>Important fields</th></tr></thead>
<tbody>
<tr><td>Digital switch</td><td>For the usual active-LOW arrangement: selected GPIO → switch → sensor ground; enable a pull-up. The input reads active when the switch closes.</td><td>GPIO, active polarity, input bias. Use an external resistor and protection for long/noisy wires.</td></tr>
<tr><td>Analog voltage / ADC</td><td>Sensor output → protection/filter and, if needed, voltage divider → ADC-capable GPIO. Sensor ground returns to the sensor reference point.</td><td>GPIO, minimum/maximum raw ADC counts, mapped engineering range. Calibrate with a trusted reference.</td></tr>
<tr><td>Pulse/frequency</td><td>Open-collector sensor: pull up to 3.3 V. Input bias → Pull-up can use the onboard resistor on a suitable GPIO for short bench wiring; Classic GPIO 34–39 have no internal bias. Verify pulse edges and use external bias/conditioning when needed. Magnetic/variable-reluctance pickups need a conditioner/comparator.</td><td>GPIO, pulses per revolution/litre/unit, frequency or engineering endpoints. Shaft-speed PCNT inputs default to a 5 µs glitch filter and derive their plausibility ceiling from twice the applicable hard shutdown speed.</td></tr>
<tr><td>RC PWM</td><td>Receiver signal must be 3.3 V compatible; receiver and ECU need a valid reference unless isolated. Do not power a receiver from an unsuitable pin.</td><td>GPIO, minimum/maximum pulse width, signal-loss timeout, calibrated command endpoints.</td></tr>
<tr><td>PWM duty input</td><td>Condition the external PWM to 3.3 V logic, then connect to the selected input GPIO.</td><td>GPIO and mapped endpoints. This reads duty/frequency; it is not a servo pulse unless RC PWM is selected.</td></tr>
<tr><td>MAX31855 / MAX31856 / MAX6675</td><td>Thermocouple → matching converter terminals; converter VCC/GND → permitted supply/reference. Enable the shared SPI bus and choose SCK/MISO once; MAX31856 also needs shared MOSI. Each module needs its own CS GPIO.</td><td>Hardware → Shared sensor buses → Edit buses, near the end of the page; interface type, unique CS, thermocouple type and polarity on the device card.</td></tr>
<tr><td>DS18B20</td><td>VDD and GND as specified; DQ → selected GPIO with the required pull-up to the correct logic supply.</td><td>GPIO, discovered sensor/address behavior and resolution. The 10-bit default updates substantially faster than 12-bit. Keep the bus away from ignition noise.</td></tr>
<tr><td>NTC thermistor</td><td>Thermistor plus a known resistor form a voltage divider; divider midpoint → ADC GPIO.</td><td>GPIO, nominal resistance, beta/coefficient and calibration. Divider values must keep the pin safe.</td></tr>
<tr><td>HX711</td><td>Load cell/bridge → HX711 inputs; HX711 data and clock → their selected GPIOs; power and grounding follow the module/load-cell specifications.</td><td>Data/clock pins, zero and scale calibration.</td></tr>
<tr><td>TCA9554 / TLA2528 / NAU7802 I²C</td><td>Connect every device to the configured shared SDA/SCL bus with suitable pull-ups and 3.3 V-compatible levels. The Hardware page discovers responding chips automatically.</td><td>New external-bus assignments require a responding chip. Known onboard PCB connectors can be planned offline, with health warnings retained. TCA9554 provides binary I/O, TLA2528 analog inputs, and NAU7802 thrust/torque load-cell channels.</td></tr>
</tbody></table></div>

Classic ESP32 note: use ADC1 GPIO 32–39 while Wi-Fi is active. GPIO 34–39 are input-only. ADC2 readings are unreliable while Wi-Fi is operating. On ESP32-S3, use only choices offered for that selected target; native USB and flash/PSRAM pins are not spare pins.

If an I²C chip is unplugged, its channels become unhealthy and its saved assignments are shown as **Disconnected**. Use **Remove device and assignments** to clear all channels and dependencies belonging to a permanently removed chip. Native ESP32 GPIO remains strongly recommended for turbine fuel, ignition, starter, and shutdown outputs because a disconnected TCA9554 can physically retain its last output latch.

<span id="53-every-available-input-purpose"></span>
### 6.3 Every available input purpose

The **Purpose** field tells the firmware how an installed channel may be used. The current code offers these purposes:

<div class="table-wrap"><table>
<thead><tr><th>Input purpose</th><th>What it does and how to use it</th></tr></thead>
<tbody>
<tr><td>N1 speed</td><td>Primary core-shaft RPM. Used by startup checks, overspeed, flameout/surge logic, idle control, windmilling protection and logs. Select the actual supported electrical interface. Pulse pickups need clean conditioned edges and the correct pulses/revolution; voltage-output transmitters need their own calibrated scale.</td></tr>
<tr><td>N2 speed</td><td>Free power-turbine/output-shaft RPM. Enables N2 overspeed, N2 idle feedback, shaft power and the N2 governor.</td></tr>
<tr><td>Additional shaft speed</td><td>Extra speed channel for simple controls, custom sequencing and logs. It does not replace the primary N1 or N2 purpose.</td></tr>
<tr><td>TOT / EGT</td><td>Turbine-outlet temperature, normally through a supported thermocouple converter. Can be the primary engine-temperature safety source.</td></tr>
<tr><td>TIT</td><td>Turbine-inlet temperature. Use when the engine documentation specifies a TIT limit; never substitute a TOT limit.</td></tr>
<tr><td>Oil pressure</td><td>Feedback for oil protection and optional closed-loop oil-pump control. Wire and calibrate the exact transducer range.</td></tr>
<tr><td>Fuel pressure</td><td>Fuel-manifold feedback for diagnostics and optional low-pressure shutdown.</td></tr>
<tr><td>P1 / P2 / coolant pressure</td><td>User-named pressure measurements. Identify the actual tap, sensor range and gauge/absolute reference; P1/P2 do not prescribe which engine tap you must use. Available to display, logging and the supported controls/protections.</td></tr>
<tr><td>Oil, coolant or intake temperature</td><td>Auxiliary temperature channels. Oil temperature can enable its dedicated shutdown; others are available to logging and automation.</td></tr>
<tr><td>Fuel flow</td><td>Pulse or analog flow measurement for consumption logs and supported controls. Enter the manufacturer's pulses/litre or calibrated mapping.</td></tr>
<tr><td>Main / scavenge oil flow</td><td>Separate flow feedback for the corresponding pump. Calibrate in L/min, enable monitoring on that pump's Hardware card, and test its minimum-flow threshold. Confirmed underflow warns by default; shutdown is a separate Config choice.</td></tr>
<tr><td>Main flame / afterburner flame</td><td>Dedicated combustion detectors. Main flame can confirm startup/flameout; AB flame can confirm afterburner light-off.</td></tr>
<tr><td>Torque</td><td>Analog, HX711, NAU7802, or shaft torsion by phase difference between two pickups on the same shaft. Phase torque needs matching effective pulses per shaft revolution and calibrated zero phase and shaft sensitivity; two unrelated RPM readings cannot measure torque. NAU7802 calibration captures unloaded zero plus known force and lever arm. See the <a href="{{ '/guided-builds/instruments/#challenge' | relative_url }}">two-pickup walkthrough</a>. With shaft speed it supports shaft-power calculation; it is also available to controllers.</td></tr>
<tr><td>Thrust</td><td>Conditioned local/TLA2528 analog transmitter, HX711 or NAU7802 load cell. Choose the Sensor interface on the card; ADC and HX711 need no I²C bus. Analog inputs use linear or multi-point calibration; load cells use unloaded zero plus a known force or mass. Canonical display, telemetry, controllers and logs use newtons.</td></tr>
<tr><td>Battery / bus voltage</td><td>Scaled ADC measurement for display, logs and undervoltage protection. A battery must never connect directly to an ADC pin.</td></tr>
<tr><td>Throttle input</td><td>Operator demand from analog, RC PWM, pulse-duty or another supported input. Calibrate low/high endpoints and signal-loss behavior.</td></tr>
<tr><td>Idle input</td><td>Separate idle/startup demand, usable as digital, analog, RC PWM, pulse or duty depending on the installation.</td></tr>
<tr><td>Digital interlock</td><td>General switch for simple controls and sequence conditions.</td></tr>
<tr><td>Inhibit-start</td><td>Prevents a start while the external inhibit is active.</td></tr>
<tr><td>Emergency-stop request</td><td>Requests ECU shutdown. Useful in addition to, never instead of, the hardwired energy-removing stop.</td></tr>
<tr><td>Fault switch</td><td>External equipment can request fault shutdown.</td></tr>
<tr><td>Oil-pressure switch</td><td>A logical pressure-fault input for oil protection. Independent circuits use separately named inputs and custom safety controllers; there is no need to duplicate one switch as low-oil and zero-oil.</td></tr>
<tr><td>Sequence gate</td><td>Physical permission/condition used by a Wait For Input sequence block.</td></tr>
<tr><td>Afterburner arm / command</td><td>Separate permission and fire-request switches for afterburner installations.</td></tr>
<tr><td>Reduced-power mode</td><td>Requests the configured output cap.</td></tr>
<tr><td>Generic automation input</td><td>Normalized digital, analog, pulse, RC or duty input for custom rules/sequence logic; it has no built-in engine meaning.</td></tr>
</tbody></table></div>

<span id="part-6-wire-outputs-and-actuators"></span>
## Part 7: Wire outputs and actuators

<span id="61-never-power-a-load-from-a-gpio"></span>
### 7.1 Never power a load from a GPIO

An ESP32 GPIO can provide only a logic command. Use an interface rated for the real voltage, continuous current, starting/stall current, inductive energy, switching rate and fault conditions.

<div class="table-wrap"><table>
<thead><tr><th>Output driver selected in Hardware</th><th>Signal connection</th><th>Typical use</th></tr></thead>
<tbody>
<tr><td>Relay / on-off</td><td>GPIO → 3.3 V-compatible protected relay/MOSFET driver input. Driver output switches the load supply. Fit appropriate coil/load suppression.</td><td>Normally closed fuel valve, contactor enable, solenoid, simple igniter enable.</td></tr>
<tr><td>PWM</td><td>GPIO PWM → protected motor/power driver command. The driver, not the ESP32, carries load current.</td><td>DC pump, fan, glow driver or proportional power stage.</td></tr>
<tr><td>Servo / ESC</td><td>GPIO signal → servo/ESC control input; reference grounds only as the interface requires. Load power comes from its separately rated supply.</td><td>Fuel-pump ESC, starter ESC, propeller pitch or nozzle actuator.</td></tr>
</tbody></table></div>

<span id="62-every-available-output-purpose"></span>
### 7.2 Every available output purpose

<div class="table-wrap"><table>
<thead><tr><th>Output purpose</th><th>What OpenTurbine commands</th></tr></thead>
<tbody>
<tr><td>Main fuel metering output</td><td>Primary proportional engine-power command, whether the hardware is a pump, valve, metering unit or ESC. Used by sequences, throttle slew, idle control, governor and protections. Calibrate its minimum reliable command with fuel isolated.</td></tr>
<tr><td>Fuel shutoff</td><td>Normally closed main-fuel safety valve. It opens for fuel admission and closes on shutdown. Its de-energized state should be safe.</td></tr>
<tr><td>Starter</td><td>Relay, PWM driver or ESC demand used to spool the engine.</td></tr>
<tr><td>Starter enable</td><td>Separate contactor/enable for starter electronics that require enable plus proportional demand.</td></tr>
<tr><td>Oil pump</td><td>Fixed or pressure-controlled oil delivery, startup priming and windmilling protection.</td></tr>
<tr><td>Coolant pump / scavenge pump / cooling fan</td><td>Auxiliary pumping and cooling outputs usable from Sequence and Controllers. Scavenge can continue into shutdown where configured.</td></tr>
<tr><td>Secondary / auxiliary fuel pump</td><td>Independent second fuel output for Sequence or Controller use. It does not automatically mirror main throttle.</td></tr>
<tr><td>Igniter / afterburner igniter / glow plug</td><td>Commands the appropriate external ignition or glow driver. The ESP32 never drives a coil or glow element directly.</td></tr>
<tr><td>Valve / solenoid</td><td>Bleed or other on/off valve through a rated driver.</td></tr>
<tr><td>Afterburner valve / pump</td><td>Dedicated afterburner fuel shutoff and delivery outputs used by AB sequences.</td></tr>
<tr><td>Air starter</td><td>Air-start valve through an on/off driver.</td></tr>
<tr><td>Pilot fuel</td><td>Independent pilot-fuel pump or valve available to sequencing and controllers, including wet-glow pairing.</td></tr>
<tr><td>Air / fuel purge valve</td><td>Valve that can be placed in a custom safe sequence.</td></tr>
<tr><td>Electric drain valve</td><td>Open/close output available to startup/shutdown sequences, simple Controllers and standby Tools tests. Configure its physical polarity or endpoints in Hardware.</td></tr>
<tr><td>Variable nozzle / propeller pitch</td><td>Proportional servo/ESC output, or deliberate fine/coarse relay pitch; propeller pitch can be the N2 governor's controlled output.</td></tr>
<tr><td>Generic automation output</td><td>Relay, PWM or servo output controlled by a simple Controller or sequence step, with no built-in engine role.</td></tr>
</tbody></table></div>

Click a collapsed Hardware device card or its **Edit** button to open it. In **Advanced output settings**, review **Power-on demand** and the fault behavior. Verify actual polarity at the driver input and load terminals, especially for active-low modules.

## Part 8: Describe the hardware in the dashboard

The dashboard cannot discover ordinary wired sensors and actuators. You must describe exactly what you fitted.

### 8.1 Choose the board first

Open **Hardware**, select the exact Classic ESP32 or supported ESP32-S3 target, and save/reboot if requested. A GPIO number on one board is not automatically safe on another.

### 8.2 Add one channel at a time

First configure the required physical **Start** and **Stop** inputs. These are ECU commands and remain separate from the independent stop that removes hazardous energy. The [Build 1 power and control step]({{ '/guided-builds/basic/#power' | relative_url }}) shows the bench arrangement. A development board uses saved GPIOs; an installed PCB profile uses its labelled compatible ports.

1. In **Inputs**, choose **Add input** and pick the preset matching the physical sensor or switch.
2. In **Outputs**, choose **Add output** and pick the matching actuator.
3. Complete the card fields described below.
4. Resolve every red requirement, pin conflict or invalid-channel message.
5. Save, let the ECU reboot, reopen Hardware, and compare the saved page with the physical wire list.

You can add a draft card before its wiring or shared bus is configured. In PCB mode, **Add unassigned card** opens its settings first. Save stays unavailable until the required connection and settings are valid.

### 8.3 What every channel-card field means

<div class="table-wrap"><table>
<thead><tr><th>Field</th><th>What to enter</th></tr></thead>
<tbody>
<tr><td>Display name / label</td><td>A short human-readable name shown in the dashboard and logs, such as “Main oil pressure”. Renaming it does not break stable references.</td></tr>
<tr><td>Purpose</td><td>The built-in ECU meaning listed in Parts 5 and 6. This determines which safety, controller and sequence options can use the channel.</td></tr>
<tr><td>Controller use / binding</td><td>Assigns the installed device to a core job such as primary N1 or main fuel output. Do not bind two devices to one exclusive role.</td></tr>
<tr><td>Signal type / sensor interface</td><td>The real signal type: digital, ADC, pulse, RC, PWM duty, thermocouple interface, relay, PWM or servo/ESC. It must match the wiring.</td></tr>
<tr><td>GPIO / CS / CLK / MISO / MOSI / data</td><td>The physical board pins used by that interface. Choose only offered pins and use each exclusive pin once. Shared SPI clock/data lines are allowed only where the UI explicitly accepts the shared bus.</td></tr>
<tr><td>Active polarity</td><td>Whether HIGH or LOW means active. For an active-LOW switch to ground, select active LOW and a suitable input bias. If the pin has no internal bias, follow its message and provide the required external circuit.</td></tr>
<tr><td>Input bias</td><td>Internal pull-up, pull-down or none. Unsupported choices are disabled with a pin-specific note; never enable both. All switch inputs have built-in 20 ms contact debounce.</td></tr>
<tr><td>Minimum/maximum raw value</td><td>The measured electrical endpoints: ADC counts, frequency or pulse width. Minimum must be below maximum.</td></tr>
<tr><td>Minimum/maximum mapped value</td><td>The engineering quantity those raw endpoints represent, such as 0–10 bar or 0–100%.</td></tr>
<tr><td>Pulses per revolution/litre/unit</td><td>The sensor's real pulse count from its datasheet or calibration. A wrong value produces a proportionally wrong reading.</td></tr>
<tr><td>PWM frequency and resolution</td><td>Must match the receiving driver. Higher resolution can limit available carrier frequency.</td></tr>
<tr><td>Duty/pulse at 0% and 100%</td><td>The actual PWM duty or servo pulse produced at the two command endpoints. These are electrical endpoints, not the pump's minimum-running calibration.</td></tr>
<tr><td>Minimum non-zero / reliable command</td><td>Smallest nonzero command that reliably keeps an applicable motor/driver moving. Find it cautiously in Calibration/Tools.</td></tr>
<tr><td>Output polarity / reverse</td><td>Reverses the electrical interpretation. Verify with a meter before connecting a load.</td></tr>
<tr><td>Power-on demand</td><td>Command applied once firmware starts. External wiring and driver bias determine the state during reset. Choose the physically safe state.</td></tr>
<tr><td>Fault override</td><td>Where available, <strong>Use power-on demand during fault shutdown</strong> overrides the shutdown sequence for that output. Fixed-Off outputs show <strong>Hold output off during fault shutdown</strong>. Fuel and ignition are cut on a running fault.</td></tr>
<tr><td>Current-sensor fields</td><td>ADC GPIO, sensor mV/A, zero-current voltage and overcurrent limit for an attached current sensor. Calibrate zero with the load off.</td></tr>
</tbody></table></div>

<p class="guide-return"><a href="#guide-contents">Back to contents</a></p>

## Part 9: Understand controllers and safety functions

### 9.1 Controllers

A controller continuously changes an output based on a measurement. Enable it only after its sensor and output work independently.

<div class="table-wrap"><table>
<thead><tr><th>Controller</th><th>How it works</th><th>When to enable it</th></tr></thead>
<tbody>
<tr><td>Oil pressure loop</td><td>Compares measured oil pressure with a fixed, effective-fuel, N1, or N2 target and changes its explicitly selected pump. Proportional pumps modulate; relay pumps use full off/on hysteresis for accumulator systems. Fallback handles a failed sensor.</td><td>After the pressure input, selected pump, plumbing and safe fallback demand are proven.</td></tr>
<tr><td>Smooth fuel/throttle movement</td><td>Limits how quickly the main fuel output opens or closes. It also supports gradual limit protection behavior.</td><td>Normally enabled for a proportional main-fuel output. Set opening/closing times from controlled tests, not examples.</td></tr>
<tr><td>Automatic idle control</td><td>Measures one selected N1, N2, P1, or P2 source and adjusts fuel within configured bounds to hold idle. N1/N2 is the usual feedback choice; pressure control is experimental and has separate target, deadband, and disengagement settings.</td><td>Only after manual/fixed idle behavior is stable, the selected feedback is calibrated, and fuel limits are safe.</td></tr>
<tr><td>Automatic N2 speed control</td><td>Compares N2 with its target and changes proportional main fuel, proportional propeller pitch, or deliberate fine/coarse relay pitch. Coarser pitch increases load to restrain speed.</td><td>Only on an appropriate two-shaft system with verified N2, output direction, travel limits and conservative gains.</td></tr>
</tbody></table></div>

### 9.2 Safety functions

Enabling a checkbox does not prove the protection. Apply a suitable test signal or disconnect the input safely, then confirm the configured response.

<div class="table-wrap"><table>
<thead><tr><th>Safety</th><th>Trigger and prerequisite</th></tr></thead>
<tbody>
<tr><td>N1 overspeed</td><td>Hard shutdown above Maximum N1 Speed; requires primary N1.</td></tr>
<tr><td>N2 overspeed</td><td>Independent hard shutdown above Maximum N2 Speed; requires N2.</td></tr>
<tr><td>Turbine gas overtemperature</td><td>Separate optional Startup protection and normal fault shutdown use the selected TOT/TIT sensor. With the separate Startup guard off, normal temperature shutdown and fuel limiting also apply during Startup.</td></tr>
<tr><td>Oil pressure protection</td><td>One configurable analogue-pressure or oil-switch fault shutdown, with confirmation time and Startup/Running/both monitoring.</td></tr>
<tr><td>Flameout</td><td>Declares combustion loss using the selected flame, N1, or EGT evidence after its confirmation time. EGT evidence means temperature is below its threshold and falling, or is falling faster than the configured rate.</td></tr>
<tr><td>Hot start</td><td>Blocks START when selected turbine temperature is already above the pre-start limit. The normal/startup overtemperature guard then protects the active start.</td></tr>
<tr><td>Oil temperature high</td><td>Shutdown above the oil-temperature limit; requires that input.</td></tr>
<tr><td>Fuel pressure low</td><td>Fault shutdown below the retained pressure limit after confirmation, during the selected Startup/Running/both monitoring phases; requires fuel-pressure input.</td></tr>
<tr><td>Battery undervoltage</td><td>Fault behavior below the configured bus-voltage threshold; requires a scaled, calibrated voltage input.</td></tr>
<tr><td>Surge / compressor instability</td><td>Uses rolling N1 variance to detect oscillation. It requires a clean N1 signal and engine-specific validation to avoid false trips.</td></tr>
</tbody></table></div>

Controllers disables protections whose required input is not fitted. Each expandable safety card keeps its enable, source, thresholds and confirmation timing together. Each protection has an explicit enable switch. Disabling it preserves its limits and timing; do not erase advisory limits just to turn automatic protection off.

**Choose Running idle explicitly:** open **Controllers → Fuel-metering support → Idle → Idle Mode**. Choose **Off**, **Fixed fuel percentage**, **Input channel**, or **Automatic Idle**. Input channel defaults to the configured Idle Input; **Idle Input Channel** also lets you choose another fitted input and map its Low/High endpoints in the source's units. Automatic Idle shows its feedback source, target, cutoff and tuning directly below the choice; missing hardware is explained rather than hiding the controls. Fixed sets the minimum for Main Fuel whenever its controller is active and **Use idle fuel** is checked. It also supplies the built-in Running idle floor. Startup actions stay unchanged, including their use of the Hardware Idle Input. Off permits zero with Main Fuel **Output low = 0%**, and hides the note beside Input low. Older files retain their behavior; a Startup-retained floor requires an explicit mode choice before Idle settings change. Operator input ranges display 0–100%, with decimals supported; storage remains 0–1. Follow the [illustrated idle choices]({{ '/guided-builds/control/#idle' | relative_url }}). Pump minimum calibration remains separate from stable engine idle.

### 9.3 Temperature protection and startup

**Safety → TOT or TIT** contains the temperature source, hot-engine start interlock, **Startup protection**, **Running protection**, and **Fuel limiting**. The main card summarizes which functions are enabled. Automatic shutdown and gradual fuel limiting are independent switches. Fuel limiting retains a **Simple** or **Predictive** method when switched off.

The separate startup guard offers independently enabled **Immediate Startup Trip** and **Sustained Startup Temperature** with allowed time. Enabling a trip requires its positive limit; disable its toggle to retain that limit without using it. The sustained timer requires continuous temperature at/above its threshold and resets on cooling or ended monitoring. At least one trip must be enabled when the separate guard is on. With this guard on, normal temperature shutdown/pullback resume in Running; with it off, normal enabled temperature protections also cover Startup. Other safeguards retain their own activation rules.

Sensor loss during a normally guarded start requests fault shutdown. An explicitly confirmed eligible reduced-power start can override that one unavailable temperature input; it still caps fuel, disables afterburner and leaves unrelated protections active. A recovered healthy temperature is checked against its limits. This is not automatic permission to continue after a real overtemperature trip.

{% include build-screen.html file="startup-temperature-protection" step="Separate starting and running temperature" alt="Startup temperature guard with separate immediate and sustained trip toggles, limits and confirmation time." caption="Illustrative UI values only: use this turbine's documented starting envelope. A hung start is a failure to accelerate: configure a finite N1 sequence confirmation as well; a temperature dwell timer is not an acceleration monitor." %}

### 9.4 Pressure and switch safeguards

Oil-pressure and low-fuel-pressure cards separately select **Monitor during: Startup, Running, or Startup and Running**. Running is the default. Confirmation begins when monitoring starts and resets when it stops or the condition clears. Oil's built-in card accepts an analogue sensor or a logical oil switch. A healthy switch ON while stopped is not itself a pre-start stop interlock; an enabled but unreadable switch still blocks starting. Explicit Sequence oil confirmations and individual pump-loop protections remain independent.

{% include build-screen.html file="oil-switch-protection" step="Pressure-switch monitoring" alt="Oil-pressure protection enabled with Running monitoring and a separate fault confirmation time." caption="Contact debounce is fixed at 20 ms. Choose when oil pressure must exist and how long a low-pressure condition may persist before fault shutdown." %}

Additional independently named oil/fuel switch protections use custom controllers and **Request Fault Shutdown**, with their own condition, confirmation and activation. Direct switches use ON/OFF; an ADC-backed switch is first converted to that logical state using its calibrated threshold.

Configured speed, selected temperature, pressure and torque limits remain Dashboard advisory references with automatic shutdown off. Positive pressure/torque limits supply scale, limit marker and approach colours; without a positive limit, the card uses automatic range unless a manual display range was selected. Use **Dashboard → Edit cards → Edit limit & safety**, or the note/link beside the corresponding safety field. The enable toggle controls automatic action, not whether the saved reference exists. Red stripes cover the side of a limit that shuts the engine down. Bars whose shutdown is off have no stripes, and any limit line there is yellow.

<span id="part-11-calibrate-inputs-and-outputs"></span>
## Part 10: Calibrate inputs and outputs

Calibration makes a displayed number match reality. Do it in **STANDBY** or **FAULT**, with hazardous energy isolated.

If a throttle potentiometer moves the command backwards, open **Hardware → Throttle Input → Input direction**, choose **Invert input**, and save. Recheck the calibrated idle and full-command ends and the middle position before enabling an output.

Direct digital flame detectors and switches need only the correct active electrical state. ADC-backed flame detectors and switches use one common condition model: active above/below, threshold, and hysteresis. For an ADC switch, capture its inactive and active states on Calibration; OpenTurbine calculates polarity, a midpoint threshold, and a noise-aware deadband. Hysteresis prevents vibration or electrical noise near the threshold from making the state chatter.

Most analog voltage/current transmitters need only the normal two-point calibration. For a nonlinear resistive sender, open **Advanced sensor curve** on its Hardware card and enter 2–6 measured or datasheet points. Raw ADC points must increase; physical values may consistently increase or decrease. The ECU interpolates between points and continues the nearest segment as a straight line outside the saved range. Normalized command inputs retain their endpoint limits. NTC inputs normally use their resistance/beta model, but may use this curve when the manufacturer supplies a temperature table. Thermocouple, pulse/frequency, and load-cell inputs retain their dedicated calibration methods.

1. Open **Calibration** and confirm it shows only fitted hardware.
2. Start with raw readings and test deliberate signal loss. An unconnected ADC input can float while still appearing healthy; disable unfitted inputs and do not rely on its displayed value as open-wire detection.
3. Apply a known low reference, capture/enter the low point, and record the physical value.
4. Apply a known high reference, capture/enter the high point, and record the physical value.
5. Test one or more points between them. If the middle is wrong, the sensor may be nonlinear or the electrical type may be incorrect.
6. Save, reboot, and repeat the check.

<span id="outside-calibrated-range"></span>

**Outside the calibrated range.** Calibration shows the saved ADC signal range for supported cards. A valid signal beyond it is marked **estimated** here and on the Dashboard when the Dashboard can identify the source. For example, oil pressure calibrated up to 3.6 bar can display 5.0 bar. Add a measured point if you need to verify that part of the range.

**Maximum valid signal (mV)** on Hardware is the electrical health boundary. A signal above it is unhealthy. The low-pressure shutdown limit in Controllers sets when protection acts.

Specific checks:

- **N1/N2:** compare several speeds with an independent tachometer. Correct pulses/revolution first.
- **TOT/TIT:** verify thermocouple type, polarity, connector metals, converter and probe location. Compare ambient and a controlled reference.
- **Pressure:** select the gauge or absolute reference and capture ambient with the line safely depressurized. Enter a known pressure from a trusted gauge and capture the reference. For Fuel Pressure, P1, and P2, recapture the affected point after changing either reference. Oil pressure supports a two-point straight-line fit, a curved fit with at least four points, or datasheet sensitivity. Select **Also find the oil pump’s minimum output** for the separate minimum-output procedure when an oil pump is fitted.
- **Flow:** analog sensors use a zero-flow capture and a known flow in L/min. Pulse sensors use the starting and ending counts and the measured litres collected. Use the sensor's **Save calibration** button to store its result.
- Each analog sensor card has a graph of its points and the line between them. A new calibration is drawn beside the saved line. With three or more points, it also shows the largest distance from a straight line. Capture a point again if it sits far from the others.
- For pressure or flow, check **Use pump for calibration** below the capture controls to choose a configured pump, or use an external source. Stop the pump before changing test plumbing, capturing ambient pressure, or capturing a zero-flow reading. Unchecking requests a stop and keeps the controls visible if zero demand cannot be confirmed.
- **Voltage/current:** compare with a meter at several loads; verify the divider ratio and current-sensor zero.
- **Throttle/idle/AB input:** capture true low and high endpoints, then test signal loss and reversed travel.
- A native or registry/I2C AB command uses the same normalized input and disconnect guard. A required AB arm input remains continuous permission and starts normal AB shutdown when released. If permission or a lost signal returns while the trigger is held, release the trigger before asserting it again. At a 0% threshold, the calibrated minimum is released.
- **Main fuel/oil/starter proportional outputs:** test the command signal into a meter or disconnected driver first. Find minimum reliable behavior only in a suitably safe rig.
- **Fuel pump minimum:** open **Minimum Reliable Fuel-Metering Output**, sweep, stop at repeatable metering, test three restarts and save. Respect pump priming/lubrication requirements. Stop is disabled until a sweep starts; it is not a missing-hardware warning. The saved minimum is not an idle-speed target. See the [focused calibration example]({{ '/guided-builds/control/#fuel-minimum' | relative_url }}).

<span id="part-10-configure-controllers-and-system"></span>
## Part 11: Configure Controllers and System

<span id="101-safe-order"></span>
### 11.1 Safe order

1. Open **Controllers** only after Hardware saves without errors and its measurements have been checked/calibrated; use **System** for ECU-wide behavior and communications.
2. Start in **Configured system**, which opens by default and shows the controls supported by the fitted hardware. Enter limits from the exact engine, sensor and actuator documentation.
3. Use **Changed** to review every edit. The edit-accent outline marks unsaved fields; amber warnings indicate missing prerequisites.
4. Select **Search or filter**, then **Explore all features**, to inspect or preconfigure features whose required hardware/controller is absent. Amber-bordered tuning values save normally but remain inactive until Hardware satisfies the displayed prerequisite. Enable switches and choices for missing hardware remain locked, so Explore cannot arm a feature unexpectedly. Search also reveals unavailable settings; neither Explore nor Developer Mode bypasses a missing physical prerequisite.
5. Save one related group at a time and read the save recap.
6. Reopen the page and confirm values survived the reboot/save.
7. To tune a running engine, open Controllers while it is RUNNING and select **Allow live tuning**. The highlighted controller numbers, oil pressure target, idle, governor and afterburner values reach the engine when you save. With live tuning on, Calibration can also save sensors that the engine control does not use. Change one value in small steps and keep STOP within reach. Everything else stays read-only until the engine has stopped.

Never copy “typical”, example or preset values into a fueled turbine without verifying them. Units matter: RPM, milliseconds, percent, pressure and °C/°F are not interchangeable.

<span id="102-complete-source-matched-field-reference"></span>
### 11.2 Complete source-matched field reference

For an illustrated example, follow [creating a controller]({{ '/guided-builds/instruments/#second-oil-switch' | relative_url }}). The expandable sections below document every field rendered by Controllers and System. This list is generated from their shared source schema rather than maintained as a second handwritten list. If a field is unavailable, Hardware has not provided its prerequisite.

<div class="field-filter" data-field-filter hidden><label for="field-query">Find a Controllers or System field</label><input id="field-query" type="search" placeholder="Type the field name or a keyword"><p class="quiet" data-field-status role="status" aria-live="polite"></p></div>
{% include generated-config-fields.html %}

<span id="103-connect-a-remote-display-or-controller"></span>
### 11.3 Connect a remote display or controller

Use **Hardware → Communications → MAVLink connection** to assign TX and, when receiving commands or throttle, RX. Save Hardware first. A PCB profile supplies named UART defaults; expand its advanced connection settings to inspect or change exposed pins. Unused UART pins can serve other GPIO functions. Bare development boards use 3.3 V UART signals and shared ground.

Then open **System → Connections and runtime → MAVLink connection**. Match the receiver's baud rate. TX alone supports monitoring. Add RX to reveal sender IDs and throttle timeout; enable **Remote engine commands** only when Start, Stop, fault acknowledgement or fitted afterburner controls are required. IDs filter a trusted sender; they are not authentication.

{% include build-screen.html file="mavlink-monitoring" step="Monitoring with TX only" alt="MAVLink monitoring setup with receiver-only fields hidden and engine commands unavailable without RX." caption="Match baud rate at both ends. TX alone sends data; it cannot receive engine commands or throttle demand." %}

Remote throttle is separate from that command permission. Select **MAVLink throttle demand** explicitly as a controller input and review its input-loss behavior. Receiving packets does not select the input or start the engine. A heartbeat alone does not keep throttle demand valid.

{% include build-screen.html file="mavlink-receiver" step="Add a receiver deliberately" alt="MAVLink setup with RX assigned, sender IDs and timeout visible, and remote engine commands still disabled." caption="Adding RX reveals the receiver settings. Engine-command permission remains a separate choice, and throttle must be selected explicitly in its controller." %}

The [MAVLink setup and protocol guide](https://github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU/blob/main/docs/MAVLINK_TELEMETRY.md) links the matching Cluster receiver and ArduPilot companion example. Stock ArduPilot EFI telemetry does not automatically provide the OpenTurbine custom channels or remote controls; those require the supplied dialect or a bridge.

## Part 12: Build startup and shutdown sequences

A sequence is an ordered list. Each block either performs an action, waits for a condition, waits for time, or checks a condition. The editor hides blocks whose required hardware is absent and explains each block with its **Info** button.

### 12.1 Beginner startup order

Do not copy this blindly; make it match the engine. A common logic pattern is:

1. **Build Oil Pressure (OilPrime):** runs the oil pump and waits for pressure, or uses a timed fixed output if no pressure sensor exists.
2. **Spin Up Starter (StarterSpin):** enables/ramps the starter and waits for the configured light-off N1.
3. **Set Output for ignition or glow:** energizes the selected ignition or glow output. A Set Output card always names the exact fitted device and can be changed between ON/OFF or a proportional demand where its Hardware driver allows that.
4. **Set Output for fuel admission:** commands the selected fitted fuel device. If the engine deliberately requires a bounded priming pulse, construct it from explicit output and delay actions; Fuel Pulse is not a separate picker entry.
5. **Confirm Combustion:** uses FlameConfirm or TempConfirm; never leave light-off unverified merely because a timer expired.
6. **Spool / Modified Idle / Fuel Pump Idle:** increases fuel toward the idle-entry condition.
7. **Final Startup Checks (SafetyHold)** waits until the selected fitted sensors pass together for the stable time. A failed check restarts the stable timer. If the overall timeout expires first, startup faults.

Enable the checks this engine needs. Numeric checks accept minimum and maximum limits, and either can be left blank. The starter, fitted starter-enable output, and ignition used by the startup sequence default to turning off when the card exits on a new setup.

<figure><img class="screenshot" src="{{ '/assets/images/sequence-final-startup-checks.png' | relative_url }}" width="872" height="664" loading="lazy" alt="Final Startup Checks with an N1 minimum, temperature range, timing and output shutoff options"><figcaption>Simulated Final Startup Checks with an example temperature range.</figcaption></figure>

See the [block picker and expanded action/wait screenshots]({{ '/guided-builds/basic/#sequence' | relative_url }}) before building your first path. The picker uses friendly names such as Spin Up Starter or Wait for Flame; each entry is marked **Action**, **Wait**, **Delay** or **Check**, so read the mark when names are similar.

Proportional **Set Starter** action cards can ramp from the current demand to a new demand over a selected time. A following starter action takes over from the demand already reached. On a fixed timeline the editor flags an overlap and estimates the new ramp rate in percentage points per second.

Select **Save** after editing. On ESP32-S3, settings-only edits show **Saved** once the ECU confirms they are active. Changes to the sequence structure reboot the ECU automatically.

Use **Timed Delay** only when time itself is the correct requirement. **Wait For Input** is for an installed permission switch. Use **Set Output** for ordinary device commands; the add list presents one professionally named action for each fitted output and the card remains editable afterward. Purpose-specific blocks remain only where the ECU must perform real turbine logic rather than merely command an output.

On a fresh generic development-board installation, the safe example profile contains throttle and idle inputs plus Main Fuel Metering, Oil Pump and Igniter outputs. Its example startup builds oil, enables ignition, establishes minimum fuel and uses delays; its shutdown immediately cuts combustion, keeps oil running for the configured delay, then switches the selected oil pump off. It is a commissioning example, not a tune or sequence to copy into an engine. Add the actual sensors, starter, fuel shutoff and feedback checks your installation requires before introducing energy.

### 12.2 Beginner shutdown order

1. **Immediate Cut:** zeroes throttle, closes fuel, and disables ignition/starter immediately.
2. **RPM Drop:** waits for N1 to fall below the configured threshold.
3. **Cooldown Spin:** uses starter/oil behavior to cool where the engine requires it.
4. **Wait TOT Cool:** holds until the selected temperature is below its target if appropriate.
5. **Final Stop:** waits for zero N1, cuts the main oil pump and preserves configured scavenge behavior.

Verify that STOP removes fuel immediately. Cooling, purge or scavenge actions may continue only as deliberately required. Test web STOP, loss of throttle/RC, an input-failure test and the independent hardwired stop separately.

### 12.3 Every block field

- **Block name/type** identifies the behavior.
- **Condition** is what must become true before a “while” block exits.
- **Demand / duty / percent** is the normalized actuator command.
- **Threshold / target** is the sensor value the block is trying to reach or cross.
- **Timeout** is the maximum wait. Read whether expiry causes continue, abort or fault; these are intentionally different outcomes.
- **Run on entry/exit** side actions switch selected actuators when a sequence or block boundary is crossed.
- **Custom block steps** either set a fitted actuator or delay. A custom condition compares a fitted input with a threshold. Keep custom blocks small enough to reason about.

Run the full startup and shutdown sequence repeatedly with no fuel and ignition energy disabled.

<p class="guide-return"><a href="#guide-contents">Back to contents</a></p>

### Finding oil-pressure settings

Oil pressure has three separate jobs. Change the setting for the job you need:

| What you want to change | Where to find it |
| --- | --- |
| Pressure the pump aims for while running | **Controllers → your oil pump → Oil Pressure Control → Pressure target**. A mapped target has low and high targets. |
| Pressure below which a running oil circuit warns or shuts down | **Safety → Oil → your pump · low pressure → Low-pressure threshold**. The pump card links here; the protection card links back. With no named pressure controller, use **Safety → Oil → Oil pressure protection → Low-Pressure Limit** instead. |
| Pressure required before ignition | **Sequence → Startup → Build Oil Pressure** or **Spin Up Starter → Minimum pressure before ignition**. These two fields share one value. |

Click the Dashboard oil-pressure card to reveal links to these locations. A running target below its enabled low-pressure limit produces a warning with links to both settings. The target is compared only with that circuit's enabled pressure protection. Warning links open the affected pump or sequence card and preserve unsaved edits within the current editor. When automatic oil-pressure shutdown monitors startup, Sequence shows the trip condition and confirmation time above the cards. **Final Startup Checks → Require oil pressure** enables a separate completion check. It uses the shared minimum by default, or you can set its own limits. Accelerate to Idle uses the shared minimum. Each named oil-pressure controller has its own protection threshold.

### Keeping page controls compact

In **System → Appearance** or **Tools → Appearance**, turn off **Automatically show controls while scrolling**. Search and save controls then stay compact until you press the bottom **Show controls** button. Press **Hide controls** to compact them again. The button shows whether there are unsaved changes, even while the full save bar is hidden. This preference applies across settings pages in the current browser; it does not alter ECU settings. Closed settings cards show a warning count without reopening while you type. Following a warning link still opens the relevant card and highlights its setting.

## Part 13: Use custom controllers

Open **Controllers → Output controllers → + Create controller**, choose the fitted output or shutdown action, create the controller, and open its card. Give it a name that identifies its purpose; the same name appears in Sequence, command ownership and fault evidence. A new ordinary output controller starts with **Fixed output** at zero; it activates on entering Running and deactivates on entering Shutdown or Standby.

<span id="threshold-control"></span><span id="mapping-control"></span><span id="feedback-control"></span><span id="fields-common-to-both"></span>

| Control method | What it does | Configure |
| --- | --- | --- |
| **Switch state** | Acts on the selected switch being logically ON or OFF | Choose the state and condition confirmation time. Numeric thresholds and hysteresis are not presented for a binary switch. |
| **On / Off with hysteresis** | Switches an output or requests an action when an analogue value crosses a threshold | Direction, threshold, hysteresis and confirmation time. |
| **Map input to output** | Continuously maps a calibrated input range to a bounded output range | Source endpoints, direction and output endpoints. An active controller follows the input every control tick. |
| **Hold a feedback target** | Adjusts output to reach a fixed, switched or mapped feedback target | Direction, target, output authority, response and feedback-loss command. |
| **Fixed output** | Applies one command while activated | Command and activation/deactivation events. |

### 13.1 Activation and deactivation

The open card directly shows **Active when** and **Deactivate when**. Either side can select several events: **Sequencer block**, **Entering Startup**, **Entering Running**, **Entering Shutdown**, and **Entering Standby**. These are entry events: once activated, the controller continues until a selected deactivation, disable, fault, aborted start or reboot. When the same state entry both stops and starts controllers, deactivations run first.

For example, a main-fuel controller can activate at a named Startup sequence position and deactivate on entering Shutdown and Standby. Once active it follows its selected potentiometer continuously. Shutdown then has ordinary discrete output blocks available again. For a non-engine bench light, activate on entering Standby and deactivate on entering Startup, Running and Shutdown. Saving a new definition while already in Standby does not invent a state-entry event; test the next appropriate entry.

{% include build-screen.html file="controller-states" step="Controller activation" alt="Named controller with directly visible activation and deactivation event choices." caption="Choose when ownership starts and ends. The mapping remains continuous while the controller is active." %}

### 13.2 Place required sequence blocks

Selecting **Sequencer block** creates a named Activate or Deactivate card in Sequence's **Needs placement** area. Drag it into the intended sequence and position, or select the card and an insertion gap. Removing a placed block returns it to that area so it can be moved to another sequence. Sequence Save requires all enabled required blocks to be placed. The Controllers save review calls out sequence work still needed.

An incomplete controller setup leaves that controller inactive for the run and shows a named repair warning. It does not by itself lock all starting. Genuine unknown blocks, missing required hardware and other start interlocks still apply. Disable the affected controller explicitly when needed; its links become inactive. Stable IDs preserve references when its display name changes.

{% include build-screen.html file="controller-block-placement" step="Place the controller cards" alt="A named controller activation card waiting for placement above the sequence." caption="Place each required card where the corresponding handover belongs; do not substitute an unrelated Set Output block." %}

### 13.3 Output ownership and shutdown actions

An active controller owns its output. Conflicting ordinary blocks and side actions are ghosted with the controller's name; runtime checks enforce the same rule. Deactivation first commands the output's **Hardware safe demand**, then releases ownership. A following block may command it again. Separate controllers can use an output at different times, but overlapping claims require repair. Core starter/enable coupling, emergency cuts, protective oil handling and other turbine protection remain authoritative.

For a pressure switch that must cut combustion immediately, select **Request Fault Shutdown** and **Request fault shutdown when → Switch is ON** (or OFF if appropriate). It records the controller name, cuts fuel/ignition/starter and retains protective cooling/oil handling. **Request Normal Shutdown** is a different action and does not create the same latched fault. Several named controllers can request these actions independently without competing for a physical output. Use separate controllers for additional oil circuits or other switches; no duplicate built-in safety card is required.

Switch contacts have fixed **20 ms debounce**. A controller's additional **Condition confirmation time** starts only while its condition and activation are valid. Returning to normal, losing the input or ending monitoring resets the timer. Zero adds no confirmation delay. Hysteresis remains relevant for analogue threshold control, not a logical ON/OFF switch condition.

{% include build-screen.html file="switch-fault-controller" step="A named switch shutdown" alt="Binary switch condition, fault-shutdown action, separate confirmation time and activation events." caption="Choose the logical switch state. Input polarity belongs in Hardware; the condition confirmation belongs here." %}

Save and reopen the card, then dry-test input movement, output direction and bounds, activation, deactivation to the Hardware safe state, sensor loss, STOP and reboot. The [bench-light walkthrough]({{ '/guided-builds/instruments/#light-dimming' | relative_url }}) demonstrates a non-engine output. A displayed demand is not proof that a physical actuator responded.


### Control settings and protection settings

**Minimum Fuel During Gradual Protection** is under **Safety → Shared settings → Shared fuel limits**. It is shared by the gradual limiters; normal throttle opening and closing times stay under Throttle Response.

Set normal output behavior in the controller: its input, target, direction, output range and response. A controller’s **feedback-loss fallback** stays there too, because it defines what that output does when its input becomes unavailable.

Set engine limits, confirmation times and fault actions under **Safety**. Each oil-pressure loop has a **low pressure** card under **Safety → Oil** for its low-running-pressure response; its controller links to that card. The controller’s pressure target is separate from this trip threshold. These protections monitor during Running while the corresponding pressure controller is enabled. The general oil-pressure protection has its own **Monitor during** selection and remains independent.

Afterburner temperature guards and running flame-loss protection also live under **Safety → Afterburner Protection**. The afterburner controller retains its ignition commands, required light-up evidence and confirmation deadline. Those describe how an ignition attempt succeeds or fails. A custom controller explicitly assigned **Request Fault Shutdown** or **Request Normal Shutdown** remains a deliberate protection action.

Idle’s **Stop Controlling Above** value releases idle correction above that reading; it does not shut down the engine. Overspeed and temperature limits are configured in Safety.

The unit buttons apply to controller inputs, targets, oil-loop settings and pressure tuning as well as protection fields. Changing units preserves settings and pending edits. Temperature bands are converted as differences: a 100 °C threshold becomes 212 °F, while a 10 °C hysteresis becomes 18 °F. Calibration and CSV fields retain their explicitly labelled units.

Afterburner running flame-loss confirmation is available for both verified flame-sensor and external flame-controller modes. A custom torch cut appears only in Custom guard mode; Automatic uses the engine-temperature reference and margin, and Off applies no torch-only cut.


## Part 14: Dry-test the complete ECU

“Dry” means no fuel can reach the engine and ignition cannot create hazardous energy. Use a meter, indicator lamp or safe dummy load before a real actuator.

1. Compare every Hardware GPIO with a physical wire-by-wire checklist.
2. On the dashboard, move or stimulate each input and verify direction, units, range and plausible failure behavior.
3. Open **Tools → Tool settings** and reduce test duration/demand to a conservative value.
4. Test one output at a time: logic pin first, then driver with no load, then a safe dummy load, then the real isolated actuator where appropriate.
5. Confirm active-high/low behavior, power-on state, end-of-test state and fault-safe state.
6. Run a complete dry startup. Confirm every condition and timeout.
7. Run normal STOP, fault shutdown and loss-of-signal tests.
8. Cut Wi-Fi/browser access and prove the independent stop still removes hazardous energy.
9. Power-cycle at unexpected points and confirm no output energizes unexpectedly.
10. Download a backup and the dry-test logs.

Do not proceed while any pin conflict, unavailable dependency, implausible reading, unexplained reboot, unexpected output pulse or failed stop test remains.

## Part 15: Prepare for a first fueled test

A first fueled turbine test is beyond beginner electronics assembly. Have the complete installation reviewed by someone competent in the turbine, fuel, electrical and test-cell hazards.

Before fuel is connected, verify all of these:

- limits come from authoritative documentation for this exact engine and probe location;
- fuel and oil plumbing is restrained, routed safely and leak-tested;
- pumps, starter, valves and igniters use rated drivers, wiring and fuses;
- every safety input is calibrated and its fault response was forced safely;
- the turbine is restrained in a suitable outdoor/test-cell exclusion zone;
- fire suppression, hearing/eye protection and remote observation are ready;
- another competent person is present where the risk assessment requires it; and
- the physical emergency stop was tested immediately before the attempt.

Stop for any unexpected temperature, RPM, oil, vibration, fuel, wiring, actuator or controller behavior. Do not continue merely because the ECU has not declared a fault.

## Part 16: Operate, back up, update and diagnose

### Normal operation

Observe the engine itself, independent instruments and dashboard. Do not rely on Wi-Fi or a browser remaining connected. After a run, inspect the event log and session CSV for maximums, faults and sensor dropouts.

### Dashboard readings and display scales

Numeric readings use normal text (white in dark themes) or red at the configured critical boundary. Sensor bars are green and output bars blue; configured speed, temperature, pressure and torque limits also provide approach colours and limit markers. Health dots show sensor usability. A red number can be advisory only when its protection is disabled—it does not prove automatic shutdown is enabled. See [Dashboard warning setup]({{ '/guided-builds/basic/#limits' | relative_url }}).

Continuous sensor cards also show a labelled display bar and up to 30 recent valid samples at 1 Hz. Select the scale below a pressure, voltage, current, flow, thrust, torque or additional-input bar to set a fixed Low/High range or restore auto scaling. This browser-only view does not change calibration or protection. Sensor faults clear the trace; switches stay as On/Off indicators. See the [oil-pressure example]({{ '/guided-builds/basic/#limits' | relative_url }}).

### Fault acknowledgment and reduced-power start

Switch faults name the configured input and link to its Hardware assignment and relevant protection. A latched run fault requires acknowledgment. When the stopped ECU is ready, **START** first offers acknowledgment, verifies a fresh Standby state, and then opens the separate start review. Clearing the fault does not start the engine. With one eligible required sensor unavailable, that review offers **Start Reduced Power**. Actual switch trips and unrelated interlocks are not silently bypassed.

**Fullscreen** on the Dashboard requests browser fullscreen where supported, including compatible Android browsers. Browser permissions or platform limitations may prevent the request. Exit with the same button or the browser's fullscreen control.

Output cards show actual commanded demand and current command owner. A configured idle/governor target is explicitly labelled as configured. The oil card's **run minimum** is the lowest measured healthy running pressure, not a saved shutdown threshold. Unused startup presets are not shown as active commands. The throttle-feedback warning appears only when the runtime limiter actually holds an attempted increase.

### Recording capacity

Select the channels you need on **Log** and use its capacity estimate for the chosen interval. The 2.7.1 N8R2 image supports exactly 2 MB of Quad PSRAM and can use up to 1 MiB for temporary recording; larger PSRAM capacities are not used. Other boards retain the internal buffer. Extra recording RAM does not increase flash-log storage.

### Backups

Download a complete engine file before major changes and every update. It contains hardware, calibration, sequences, controllers and Wi-Fi credentials. Store it securely and remove credentials before sharing. Logs are separate downloads.

1. Open **System → Maintenance → Backup & restore**, then select **Download backup**. Confirm the `.json` file appears in your browser's Downloads; a download-started message alone is not a saved backup.
2. To restore, isolate load power, stop all tests and keep the ECU in **STANDBY or FAULT**. Download the current setup first if you may need it again.
3. Select **Upload & restore…**, choose the complete engine file for this board/profile and review what will be replaced. **Restore and reboot** replaces the setup and restarts the ECU; current event/session logs remain separate on the ECU.
4. Rejoin the restored Wi-Fi network if its name or password changed. Reopen `http://192.168.4.1`, inspect Hardware, Controllers, Calibration and Sequence, and repeat dry checks before using outputs.

{% include build-screen.html file="engine-backup-restore" step="Find the complete engine-file controls" alt="System Backup and restore card with Download backup and Upload and restore buttons, including the standby or fault requirement." caption="This card restores the whole setup, not only the page you are viewing. A browser-only Dashboard scale is not part of the engine file." %}

### Updates

Use **Update and keep my setup** for a working controller. Use clean install only for a blank board, deliberate erasure or recovery. Do not interrupt power while firmware or web assets are being installed. Read the [release notes](https://github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU/releases) first. The current tool checks both restarts automatically after one initial Wi-Fi confirmation. If a final check is interrupted, reconnect and retry verification; that action does not upload the files again.

### Useful fault report

Record the board target, OpenTurbine version, fitted channel list, engine state, active sequence block, exact expected behavior and exact observed behavior. Include sanitized engine backup and logs where appropriate. In the Setup Tool, use **Show details**, **Copy log** or **Open folder** to find the support log. Completed Wi-Fi updates save `update_log.txt` beside the engine-file backup under Documents → OpenTurbine → Backups. Operations without a backup save it under `%LOCALAPPDATA%\OpenTurbine\SetupTool`. The complete engine file includes Wi-Fi credentials; keep it private.

Use [symptom-based troubleshooting]({{ '/troubleshooting/' | relative_url }}) or open [Setup Help](https://github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU/issues/new?template=setup_help.yml). Do not share Wi-Fi credentials or sensitive installation details publicly.

<p class="guide-return"><a href="#guide-contents">Back to contents</a></p>

<p class="document-nav"><a href="{{ '/get-started/' | relative_url }}">Get Started</a><a href="{{ '/hardware/' | relative_url }}">Hardware quick reference</a><a href="{{ '/troubleshooting/' | relative_url }}">Troubleshooting</a></p>
