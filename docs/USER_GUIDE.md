# OpenTurbine user guide

OpenTurbine is an open-source ESP32 turbine engine controller with a built-in web interface. It is intended for experimental turbojets, APUs, generators, turboshafts, turboprops, and other small turbine installations.

Configure only fitted hardware, then its controllers, calibration and sequences. Verify suggested values against the actual hardware; examples are not engine settings. For illustrated setup, use the [guided builds](https://elia179.github.io/OpenTurbine-ESP32-Gas-Turbine-ECU/guided-builds/).

> **Experimental engine control software:** A turbine can cause fire, burns, overspeed failure, fuel spray, projectiles, hearing damage, and death. OpenTurbine does not know the safe limits of your engine. You must verify every limit, output direction, shutdown path, and sequence on a safe test stand before introducing fuel.

## Download and install

### From your browser

**[Open the browser installer](https://elia179.github.io/OpenTurbine-ESP32-Gas-Turbine-ECU/install/)** in a current version of Chrome, Edge, Opera or Firefox (151 or newer) on a Windows, macOS or Linux computer. Safari, iPhone and iPad cannot connect to USB boards.

1. Connect an ESP32 or supported ESP32-S3 board by USB.
2. Select **Find my board** and choose it in the browser's list.
3. If the board already runs OpenTurbine, choose **Update and keep my setup**. The page saves a copy of the setup to your Downloads folder, and you can skip the next step.
4. For a fresh installation, choose the board, your official OpenTurbine PCB revision or **My own PCB** with its `.otpcb.json` file. Confirm the erase. This deletes everything on the board, including settings and calibration.
5. Join the Wi-Fi network that the page names and open `http://192.168.4.1`. Fresh defaults have no Wi-Fi password until you set one.

The page writes the files of the official release and has the board confirm them. An older version is available from its **Version** list. Going back to an older version means starting fresh, because it may not understand the setup of a newer one.

### With the Windows Setup Tool

Use the Setup Tool for guided USB driver help, or for a guided Wi-Fi update with an automatic backup.

**[Download OpenTurbine Setup Tool](https://github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU/releases/download/v2.7.16/OpenTurbineSetupTool.exe)**

This is the tool from release 2.7.16. It downloads the newest OpenTurbine by itself. Do not use the tool from release 3.0.0, because Windows Smart App Control blocks it.

1. Connect an ESP32 or supported ESP32-S3 board by USB.
2. Open `OpenTurbineSetupTool.exe`.
3. Choose **Clean install / reinstall**. This USB path erases the selected board and is correct for a blank board or an intentional fresh installation on an older board. If the older board still works, first download its complete engine file from **System → Maintenance → Backup & restore**; the clean-install path cannot recover erased settings.
4. Select the detected board. For a clean install, choose **Development board** for the normal GPIO workflow, a compatible bundled **Official OpenTurbine PCB**, or **Custom PCB profile** for a chip-specific profile supplied with a PCB design.
5. Review the selected chip, COM port and hardware profile, then choose **Erase board and install** at the final confirmation. The tool checks the board again before erasing and reports checking, erasing and writing/verification separately.
6. After installation, join the board's Wi-Fi network (**OpenTurbine**, or the profile ID such as `openturbine-s3-20261125` on a PCB) and open `http://192.168.4.1`. Fresh defaults have no Wi-Fi password until you set one.

For normal upgrades, choose **Update and keep my setup**. That Wi-Fi path saves a complete engine-file backup and updates firmware and web pages without resetting the existing setup. The tool checks both restarts, the firmware version, the dashboard files, and the saved engine setup against the backup. If Windows leaves the board network, reconnect when prompted. **Retry final verification** repeats the checks without uploading again.

When you save settings in the browser, the page indicates when the ECU will restart. Calibration has a Save control in each relevant card. If a save response is interrupted, the page checks the stored fields on the same ECU. A save marked **Unconfirmed** leaves the edits open for you to check before retrying.

To restore an engine file, open **System → Maintenance → Backup & restore**. Review the engine name and both boards before confirming. A file with an unknown source board can still be restored. If the file came from a different chip, review its GPIO assignments. The ECU validates the submitted configuration and the page checks it after the restart.

If a requested download says **Not Found**, that release asset is not published. Do not download an installer offered by an unrelated third party. Official releases belong at [github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU/releases](https://github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU/releases).

### If Windows blocks the installer

The current installer may be unsigned or may not yet have Microsoft download reputation, so Microsoft Edge, Chrome, or SmartScreen may warn about a new or uncommon application.

Only continue when you used the official OpenTurbine download link above. In SmartScreen choose **More info → Run anyway**. If a browser blocks the download, open its Downloads panel and choose to keep the file. Do not disable Windows security globally for OpenTurbine. On a work or school computer, ask the administrator.

**Smart App Control** in Windows 11 is stricter. It blocks the tool with a message that an application control policy blocked the file, and it offers no **Run anyway**. Windows has no exception for a single app, and the tool is not signed yet. You can:

- [install from your browser](https://elia179.github.io/OpenTurbine-ESP32-Gas-Turbine-ECU/install/), which needs no program, or
- update an ECU that already runs OpenTurbine in the browser, as described below.

#### Update in the browser without the Setup Tool

This keeps your setup. The engine must be in STANDBY, with fuel and ignition isolated.

1. On the release page, download `OpenTurbine_Recommended.zip` and extract it.
2. Join the ECU Wi-Fi, open **System → Backup and restore** and select **Download backup**.
3. Find the folder for your board: `esp32dev` for a classic ESP32, `esp32s3dev` for an ESP32-S3 and OpenTurbine PCB V2, `esp32s3n8r2` for an N8R2 module and OpenTurbine PCB v1.0.
4. In **System → Manual update**, choose `firmware.bin` from that folder under **Firmware image**. Keep the power on and wait for the restart.
5. Reload the page. Under **Web UI assets**, select all twelve `.gz` files in the `web_assets` folder together.
6. Reload again and check the version and your setup before you use the engine.

Normal installation does not require understanding checksums or file hashes. The Setup Tool automatically verifies the firmware package it downloads. Releases also include `.sha256` files for developers and users who deliberately want optional advanced verification.

If a USB driver is missing, the tool identifies the connected CP210x or WCH bridge and opens the matching official vendor download page. Install that vendor driver yourself, reconnect the board, then choose **Try again**. The tool does not install drivers silently. A busy COM port may instead mean a serial monitor or another program is using it.

### Manual PlatformIO installation

Developers and users comfortable with PlatformIO can install manually:

```bash
git clone https://github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU.git
cd OpenTurbine-ESP32-Gas-Turbine-ECU
python tools/build_web_sources.py
python -m pip install -r tools/requirements-web.txt
python tools/gzip_data.py

# Classic ESP32:
pio run -e esp32dev -t upload
pio run -e esp32dev -t uploadfs

# Or the supported ESP32-S3 DevKitC-1-compatible target (8 MB or larger flash):
pio run -e esp32s3dev -t upload
pio run -e esp32s3dev -t uploadfs
```

Use only the environment matching the board. The filesystem upload is required because it contains the web interface. Specify `--upload-port` when automatic port detection chooses incorrectly. A partition-table change requires both firmware and filesystem installation over USB.

### Development boards and PCB profiles

Choose the PCB revision in the installer. [OpenTurbine PCB V2](../pcb_profiles/official/openturbine-s3-20261125.md) uses DRV8353S drivers and an ESP32-S3 build for 8 MB flash without a PSRAM requirement. [OpenTurbine PCB v1.0](../pcb_profiles/official/openturbine-s3-20261102.md) uses DRV8350S and the N8R2 firmware. Select Development board for a bare module, using the N8R2 option only when that module is fitted.

A development-board install leaves the dedicated PCB-profile partition erased. Hardware setup then works exactly as the normal manual workflow: choose electrical interfaces, GPIOs, buses, addresses, polarity, and calibration.

A PCB-profile install stores an immutable, chip-specific description of the soldered hardware during the USB clean install. In Hardware, you still add engine purposes such as N1, TOT, throttle input, starter, or oil pump, but **Connected to** offers only compatible labelled connections from that PCB. Internal chip addresses, shared PCB buses and fixed electrical polarity remain profile-defined. Exposed GPIOs and unused UART pins retain their normal supported functions. Choose the connector once, then its compatible signal type; calibration and operating ranges remain user settings.

A fresh or factory-reset OpenTurbine PCB installation prefits Start and Stop to their matching connectors with pull-ups enabled. Other engine connections start unassigned. Status and Fault LED connections default to their matching indicator functions and are configured in the normal indicators section. Choose each connector once, then select a supported signal type inside its card. The web interface remains available for commissioning, while START stays locked until a required Stop input has been assigned and the resulting engine setup passes validation.

The profile describes what the PCB was designed to contain; live device discovery reports whether supported I²C chips are actually responding. Known onboard connectors can be configured while their chip is offline; the unavailable warning remains visible and no readings or output operation are implied. External I²C devices must be detected before new assignments. Existing unhealthy assignments remain visible and editable. A damaged, wrong-chip, or unrecognized profile locks START instead of falling back to unrelated development-board pins.

Factory reset and Wi-Fi firmware updates preserve the PCB profile. Installing, changing, or removing one requires a USB clean install. A complete engine file containing profile-backed hardware can only be restored to the same PCB profile ID and revision. Custom profile authors should use [`pcb_profiles/README.md`](../pcb_profiles/README.md), validate the source file, and still provide electrical pull resistors that keep dangerous outputs safe during reset and bootloader operation.

The Hardware board summary has **Connector guide & electrical limits**. ADC 1–8 accept 0–5 V signals; OUT 1–6 are buffered 5 V control signals; PWM 1–6 switch VIN positive. Bare GPIO/UART connections use 3.3 V logic. The guide also explains IN connectors, thermocouples and bias resistors. Maximum load current requires assembled-board electrical and thermal qualification; the prototype driver protection is not a measured amp limit.

## What you need

### To install and explore without running an engine

- Windows, macOS or Linux computer for the browser installer
- ESP32 development board with at least 4 MB flash, or an ESP32-S3 DevKitC-1-compatible board with at least 8 MB flash
- Data-capable USB cable
- A phone or computer with Wi-Fi and a browser

You can explore the web interface and configure hardware without connecting fuel, ignition, pumps, or a turbine.

### Before a fueled turbine test

The exact equipment depends on the engine. At minimum, a real installation needs:

- An ECU board and a stable power supply sized for every connected load
- A controllable main fuel output: pump/ESC, metering actuator, or equivalent
- A positive fuel shutoff method appropriate to the installation
- An ignition system
- A safe starting method: starter motor, air starter, or external air source
- Lubrication hardware required by the engine, including oil and scavenge pumps where applicable
- A physical emergency fuel/power stop independent of the browser
- Proper wiring protection, fusing, grounding, connectors, and flyback suppression
- A restrained outdoor test stand, exclusion zone, hearing/eye protection, and suitable fire suppression

OpenTurbine can execute a purely timed sequence without sensors, but that is **not a recommendation for a fueled test**. For a responsible first run, fit feedback that can detect the failures relevant to your engine. Usually this means:

- N1/core RPM for gas-generator overspeed protection and, on a two-shaft engine, a separate N2 pickup for power-turbine overspeed protection
- TOT/EGT or TIT for over-temperature and hot-start protection
- Oil pressure when the engine uses a pressure-fed lubrication system
- A combustion indication such as flame sensing, RPM behavior, or EGT behavior

Sensor type and location matter. A safe value at one station may be unsafe or meaningless at another. Use the engine manufacturer’s information, sensor datasheets, mechanical gauges, and controlled bench data.

## Electrical and wiring basics

OpenTurbine assigns pins from the Hardware page, so there is no single universal wiring diagram. The Hardware page’s pin list and conflict checker are authoritative for the selected ESP32 target. The rules below explain how the common connections work.

### Before connecting anything

1. Disconnect fuel, ignition energy, starter power, pumps, and other high-current supplies.
2. Power the ESP32 from a clean regulated supply within the board manufacturer’s limits.
3. Confirm every external signal voltage with a meter before connecting it to a GPIO.
4. Join logic grounds unless an interface is intentionally isolated.
5. Keep sensor wiring away from igniter, starter, pump, and motor wiring.
6. Fuse load supplies and use wire/connectors rated for starting and stall current.

ESP32 GPIO is **3.3 V logic and is not 5 V tolerant**. A sensor advertised as “0.5–4.5 V” cannot connect directly to an ADC input; use a correctly calculated divider or signal conditioner that keeps the ECU pin at or below 3.3 V under every fault and supply condition.

### ESP32 pin rules

| Target | Analog inputs | Important restrictions |
|---|---|---|
| Classic ESP32 | Use ADC1 GPIO 32–39 while Wi-Fi is active | GPIO 34–39 are input-only. GPIO 6–11 are normally connected to internal flash. Avoid boot-strapping pins unless the external circuit cannot disturb boot. ADC2 is not reliable while Wi-Fi is active. |
| Supported ESP32-S3 DevKitC-1-compatible board | Use ADC1 GPIO 1–10 | GPIO 19/20 are native USB D−/D+. GPIO 22–25 are not implemented. GPIO 26–32 may be flash/PSRAM connections. The universal image needs at least 8 MB flash and does not require PSRAM; verify the exact module and use only Hardware-page choices. |

Never copy a classic ESP32 pin number into an S3 installation without reselecting the target and pins in Hardware.

### Shared I²C devices

OpenTurbine scans its configured SDA/SCL bus at startup and rechecks it while running. You can add any input or output as a draft to explore its settings before wiring the hardware or enabling a bus. In PCB mode, choose **Add unassigned card** to explore first. Save stays unavailable until required connections and settings are complete. Selecting a new external TCA9554, TLA2528, or NAU7802 assignment requires that device to respond. Detection does not guess a turbine function: choose what the card measures or controls, then select its device and channel.

On a development board, **Shared sensor buses** initially shows a compact
Enabled/Disabled summary. Choose **Edit buses** only when fitting or changing
I²C/SPI hardware. The expandable supported-device note lists current bus chips;
DS18B20 is also listed there for clarity, but it uses its own OneWire GPIO rather
than the shared I²C/SPI pins. A flashed PCB profile owns bus wiring and presents
it read-only.

- **TCA9554** adds eight on/off inputs or outputs. Polling always works. When at
  least one TCA9554 input is installed, its first Hardware card offers one
  optional shared open-drain INT GPIO; multiple TCA9554 input devices may share
  that pulled-up line.
- **TLA2528** adds eight analog inputs. Enter its real reference/supply voltage, valid voltage window, physical scale, and optional input filtering.
- **NAU7802** adds two bridge/load-cell channels. One chip can measure thrust and torque together when each uses a different channel; both channels share gain and sample rate.
- If a device stops responding, its saved assignments remain visible as **Disconnected**, but readings become unhealthy and unavailable.
- A disconnected device card offers **Remove device and assignments** to clear all of its channels, bindings, simple controls, and newly invalid controller/safety dependencies in one reviewed operation.

Native ESP32 GPIO is strongly recommended for fuel, ignition, starter, shutdown, and other safety-related outputs. If a TCA9554 or its bus is disconnected, the physical expander output may retain its last latch state. OpenTurbine blocks START when an engine-affecting expander output is unavailable and faults an operating engine on loss, but software cannot force a disconnected chip to change state. Use independent hardware shutdown and power isolation.

### Power and high-current outputs

An ESP32 pin is a logic signal, not a pump, starter, solenoid, relay-coil, glow-plug, or igniter power source.

```text
ESP32 output -> suitable gate/driver/ESC input -> actuator
ESP32 GND    -> driver/ESC signal ground
Load supply  -> fuse -> driver/ESC -> actuator
```

- Use a logic-level MOSFET driver, protected automotive driver, relay module with a valid 3.3 V input, or appropriate ESC.
- Fit flyback suppression across DC relay/solenoid coils unless the chosen driver already contains it.
- Keep motor and ignition current out of the ESP32 ground path. Use a deliberate grounding layout and adequate conductors.
- Verify active-high/active-low behavior with the load power disconnected first.
- Direct ignition-coil drive requires a proper current-limited switching stage. Never connect an ignition coil directly to the ESP32.

In **Hardware → Igniter behavior**, a GPIO or I²C relay uses **Simple on/off** to switch an external ignition module. A PWM igniter also offers **Dwell / rest PWM cycle**. **Current-limited coil dwell** uses coil-current feedback to end charging early, with the dwell time as the maximum. The OpenTurbine S3 board with the shuntless DRV8353S profile supports timed PWM dwell with a suitable ignition stage.

**Add mirrored output** creates another physical signal that follows the same
logical command. Use it for two separate igniters, pumps, valves, indicators,
or driver inputs that must act together; each mirror keeps its own pin, driver
type, polarity, endpoints, and current protection. It does not make two power
stages safe to wire in parallel. Parallel MOSFET/driver outputs only when the
hardware manufacturer explicitly supports current sharing; otherwise give each
load its own correctly rated driver or use one suitably rated stage.

### Servo or ESC output

```text
ESP32 configured servo/ESC output -> signal
ESP32/ECU ground                  -> signal ground
Separate suitable supply         -> servo/ESC/load power
```

Do not assume the ESC’s BEC is suitable for the ECU or that two power sources can be paralleled. Verify pulse endpoints and direction with fuel disconnected.

### Analog pressure, flame, torque, flow, or voltage sensor

For a typical three-wire analog sensor:

```text
Sensor supply -> correct regulated sensor voltage
Sensor ground -> ECU sensor ground
Sensor output -> ADC1 pin through required divider/filter/protection
```

- Confirm whether the sensor output rises or falls with the measured value.
- Confirm its output range at the ECU pin, not only at the sensor connector.
- A 5 V-powered 0.5–4.5 V pressure transducer normally needs scaling before the ESP32.
- Capture zero with the real plumbing depressurized, then calibrate against a trusted gauge/reference.
- Battery/bus measurement always needs a divider and suitable over-voltage protection.

### Potentiometer throttle or idle input

```text
Potentiometer end 1 -> 3.3 V
Potentiometer end 2 -> GND
Potentiometer wiper -> configured ADC1 pin
```

A value around 10 kΩ is commonly practical. Check noise and current on the actual installation, then capture both endpoints on **Calibration** before the first run. An input that still has the full 0–4095 range treats a reading at the very end as a lost signal, which can cut the fuel. START shows a warning until it is calibrated.

### Pulsed throttle or idle input

Use **RC receiver pulse input** in Hardware when demand is encoded as pulse width in microseconds. Use **PWM duty measurement input** when demand is encoded as the percentage of time the signal is high. Both use a 3.3 V-compatible digital signal with a shared ground.

On **Calibration**, hold each position while using **Capture Min** and **Capture Max**, then **Save**. The live reading shows pulse width or duty, and the position shows the mapped 0–100% demand. You can enter 0% and 100% duty endpoints manually in Hardware. The ECU treats a steady low or high level as signal loss, so verify that your source keeps pulsing throughout its usable travel.

For an input configured as **Pulse / frequency input**, the same capture steps show and save the endpoints in Hz. For a digital idle switch, Calibration shows its state and mapped demand. Configure switch polarity on Hardware.

### N1/N2 RPM sensor

OpenTurbine expects a clean pulse signal and the correct pulses-per-revolution value.

```text
Hall/conditioner output -> configured RPM input
Sensor ground           -> ECU ground
Sensor supply           -> voltage required by sensor
```

- The GPIO must never receive more than 3.3 V.
- An open-collector/open-drain sensor needs a pull-up to 3.3 V. A suitable GPIO can use **Hardware → N1/N2 Speed → Input bias → Pull-up** instead of an external resistor on short bench wiring. Internal bias is weak; verify pulse edges at the highest required rate and use external bias/conditioning where needed. Classic ESP32 GPIO 34–39 have no internal pull-up/down; Hardware greys out both internal-bias controls on those pins and explains the required external bias. ESP32-S3 uses its own pin capabilities: its exposed GPIOs, including GPIO46, support internal pulls, so the Classic restriction is not applied to S3. Push-pull outputs normally need no bias; a pull-up is not a level shifter.
- A magnetic pickup normally needs a dedicated zero-crossing/comparator conditioner; do not connect an unbounded pickup waveform directly.
- Set pulses per revolution from the actual target geometry and verify displayed RPM with an independent tachometer before enabling overspeed protection.
- N1 and N2 are independent shafts with independent limits. Never copy an N1 limit into N2, or vice versa, unless the engine manufacturer explicitly specifies that value for that measurement point.
- Test each input from zero through its expected operating range. A plausible idle reading alone does not prove the pulses-per-revolution setting is correct.
- The default 5 µs PCNT glitch filter rejects very short electrical spikes without discarding legitimate turbine-speed pulses. Increase it only for a measured noise problem and verify the resulting maximum readable pulse frequency.
- The PCNT plausibility ceiling is automatic at twice the applicable hard N1 or N2 shutdown speed. There is no separate sensor-maximum field to keep synchronized.

### TOT/EGT or TIT thermocouple

Thermocouples connect to a supported converter module, not directly to the ESP32. On the Hardware card, choose the actual **Sensor interface**: analog temperature transmitter, MAX6675, MAX31855, or MAX31856. A turbine-gas TOT/EGT or TIT card intentionally does not offer low-temperature NTC or DS18B20 interfaces.

In development-board mode, open **Hardware → Shared sensor buses → Edit buses**, near the end of the page, enable **shared SPI bus** and select SCK, MISO, and optional MOSI once. Each thermocouple card then asks only for its own CS pin. In PCB-profile mode those common pins come from the flashed board profile and are read-only.

```text
Thermocouple -> converter module
Converter CLK/MISO/(MOSI) -> configured ESP32 SPI pins
Converter CS              -> its configured chip-select pin
Converter GND             -> ECU ground
Converter supply          -> module-compatible supply
```

- Several SPI temperature modules may share CLK, MISO, and MOSI, but each requires its own CS.
- MAX31856 requires MOSI because the ECU configures and verifies the chip.
- The shared bus must be enabled before an SPI device can be added. SCK and MISO are required; MOSI becomes required when a MAX31856 is fitted. Each device's CS must remain unique.
- Match thermocouple type, polarity, connector metals, and extension wire.
- Mount the probe at the temperature station whose limit you are configuring.

### NTC or other analog temperature sensor

The built-in NTC datasheet mode assumes:

```text
3.3 V -> fixed pull-up resistor -> ADC pin -> NTC -> GND
```

Enter the real pull-up resistance, NTC R₀, and beta value. For another analog circuit or sensor curve, use four well-spaced known-temperature points on Calibration instead.

Changing the temperature sensor interface clears its saved calibration curve. After fitting the new sensor, enter its electrical settings or calibrate it on **Calibration**.

### Torque, thrust, and load-cell sensors

The primary **Torque** Hardware card offers one Sensor interface selector: **Analog 0–3.3 V transmitter**, **TLA2528 analog channel**, **HX711 load-cell amplifier**, a detected **NAU7802**, or **shaft torsion by phase difference** using two conditioned square-wave pickups. The I²C choices require the shared bus and detected device. Add repeatable **General / additional torque** cards for separately named measurements; they do not replace or combine with primary shaft torque or its power calculation. Thrust supports conditioned local/TLA2528 analog transmitters, HX711 load cells and NAU7802 bridge channels. Its Sensor interface selector does not require I2C when using ADC or HX711. An HX711 requires two GPIOs: DOUT is an ECU input and SCK is an ECU output.

**Multi-point thrust calibration (optional).** In Calibration → Thrust, remove all load and select **Capture zero**. Apply a known load, wait for a steady reading, enter the load and unit, then choose **Add intermediate load**. Repeat for up to four increasing loads. Apply the largest known load, enter it and choose **Capture known load & save**. To start over, unload and capture zero again. For ordinary two-point calibration, skip the intermediate loads.

Local ADC and TLA2528 transmitters save a piecewise linear curve in newtons. Outside the measured range the nearest segment is extended. HX711 and NAU7802 save a single least-squares scale through the measured zero. Individual bridge samples are discarded after saving. Check zero and a separate known load before relying on the reading.

For a NAU7802, use Calibration to capture unloaded zero and a known force/mass. Thrust is stored in newtons. Torque uses the calibrated force multiplied by the entered perpendicular lever arm in metres and is stored in newton-metres. The known-load wizard accepts N, kg mass, g, kgf, or lbf and converts them to canonical newtons. Conditioned analog transmitters use the normal linear or advanced sensor-curve calibration. Do not treat default scale or zero values as a calibration.

For **shaft-torsion phase-difference torque**, fit a conditioned 3.3 V square-wave reference pickup and a matching torque/phase pickup. They occupy two subcards inside Torque and share the ESP32 MCPWM capture timer; do not connect an unconditioned VR signal directly. Enter the effective pulses per shaft revolution for each pickup separately, including any wheel or gearing multiplier. The two counts must match: this estimator pairs corresponding rising edges one-to-one. Unequal unindexed wheels cannot be made valid by adjusting a single phase-zero value; they need an index or per-tooth mapping and are rejected as torque inputs. With the shaft rotating at verified zero load, capture the running phase zero in Calibration; then apply trusted known torque while it keeps rotating to calculate shaft degrees per Nm. Static tooth alignment is not a valid calibration. If the engine is RUNNING, the two captured values are staged in the current browser tab; stop the engine and use **Save captured calibration in STANDBY** to apply them. Calibration is never changed mid-run. Alternatively enter a previously measured running zero and signed shaft sensitivity directly on Hardware. Calibration uses shaft angle rather than time delay, so it remains valid as speed changes. The phase pickup losing pulses invalidates torque; a healthy reference still provides RPM.

The reference is **torque-only by default**. Choose exactly one optional speed use in the reference subcard: **N1 speed**, **N2 speed**, or **Torque shaft speed**. When the pickup supplies N1 or N2, select **N1 RPM** or **N2 RPM** in Controllers and Sequence. **Torque shaft speed** is a named RPM input available to the dashboard, controllers, rules, logging, and sequencer conditions. Each choice uses the same reference pickup. A shaft that already has an N1/N2 speed card cannot be selected, and fitting another card for a selected N1/N2 shaft is blocked. Selecting any speed use enables shaft-power calculation from torque and the measured reference RPM. With all three off, OpenTurbine reports torque only and skips shaft-power calculation. Existing torque logging and protection use the same torque reading as the other torque interfaces.

### Shaft speed from an analog transmitter

For N1, N2, or an additional shaft speed wired to the ECU ADC or a TLA2528, enter the transmitter’s offset and mV per RPM on **Hardware**, or capture two known RPM readings on **Calibration**. Use an independent tachometer for the reference readings and verify the result at another speed. For a pulse pickup, enter pulses per revolution on **Hardware**.

### DS18B20 temperature sensor

Connect VCC to the sensor’s supported supply, GND to ECU ground, and DATA to the configured pin. A typical three-wire installation uses about a 4.7 kΩ pull-up from DATA to 3.3 V. Avoid parasite-power wiring for a noisy engine installation.

The default is 10-bit resolution, which provides a much faster conversion than 12-bit while retaining adequate low/medium-temperature resolution. Higher resolutions remain selectable when slower updates are acceptable.

### Current sensor

Route the measured conductor through or across the current sensor as its manufacturer specifies. Connect the sensor’s conditioned output to an ADC1 pin and keep it within 0–3.3 V. Calibrate using zero plus a trusted current measurement, or enter datasheet zero voltage and mV/A sensitivity measured at the ECU pin.

### Start, stop, arm, and other digital inputs

Wire switches according to the configured active level. A common active-low arrangement is:

```text
Configured input -> switch -> GND
```

with a pull-up keeping the released input high. For long/noisy wiring, use suitable filtering, shielding, transient protection, and a fail-safe circuit. The physical STOP must be tested independently and should remove fuel or actuator power even if the ESP32 or software is unavailable.

**Chip detector** and **Differential pressure switch** are ordinary named switch purposes. Their state is available for display, logging, rules, and sequence conditions with Hardware polarity and built-in 20 ms contact debounce. Neither purpose requests shutdown automatically; configure any desired response explicitly.

All switch inputs use the same fixed 20 ms debounce; there is no debounce adjustment. In Controllers, oil-pressure switch protection and custom ON/OFF controllers have a separate **confirmation time**. The logical condition must remain true continuously for that time; returning to normal, unavailable feedback or stopped monitoring resets it. Zero adds no confirmation delay after debounce. Each custom controller has its own timing. Oil-switch protection uses the oil protection card's confirmation field; contact filtering is not a fault-confirmation setting in Hardware.

## First setup

On phones and narrow screens, use the bottom bar for **Dashboard**, **Hardware**, **Sequence** and **Tools**. Open **More** for **Calibration**, **Controllers**, **Log** and **System**. On wider screens all eight pages are at the top.

On **Dashboard**, the engine status and controls sit above the readings. Scroll to the bottom for **Edit cards**, **Reset peaks** and display settings.

In **Hardware**, use the section links on narrow screens to jump to outputs, communications or buses. Select a device row to see its settings and usage. In **Sequence**, **Add block** opens the new step at the end of the sequence. Select a numbered step to open its settings and actions. Drag the grip to change its position. In **Tools**, select the test name to edit its settings. **Run** starts the test confirmation.

Work by task rather than visiting every tab once. Follow this order with hazardous load power isolated:

1. **Hardware** — add the actual devices, select interfaces and resolve connection conflicts.
2. **Calibration / Dashboard** — verify and calibrate each measurement before using it for automatic control.
3. **Tools / actuator calibration** — prove output polarity and safe states, then measure usable pump ranges on a suitable isolated rig.
4. **Controllers** — define output ownership and targets. Save, then open **Safety** to configure independent protections.
5. **Sequence** — configure ordered transitions, finite waits and the handover to normal control.
6. **Dashboard / Tools** — prove normal dry operation, STOP, timeouts and configured failure responses.
7. **System** — save a complete engine-file backup at the verified milestone. Set identity/Wi-Fi security early; revisit runtime and communications when needed.

The screen-by-screen reference below explains alternatives. The illustrated [guided builds](https://elia179.github.io/OpenTurbine-ESP32-Gas-Turbine-ECU/guided-builds/) provide one cumulative path.

Settings that cannot apply to the fitted hardware are hidden or ghosted in normal use. Controllers and System open in **Configured system**, showing everything that can affect the fitted turbine. **Explore all features** exposes every hardware-dependent value for advance planning: amber-bordered tuning values can be edited and saved, but remain inactive until their stated sensor, output, or controller prerequisite is configured in Hardware. Enable switches and choices that name missing hardware stay locked, so browsing or preparing values cannot arm a feature unexpectedly. **Changed** reviews pending edits; search also finds unavailable features. Select **Search or filter** at the top of Controllers or Safety to show the search box and these views.

## Complete first-time procedure

This is the literal path from an unopened board to a dry-tested ECU.

1. **Install the firmware.** Connect the board with a data-capable USB cable and use **Start fresh** in the browser installer or the Setup Tool's **Clean install / reinstall**. Both erase the selected board, so use them only for a blank board or an intentional fresh installation. They detect the ESP32 target; if several connected boards are listed, choose the intended board and confirm the detected target. Choose Development board, a compatible official PCB, or a chip-matched custom PCB profile as appropriate. Wait for firmware, web files, and any selected profile to finish.
2. **Power only the ECU.** Keep every actuator/load power supply disconnected. Leave fuel and ignition energy physically isolated.
3. **Join the ECU Wi-Fi.** A fresh development-board installation advertises `OpenTurbine` with no password. A new OpenTurbine PCB uses its profile ID instead: `openturbine-s3-20261125` on PCB V2 and `openturbine-s3-20261102` on PCB v1.0. Join it and open `http://192.168.4.1`. If you later change the profile id, the Wi-Fi name changes with it.
4. **Acknowledge the safety notice and choose a theme.** Confirm that the Dashboard loads and remains connected.
5. **Set identity and Wi-Fi security.** In System, set a recognizable engine name and an 8–63 character AP password if the ECU should not remain open. Save, let it reboot, then reconnect using the new network name/password.
6. **Configure one device at a time.** In Hardware, select the correct target, enable only fitted devices, choose electrical types, assign pins, and resolve every warning. Save and reboot.
7. **Verify the saved hardware.** Reopen Hardware after reboot and compare every pin/type with the wiring before applying actuator power.
8. **Check and calibrate inputs.** Power sensors only. Compare raw and engineering readings with independent references; capture throttle endpoints. Do not enable automatic control/protection from an unproven measurement.
9. **Test output signals.** With load energy isolated, use short Tools tests and a meter/test indicator to confirm polarity, endpoints and return to the safe state.
10. **Measure actuator ranges.** On suitable separate pump/flow rigs, use short individual tests and the Calibration wizards to establish reliable minimums. Keep fuel and ignition separated from the engine.
11. **Configure normal control and safety.** In Controllers, select each output's owner, its calibrated feedback/command source, and authority. Save Controllers, then configure independent protection on **Safety**. Review ECU-wide System settings as applicable.
12. **Review sequences.** Confirm startup/shutdown order, finite sensor waits, abort results and output-ownership handover.
13. **Save and reopen.** Verify that the Hardware, calibration, Controllers and both sequence paths retain the intended choices before dry testing.
14. **Test every stop path.** Verify web STOP, physical STOP, loss-of-signal behavior, and fuel shutoff. Do not continue if any stop path is ambiguous.
15. **Run complete dry sequences.** Fuel disconnected, ignition disabled where appropriate, and turbine restrained. Confirm mode/block progress and output order.
16. **Back up the engine file.** Download it from System and store it securely.
17. **Perform the pre-start review below.** Only then plan a controlled fueled test.

### 1. Hardware

Open **Hardware** and describe the actual installation. Do not enable a sensor or actuator merely because it appears in the list.

- Add devices under **Inputs** or **Outputs** and give each a recognizable display name. Controllers and sequences offer those names; their internal references remain stable when you rename a device. You do not need to enter an internal ID.
- Input cards support digital, analog, pulse/frequency, RC PWM and other interfaces appropriate to their purpose. Switch purposes include inhibit-start, emergency-stop request, afterburner arm/command, reduced-power mode, sequence gate and fault inputs. Set **Active polarity** and **Input bias** on the switch card to match its actual wiring; do not assume every switch is active LOW with a pull-up.
- Inventory outputs can be relay, PWM, or servo/ESC. Relay outputs quantize at the driver boundary; PWM and servo outputs preserve the full 0-100% demand used by controllers, sequences, and Tools.
- General valves, bleed valves, purge/start-fuel valves, and air-starter actuators may use relay, PWM, or servo endpoints. The standard air-starter sequence blocks remain deliberately on/off, so a PWM/servo air-starter card moves between its configured 0% and 100% endpoints. Dedicated hard fuel-shutoff and afterburner-shutoff purposes remain relay-only.
- Repeatable outputs with the same role are allowed. For example, `Oil Pump 1` can be the main bound pump while `Oil Pump 2` is controlled by another oil-pressure controller, a simple control, Sequence, or Tools.
- Choose the **AB igniter** output purpose for afterburner ignition; its configured card supplies the corresponding sequence and controller choices.
- Confirm the correct ESP32 target.
- With a flashed PCB profile, select the labelled **Connected to** port instead of a GPIO. An unavailable fixed I²C port means its chip is not responding. You can plan a known onboard connection offline; correct the hardware before expecting it to operate.
- Assign each GPIO once; resolve every conflict reported by the page.
- Select the real electrical output type: relay, PWM, servo/ESC, or other offered mode.
- Open an output card by clicking it or selecting **Edit**. Review its **Safe demand** in **Advanced output settings**. This command applies at power-on. Controllers with activation events also use it on input loss and when they release the output. Where offered, **Use safe demand during fault shutdown** or **Hold output off during fault shutdown** overrides the shutdown sequence for that output. Verify actual electrical behavior at startup and on fault.
- Configure sensor chips and inputs exactly as wired.
- Enable safety functions only after their required sensors are fitted and calibrated.
- Save Hardware and wait for confirmation. A display-name edit can apply in Standby without restarting the board. Changing pin assignments or device types normally restarts it. Wait for the ECU to reconnect, then verify every saved device and pin.

Sequence saves that only change blocks can also apply in Standby. Wait for the saved sequence to become active before starting an engine. Individual logging intervals and Tools test defaults can save in Standby without restarting. The save view reports when a restart is required.

On OpenTurbine PCB V2, a software restart can trip the external driver latch. If the reconnect screen asks for a physical reset, use **RESET (SW1)** or power-cycle the board and verify the two driver statuses in Hardware.

### 2. Controllers and System

Open **Controllers**, which starts in **Configured system**. Begin from the output: confirm what controls it, the relevant mapping or target, local response tuning, and its safety overrides. Use **Explore all features** to inspect future options and **Changed** to review pending edits. Save the controller settings before switching pages. **Safety** has its own search, change review, Save and Discard controls. On narrow screens, open **More → Safety**. Then open **System** for ECU-wide runtime, communications, logging, display, and housekeeping settings. Example suggestions are editable examples only; they are not safe values for your turbine.

Review at least:

- Maximum and minimum running shaft RPM
- Selected engine-temperature source and hard temperature limit
- Temperature warning/pullback margin
- Running oil-pressure target and low-oil shutdown threshold. Startup prime target, minimum pressure before ignition, and no-sensor pump duty are set in the Sequence blocks that use them.
- Throttle opening and closing rate
- Flameout source, EGT loss criteria, and confirmation time
- Pre-start and startup turbine-temperature limits
- Every fitted optional safety threshold

For a two-shaft engine, also review the hard N2 shutdown limit, N2 gradual-pullback points, governor target/band, any N2-based idle target, and the external-cluster N2 warning. OpenTurbine warns when those values do not leave sensible ordering below the hard trip, but the operator remains responsible for the actual margins.

If using multiple oil systems, define each oil loop with its pressure input, pump output, target pressure, deadband, and min/max demand. The first enabled loop feeds primary oil status and cooldown control; additional loops drive their own explicitly selected pumps. A target may be fixed, follow the previous final effective core-fuel demand, or map from N1/N2 shaft speed. Fuel-following deliberately uses the final protected core-fuel command from the preceding control tick, not afterburner fuel. Relay pumps use true on/off pressure hysteresis for accumulator/relief systems; PWM/servo pumps expose proportional minimum and maximum demand. Each enabled oil loop is the single normal owner of its selected pump.

`0` can mean disabled, automatic, or unlimited depending on the field. Read the description beside that specific control.

### Two-shaft N2 protection and governor setup

Treat N2 protection as a chain of separate functions, not one interchangeable RPM setting:

1. **Calibrate the N2 input.** Enter the real pulses per revolution and compare Dashboard N2 against an independent tachometer at several speeds.
2. **Enter Maximum N2 Speed.** This is the independent hard shutdown trip for the free power-turbine/output shaft. Use only an authoritative engine, gearbox, driven-load, or propeller-system limit referred to the same measurement point.
3. **Configure gradual N2 pullback if used.** `Begin N2 Throttle Reduction` should be below `Full N2 Throttle Reduction`, and both should normally be below Maximum N2 Speed. Pullback reduces fuel as the shaft approaches the limit; it is not the shutdown itself.
4. **Configure the governor if used.** The governor target plus its no-correction band must leave operating margin below Maximum N2 Speed. In fuel-control mode the governor adjusts fuel directly and does not cut it below the calibrated minimum reliable fuel output. Calibrate that minimum first, because without it the governor can cut fuel to zero. In propeller-pitch mode it changes propeller load while the operator retains fuel authority.

A Main Fuel or propeller-pitch controller that holds shaft speed can select **Variable input** for its target. Choose **Use idle RPM** when Automatic Idle uses the same shaft. While the controller is active, the low endpoint follows the configured idle RPM up to **Target at input high**. The link below the checkbox opens the Automatic Idle RPM target. The controller uses the saved low target if the matching idle setup is unavailable. Clear the checkbox in the low target field to edit that saved value.
5. **Check other N2 consumers.** An N2-based automatic-idle target and an external-cluster N2 warning should also remain below the hard trip.
6. **Review N2 overspeed in Safety.** Hardware records the fitted N2 input; Safety exposes the enable switch and RPM limit together. START is blocked if the safety is enabled with no fitted N2 source or a zero hard limit.
7. **Prove the shutdown path without fuel.** Apply an N2 test signal first below and then above the configured trip. Verify the ECU enters shutdown/fault and physically removes fuel, ignition, and relevant actuator demand.

The Dashboard N2 gauge uses the configured hard-limit value as its scale, even when N2 overspeed protection is disabled. In that case its colors are a **visual advisory only**: no red shutdown marker is drawn and the ECU does not trip at that value. The gradual governor and pullback settings remain separate. The event list in **Log** records an N2 over-speed fault separately from N1 overspeed only when the N2 protection is enabled.

### Controller and limiter behavior

- **Throttle slew** limits how quickly effective fuel/throttle demand can rise or fall. Verify both directions with the turbine unfueled. Emergency shutdown bypasses normal gradual movement and commands the safe state immediately.
- **N1, N2, EGT, P1, P2, and torque protection** is presented as one expandable card per measurement under **Safety → Engine limits**. Each card keeps gradual fuel reduction beside its independent hard shutdown. The soft point begins intervention. At the full point, strength 1.0 reaches the configured Minimum Fuel During Gradual Protection; lower strength is gentler and greater than 1 reaches the floor sooner. When several are active, the lowest permitted fuel ceiling wins. Gradual reduction lowers the fuel ceiling; it never replaces the hard shutdown.
- **Predictive limit protection** projects N1/N2 speed, P1/P2 pressure, selected TOT/TIT, and torque from their measured rise rates, then begins a gentler approach before the current reading reaches the soft point. Start with reactive/simple behavior unless predictive tuning has been validated on the engine.
- **Sensor timing** is tied to real samples rather than Dashboard/control-loop refreshes. Shaft pulse inputs average over a longer window at low pulse rates and automatically publish faster as speed rises. Pressure, torque, and temperature rates update only when their driver reports a new measurement, so increasing the web refresh rate does not change controller behavior.
- **Automatic Idle Control** trims fuel near idle using one selected N1, N2, P1, or P2 source. N1/N2 speed control is the normal proven approach; P1/P2 control is explicitly experimental. RPM and pressure sources have separate target, deadband, and disengagement values. Switch it off in **Controllers → Fuel-metering support → Idle → Automatic Idle**, then save. An independent Idle Input, a retained startup **Set Main Fuel for Idle** demand, and the Main Fuel controller's **Fuel at minimum throttle** may still impose a fuel floor. Inspect those separately; the pump's minimum reliable command is not an idle-speed target. Verify the selected sensor is calibrated and that disconnecting it enters reduced-power mode without a fuel increase.
- **Automatic N2 speed control** uses proportional fuel, proportional propeller pitch, or deliberate fine/coarse relay pitch. Start response gains low, verify correction direction with a suitable speed-feedback test signal, and increase gains only while watching for hunting.
- **Oil-pressure control** adjusts each explicitly selected pump to its configured fixed, effective-fuel, N1, or N2 pressure target. Its target must remain above the low-pressure shutdown threshold. A relay pump switches fully off/on around its target and deadband; use that only with plumbing designed for two-position pressure control. Sensor failure uses the configured delay and fallback demand; validate that fallback physically.
- **Reduced-power mode** caps throttle after its configured input, an eligible feedback failure, or an explicit standby/tool request activates it. Treat it as a degraded-operation feature, not a substitute for stopping after a mechanical or lubrication fault.
- On proportional **Set Starter** action cards, **Speed change time** controls the transition from the current demand to the new target. The card shows the previous target and, where timing is known, the estimated starting demand and rate in percentage points per second. A ramp continues while the sequence advances. If another starter action arrives early, it takes over from the demand reached at that moment. An overlap warning appears when configured delays leave too little time. A condition wait leaves the handoff timing dependent on when the condition is met.
- **Pulsed Starter Assist** repeatedly applies and releases proportional starter output during `StarterSpin` while healthy N1 remains below its configured threshold. These torque impulses can help Bendix drives and splined couplings engage; once the threshold is reached, normal ramped starter control continues. It needs no runtime arming, never operates in RUNNING, and cancels for that startup attempt if N1 becomes unhealthy. With load power isolated, use the short STANDBY-only Tools test to verify direction and output before a live start.
- **Windmilling oil protection** can run the oil pump in STANDBY while N1 or N2 remains above its threshold. A zero pressure target uses the configured fixed pump output. A nonzero target uses the normal oil-pressure controller, with that pump output as its minimum floor. Verify the selected shaft, mode, and that the pump releases after rotation stops.

### Flameout detection and relight

Flameout can use a flame input, N1 underspeed, or the selected EGT source. EGT declares possible combustion loss when temperature is below the configured threshold and falling, or when it falls faster than the configured rate; the confirmation time must still expire. Select evidence that can distinguish actual combustion loss from a normal throttle reduction. A dedicated flame sensor is preferred where practical.

Automatic relight always requires healthy N1 feedback to prove adequate windmilling airflow and requires the selected ignition output to be fitted. Configure an explicit **Minimum N1 for Relight**: the ECU never fires automatic relight below this speed or below **Minimum Running N1**, whichever is higher, regardless of whether flame, N1, or EGT triggered flameout. A normal combustor typically recovers within 1–2 seconds, which is why the default timeout is 2,000 ms; increase it only from verified engine evidence. The ECU allows up to three automatic relight attempts per run. Configure the timeout and explicit flame/N1/EGT recovery evidence separately. A failed relight proceeds to shutdown. Test relight only on a controlled stand with explicit abort criteria; repeated fuel without ignition can create an explosive accumulation.

The hot-engine interlock checks selected TOT/TIT before START and refuses to begin if it is above **Pre-start EGT Limit**. During STARTUP, the enabled separate startup guard applies its configured immediate and/or sustained trip. With only the sustained trip enabled, the normal TOT/TIT limit does not add an immediate trip. When the separate guard is off, enabled normal overtemperature protection applies during STARTUP as well as RUNNING. This allows a defensible startup allowance without weakening continuous protection. An instantaneous positive EGT-rise rule is intentionally not used because normal light-off produces a rapid rise.

Manual relight and cooldown override are operator tools. They remain subject to fitted-hardware and mode gates but require the same fuel-vapor precautions as a normal start.

In **Sequence → Shutdown → Cooldown**, choose the fitted starter, main oil pump, and scavenge pump independently. The main oil pump starts enabled in new settings. **Keep last oil pump command** hands the last demand into the next step. Pressure regulation stops when Cooldown ends, and the last demand can be zero. For a known coast-down duty, add an explicit oil-pump output card before **Wait for Complete Stop**. Hold START and STOP while Cooldown is active to advance to the next shutdown step.

In **Tools → Settings → Extra Cooldown**, select the fitted starter, oil pump, scavenge pump or cooling fan and set each variable output’s percentage. Relays run fully on. New setups use 40% starter and 30% oil pump where fitted. Older settings inherit the shutdown selections on upgrade. Save and review the outputs on the Extra Cooldown card before starting its timer. Clearing every selection hides the card. These fixed levels apply only to manual cooldown.

In **Wait for Complete Stop**, choose N1, N2, both fitted shafts, or a timer. The speed choices cut main oil early only when every required sensor is healthy and its shaft is at or below the stop threshold. The full delay applies when speed feedback is unavailable. Existing setups default to N1. The card can run a fitted scavenge pump after main oil stops.

### Afterburner installations

Afterburner support is shown only when the corresponding fuel and ignition hardware is fitted. Review the trigger source, arm requirement, ignition method, flame/EGT confirmation, pump range, main-fuel offset, stabilization time, and shutdown order.

The **Confirmation Timeout** starts with the first afterburner fuel command. Any delays after that command use part of the available time, even before the verification card starts. Verified flame-sensor and EGT-rise modes use readings acquired after that command. The sensor edge mode also requires a healthy OFF reading before fuel. Timed mode waits for the configured delay after fuel and the verification card have both started.

The dedicated AB command may be a native analog/RC input or an addressable registry/I2C input. Both use the same normalized command, disconnect guard, Control Rule source, sequence-condition source, and shared RC/PWM signal-loss timeout. If an arm input is required, it remains continuous permission after firing; removing permission starts the configured AB shutdown sequence.

- AB arm grants permission to fire. If the automatic trigger is already held when permission returns, release and assert it again. After a trigger signal drops out, return the recovered input to its inactive position before requesting another fire.
- A 0% analog or throttle threshold still treats the calibrated minimum as released. A command above that minimum requests afterburner.
- A selected request may remain in **Arming** while minimum N1, maximum light-off EGT, throttle, or pre-fuel flame/EGT evidence is not ready. Those are waiting conditions, not failed ignition attempts. Once AB fuel/ignition actually starts, a sequence fault latches until the request is released before retrying.
- Confirm the AB valve and pump close immediately on STOP or fault.
- Use flame confirmation or a defensible EGT-rise method where possible.
- A custom AB ignition sequence must include the explicit confirmation block; select sensor, EGT rise, or the clearly labelled unverified timed mode.
- In flame-sensor mode, loss of the running AB flame for the configured delay (default 1,000 ms) closes AB fuel only. The main engine remains RUNNING.
- A zero stabilization EGT cap disables that protection.
- Test the complete AB shutdown sequence without fuel before any light attempt.

### Dashboard, health indications, and logs

- **Reading colors** apply to both trend and bar cards. A reading turns amber within 10% of an applicable limit and red when it reaches or crosses that limit. The color alone does not mean automatic shutdown is enabled. A recorded peak, control target or display range does not trigger a color change.
- **Health dots:** show whether a fitted sensor is usable. Do not trust a retained reading with a failed health indication.
- **Upper-limit bars:** the configured value defines the scale even with protection off. The bar reaches 90% width at that value, leaving room for overshoot; it becomes yellow by 80% of the value and red at the value. Only enabled protection adds a red shutdown marker. With no configured value, the bar is hidden.
- **Minimum limits:** oil pressure, fuel pressure and battery show the reading and minimum. The number is red at or below the applicable minimum. Tap the oil pressure card to see available pressure targets, the run minimum and settings links. Tap again to close.
- **Sensor bars and trends:** pressure, voltage, current, flow, thrust, torque and additional continuous inputs show a labelled display scale and up to 30 recent valid samples at 1 Hz. Select the scale below a bar to set Low/High in the displayed units, or restore auto scaling. A fixed scale is remembered only in this browser. It is not a calibration, warning or shutdown setting; an off-scale value is labelled **outside view** rather than silently changing the fixed scale. Sensor faults clear the trace. Switches remain On/Off indicators.
- **Temperature:** only the selected primary TOT or TIT source uses the engine-temperature reference; STARTUP uses its configured startup reference.
- **Outputs:** bars show commanded percentage, not verified flow, movement or safety status. Optional sensor cards appear only for fitted sources.

Dashboard indications do not replace independent instruments or physical shutdown-path verification.

**Fullscreen** on the Dashboard hides browser chrome on supported browsers, including Android Chrome. Tap **Exit fullscreen** or use the browser/system exit gesture to leave it. Fullscreen requires a tap and is not automatically restored after navigation or reopening the browser. Unsupported browsers do not show the button.

When you resize or move dashboard cards, each row shares the available width and matches the height of its tallest card. A Wide card occupies its own row. Your saved order stays the same.

**Latest events** lists the current event and the four before it, with the time this browser received each one. A dash means the event was already there when the page opened. The complete record is in **Log**.

In **Edit cards**, use **Graph** on each supported sensor card to select **Sparkline**, **Bar** or **Both**. Normal detail lets you choose. Reduced detail uses a bar and Minimal hides graphs. Choices stay in this browser. Use **Edit cards** to hide unneeded cards or follow a card's limit-setting link. TOT and TIT cards also link to the separate STARTUP EGT limit; both running and startup EGT limits live under Safety → Turbine temperature, beside the overtemperature safety switch that governs automatic shutdown. Saved positive P1, P2 and torque shutdown limits also supply Dashboard advisory scales, markers and approach colours; automatic protection remains independently enabled. Red stripes cover the side of a limit that shuts the engine down: above a maximum, or below an oil-pressure, fuel-pressure or battery minimum. When the shutdown is off, these bars have no stripes and any limit line is yellow. Without a positive limit, automatic or manually selected display range applies. **Arrange cards** switches from the default named groups to one **Your dashboard** section: drag cards by their grip, or focus a grip and use the up/down arrow keys. Engine controls and state, sequence progress, run summaries, the commissioning guide, and auxiliary input/output cards can join this order. START/STOP controls cannot be hidden. The full-width **Warnings appear here** strip is visible in Edit cards and can be moved below instruments. Its empty placeholder disappears outside edit mode; active warnings appear together at that saved position. The warnings area cannot be hidden, resized or reduced, and keeps the existing warning links and fault actions. Existing personal layouts initially keep warnings at the top until you move them. Instrument-specific limit markers remain with their instrument cards. Each numeric card offers **Normal** (the current appearance), **Reduced** (no sparkline), or **Minimal** (reading and unit, with its name and health still visible). **Size** selects Small, Medium, or Wide in the custom grid; Original retains the existing width in a default group and uses half width in the custom grid. Selecting a size opens the custom arrangement automatically. Small cards can share a row on phones; wider cards fit the available screen. Hidden sparklines skip drawing and use only the existing browser history, without extra ECU polling. **Restore default layout** restores the named groups, their original card order, all hidden cards, sizes, and Normal detail. Card layout stays in this browser at the same ECU address across updates. Before changing browsers or clearing site data, use **System → Download backup**. Choose **Restore dashboard only** on the destination browser and select that file to recover card positions, sizes, detail, hidden cards, units, display ranges, theme and auto-scroll without restarting the ECU. Reload open dashboard tabs. Engine restore leaves browser preferences alone. Older backups and Setup Tool downloads lack browser settings. Keep the file private because it contains the Wi-Fi password.

In **Tools → Settings**, choose the duration for each timed test and the output percentage for variable pumps, starter, cooling fan, bleed valve and propeller pitch. For example, set **Main Fuel Output Test** to 15 seconds and 34%, then save. Check the displayed demand and duration before starting the test. **Main Fuel Prime** operates the shutoff valve separately. Relays switch fully on for the chosen duration. Additional variable outputs have a level field on their test card and share a timer. Ignition tests follow the settings in Hardware.

The Dashboard names timed steps by duration (for example **5 s delay**). The counter below each startup or shutdown step shows tenths of a second since the step began, including time before you opened the page. The run summary uses the ECU’s time in RUNNING, excluding startup and shutdown. An attempt that never reached RUNNING shows 0 s. Changing pages does not reset this duration.

Open **Log → Runs** and expand a run to follow it in elapsed minutes and seconds. Each step shows its recorded outcome. Durations use whole seconds and appear when the start and end fall in different seconds. Expand **Sensor snapshots and event details** for individual records with timestamps since boot. **Events** lists the newest records first. Each run shows its running time first, then who asked it to start and stop: the web page, the start/stop switch, MAVLink, a named controller or a named input. Runs recorded before version 3.0.0 do not include this. A missing end record can mean the ECU restarted or the recorded window is incomplete.

New custom steps retain their names in the event log even after a rename. Older records without a stored name show **Custom step**. The original ID remains in Event NDJSON. During a custom sensor wait, the dashboard shows the reading and target beside the timer. Relative waits show the change since step entry. A timed-out startup wait can include the last reading in its run details.

After a run, the summary reports available duration, peaks, and the minimum healthy oil pressure measured while RUNNING. Select the run summary to open the latest completed run in **Log**, even if it lasted less than a second. New **Set Output** entries show the device name and requested state or percentage at the time of the command. A completed command does not prove that the device responded. Older entries may show only **Set Output**.

Use **Log** to review fault and configuration events and choose what the **Graphs** tab records. CSV row interval, event-snapshot interval, standby snapshots, and all session channel selection—including P1/P2, torque and calculated shaft power, and starter demand—are owned by this page. The ECU buffers samples in RAM and writes the CSV to flash after reaching Standby or Fault. If the full buffer is unavailable, the ECU tries a smaller one. When the buffer fills, the newest samples replace the oldest. If capture cannot start, the dashboard reports the CSV problem separately from engine faults. Temperatures are stored to 0.1 °C, pressures/voltages/currents to 0.01 of their base unit, torque/thrust to 0.01 Nm/N, and normalized output demand to 0.1%. RPM, timestamps, timing diagnostics, flow, calculated shaft power and general calibrated channels retain their original representation. A compact field outside its encodable range, or an invalid reading, retains its original float instead of clipping or wrapping. Fewer selected channels and a longer interval extend the captured time. The **Recording memory** field shows the approximate maximum duration in minutes for the selected channels and interval, including unsaved edits. Float fallbacks consume more bytes and shorten that window. Event records also share a fixed byte budget rather than reserving worst-case space per event. Choose an interval that covers the part of the run you need, and export important evidence before factory reset or a clean installation.

Opening a session preview selects all recorded chart channels. Clear individual checkboxes to focus on fewer traces. Opening another recording selects all its channels again.

Select named switches and generic automation inputs under **Additional readings** on the **Graphs** tab. Switches record `0` for OFF and `1` for ON. Generic numeric inputs record their normalized 0–1 value. An unavailable input leaves an empty CSV cell.

The **N8R2 build** supports exactly 2 MB of Quad PSRAM and can use up to 1 MiB of it for session capture, with memory reserved for other work. Larger PSRAM capacities are not used; without supported PSRAM it retains the internal recording buffer. This extra RAM is temporary recording space, not extra flash storage. After stopping, the ECU measures the CSV size, makes room by removing older sessions when needed, and keeps the newest captured tail if the whole run cannot fit. Dropped samples are reported. Export important logs before resetting or reinstalling.

### 3. Calibration

#### ECU supply voltage

Enter the multimeter reading in volts (for example, 12.076), select **Capture & Compute**, review the divider and select **Save**. If you edit the reading, repeat **Capture & Compute** before saving.

#### ESC calibration for servo PWM outputs

In **Calibration → ESC calibration**, select an output. Open **Pulse range** to set its **Stop / neutral** and **Full forward** pulse widths. The card opens on teaching. The pulse range is folded below it, because it belongs to the output and also appears on its Hardware card. Select **Save range** before teaching an ESC with a different neutral pulse.

The Hardware card labels these values as **Pulse at 0% command** and **Pulse at 100% command**. If the output direction is **Reversed**, both the recap and the fields show the resulting command order, even when the pulse at 0% is wider.

On OpenTurbine PCB power PWM outputs, **Minimum running duty** applies to a nonzero command. At 0% command, the output uses the selected **Brake** or **Coast** mode.

For an ESC that learns endpoints, select **High → Low**, **High → Low → Mid**, or **Mid → High → Low** according to its manual. Edit pulse widths or add and remove steps before starting. Drag the dotted handle to reorder steps, or focus it and use the up and down arrow keys. Custom sequence steps use the same controls. **Start teaching** previews the first pulse. Press **Next** to send it. After each cue from the ESC, press **Next** to send the next pulse or **Finish teaching** after the last one. Each pulse has a 60-second timeout. Waiting never advances the sequence. **End test** restores the pre-test pulse. Keep the driven mechanism and fuel disconnected during this bench test.

Save stop/neutral and full forward as operating endpoints. The teach-only brake/reverse pulse is excluded from normal 0–100% engine commands. The pump’s minimum reliable output is a separate calibration.


#### When a reading is outside the calibrated range

Calibration shows the saved ADC signal range for supported sensor cards. A healthy signal outside that range is marked **estimated**. The Dashboard also marks the estimate when it can identify the source. For example, oil pressure calibrated up to 3.6 bar can display 5.0 bar if the signal is valid. The 5.0 bar reading is an estimate until checked against a reference. Add a measured point to extend the verified range.

**Maximum valid signal (mV)** on Hardware is the electrical health boundary. A signal above it is unhealthy. The low-pressure shutdown limit in Controllers sets when protection acts.

For ordinary analog sensors, start with the visible two-point wizard or the sensor's linear voltage/current specification. This covers the common 0.5–4.5 V and 4–20 mA pressure, flow, temperature-transmitter, torque, and voltage inputs. If a resistive sender or its datasheet is not linear, open that input's **Advanced sensor curve** on Hardware and enter 2–6 measured or manufacturer points. ADC values must increase; physical values may consistently rise or fall. The ECU interpolates between points and continues the nearest segment as a straight line beyond either endpoint. Normalized command inputs retain their endpoint limits. A curve is optional and replaces the linear offset/scale only for that channel.

NTC thermistors normally use their dedicated resistance/beta model. If an automotive or manufacturer-specific NTC is supplied only as a temperature table, its Hardware card may instead use the same raw-ADC-to-temperature curve while retaining the dedicated NTC wiring setup. Thermocouple interfaces, pulse/frequency sensors, HX711/NAU7802 load cells, and digital probes keep their dedicated calibration models. Always compare the finished reading against an independent reference at several points before enabling a protection or controller that depends on it. Local ADC and TLA2528 I²C ADC channels use the same saved calibration behavior.

Calibrate only while the engine is in STANDBY/FAULT and the installation is made safe.

Hardware, Calibration, Controllers and Safety have the same top row: units and a **Jump to** list. On Calibration, Controllers and Safety, **Expand all** opens every card. Each analog sensor card shows a graph of its calibration points and the line the ECU uses between them. After a capture it shows the new line beside the saved one, so you can compare them before you save. The pressure and temperature buttons share the browser's display preferences with the Dashboard.

- **Minimum reliable fuel-metering output:** available when a proportional Main Fuel output is fitted. On a safe rig, run the slow sweep, stop at repeatable metering, fine-adjust, and verify three reliable restarts before saving. Stop cancels the remaining restart cycles and manual output refresh pauses during the test. Saving first requests zero output and waits for acknowledgement. If stopping is unconfirmed, check the actual output and use the physical STOP as needed. Follow the pump's priming and lubrication requirements. This sets an actuator command floor. Outside STANDBY, nonzero demands below it become off.
- **Running idle:** Controllers → Fuel-metering support → Idle → Idle Mode offers Off, Fixed fuel percentage, Input channel and Automatic Idle. Input channel defaults to **Automatic: configured Idle Input**. Alternatively choose any fitted **Idle Input Channel**, and map **Idle Input Low/High** in its engineering units to pump minimum through Maximum Normal Idle Fuel Output. Operator inputs display %, generic inputs use their calibrated numeric value. Reverse endpoints to invert; equal endpoints are rejected. The selection is saved by exact input ID, not list position. An unhealthy input retains the bounded startup-idle fallback; a missing saved input blocks saving without silently switching sensors. Startup idle actions use the Hardware Idle Input. A Main Fuel controller linked to idle uses this channel while the controller is active. Fixed supplies the low endpoint of a linked Main Fuel controller whenever it is active and replaces the retained idle floor in Running. Off permits zero when **Fuel at minimum throttle** is 0%. Older files retain their behavior; Startup-retained idle requires a mode choice before changing Idle settings. STOP, fault and shutdown remain authoritative.
- **Automatic Idle:** source, target, no-correction band and cutoff appear directly below the mode choice, with RPM or pressure fields matching the selected feedback. Response tuning holds rates, long-term correction and the fuel-range multiplier; predictive tuning appears only for its selected method. The summary shows the effective fuel ceiling (base idle maximum × multiplier, capped at 100%). Missing hardware blocks saving an enabled setup without hiding its settings. Zero target/cutoff disables correction; above the cutoff or with unhealthy feedback, the automatic added floor is released. Independent protections still apply.
- **Throttle mapping from idle:** select **Use idle fuel** in the Main Fuel controller’s low field to scale the full throttle travel from idle fuel to **Fuel at full throttle** whenever the controller is active. The low field shows the effective live endpoint. The link below it opens the selected idle source setting. Automatic Idle learns the value in Running and retains its last valid value above the cutoff and into normal shutdown. When idle fuel is unavailable, the controller uses the saved manual minimum. Clear the checkbox to edit that saved value. The low endpoint is capped at the high endpoint. With the checkbox clear, the chosen idle source still sets the least fuel in Running. Throttle and idle ranges support fractional percentages.
- **Pressure:** choose the sensor's gauge or absolute ambient reference and select **Capture ambient** with the circuit safely depressurized. Apply a known pressure, enter the gauge reading in the displayed unit, and capture it. For Fuel Pressure, P1, and P2, recapture the affected point if you change the ambient reference or entered pressure. Oil pressure also offers automatic, straight-line, curved, and datasheet fits. A straight-line fit takes at least two points including ambient, and a curved fit takes at least four.
- **Oil pump minimum:** when an oil pump is configured, select **Also find the oil pump’s minimum output**. Sweep upward slowly and stop at the first reliable pump response. Keep Calibration open while commanding the oil pump. The ECU releases its calibration demand after six seconds without a refresh.
- **Throttle and idle inputs:** hold each endpoint during the one-second capture. The ECU adds a small endpoint margin. Native analog inputs reach about 90% of a new position in roughly 50 ms. Calibration and signal health use the raw ADC readings. For an I²C ADC, the input filter response is adjustable in Hardware.
- **Flame sensor:** direct digital detectors need only the correct active-high/active-low choice. ADC detectors use active-above/below, a threshold, and hysteresis. Capture the no-flame noise floor with the igniter operating, keep the threshold close enough to detect weak light-off flame, and use only enough hysteresis to prevent noise chatter. The last-run average is reference information, not an automatic threshold.
- **ADC-backed switches:** capture the normal inactive state and the active state. Calibration calculates polarity, a midpoint threshold, and a noise-aware hysteresis; review the result, then save. Hysteresis is required to prevent vibration or electrical ripple near the threshold from rapidly changing the logical state. Direct digital switches do not use these fields.
- **Temperature:** use NTC datasheet values or four well-spaced known temperature points. The oil-temperature calibration card shows which method is active. **Save and use datasheet values** keeps the saved points, and **Use saved curve** switches back.
- **Current sensors:** use captured zero/reference current or datasheet zero voltage and mV/A sensitivity at the ECU ADC pin.
- **Oil flow meters:** calibrate main and scavenge meters separately in L/min. Enable monitoring on the matching pump Hardware card and set that pump's own minimum flow.
- **Pump-assisted pressure and flow calibration:** check **Use pump for calibration** below the capture controls and select a configured pump, or use an external source. Stop the pump before taking an ambient or zero-flow reading or changing the test plumbing. Unchecking requests a stop and keeps the pump controls visible if zero demand cannot be confirmed. For analog flow, capture zero and a known flow in L/min. For pulse flow, capture the starting count, collect a measured volume, stop flow, then capture the ending count and enter the collected litres. Save each sensor on its own card.
- Enter the flow meter's **pulses per litre** on Hardware if you know it. Otherwise use the measured-volume calibration above. At low flow, the ECU estimates L/min from pulse spacing. The first estimate takes two pulses. A late pulse lowers the reading, and the ECU reports zero after two missed intervals.

Never calibrate pressure or flow using an unverified web reading as its own reference.

### 4. Startup and shutdown sequence

Open **Sequence** and read every block in order. A block being available does not mean it belongs in your engine.

The fresh generic development-board profile is deliberately only a safe commissioning example: throttle and idle inputs, Main Fuel Metering, Oil Pump and Igniter outputs, a timed oil/ignition/minimum-fuel startup, and an immediate fuel cut followed by timed oil shutdown. Ordinary device commands appear as editable **Set Output** cards that name the exact fitted output. This default is neither an engine tune nor proof that the sequence suits an installation; add and validate the real starter, shutoff, sensors and feedback checks before applying energy.

Confirm that:

- Oil flow/pressure is established before ignition when required.
- The starter or air source reaches the required ignition speed.
- Ignition is active before fuel is introduced.
- Fuel begins at a deliberately conservative value.
- Light-off is confirmed by a fitted, calibrated source or an explicitly accepted timed method.
- The engine reaches self-sustaining speed without losing lubrication.
- Any configured Pressure 1/Pressure 2 startup evidence is established before ignition, rises after light-off, and remains stable before RUNNING.
- **Final Startup Checks** lets you select fitted N1, N2, P1, P2, oil pressure, engine temperature, battery voltage and flame checks. Numeric checks accept an optional minimum and maximum, including the entered values. For example, set 400–600 °C for the selected engine-temperature input and 12–15 V for battery voltage. Every enabled check must pass together for the full stable time.
- Under **Optional output actions on exit**, new setups turn off the starter, its fitted enable output, and the igniters and glow plugs energized by the startup sequence. Clear a checkbox when another step is intended to turn that output off later.
- When automatic oil-pressure shutdown monitors startup, Sequence shows the trip condition and confirmation time above the Startup cards. Select the notice to open the protection settings. The optional oil-pressure check inside **Final Startup Checks** has its own enable switch.
- STOP closes fuel immediately.
- Shutdown keeps oil/scavenge/cooling outputs active for as long as the engine requires.
- Electric drain valves can use explicit Open/Close blocks. Output inversion and physical endpoints remain Hardware settings.

Use dry runs with fuel physically disconnected before a fueled test.

Open **Setup notes** to read new advisories. The count clears when you open the notes. Errors that block startup remain visible outside the notes.

The editor also supports entry conditions, per-step enter/exit side actions, afterburner sequences, and bounded custom blocks. A custom condition can require continuous stability or measure its threshold relative to the reading at block entry. The three compressor-pressure buttons create guided versions of those checks; place them deliberately around ignition and light-off. Red structural errors block START. Yellow warnings identify a setup that needs review. **Setup notes** collects informational messages below them. You can save Shutdown and Afterburner edits before building Startup. START stays blocked while Startup is empty. Never use Bench Mode to make an invalid real-engine sequence appear acceptable.

Each **Wait for Input** card in Startup has its own **On timeout** setting. **Continue anyway** runs the card’s end actions and advances without waiting any longer. Use it only for optional signals. The built-in flame and temperature confirmation cards allow **Abort sequence** and **Fault shutdown**. Existing cards default to abort.

For a custom startup wait, **Abort sequence** stops startup. If ignition was attempted or heat was detected, the ECU runs the shutdown sequence before returning to Standby. Otherwise it returns directly to Standby. **Fault shutdown** latches a fault that requires acknowledgement. **Continue anyway** runs the block’s steps even when its condition was never met.

The dashboard reports the failed wait, required condition and last reading. With **Threshold is change from block entry** selected, it shows the change since entry. If the starting reading is unavailable, the ECU aborts immediately because it cannot calculate the change.

For a separate startup pressure gate, select **+ Custom block**, choose the type **Wait for a condition**, then choose the fitted oil-pressure input, comparison, threshold, hold time, and timeout action. Create a separate block for each checkpoint that needs its own settings. Use the block's **Edit** button to change those settings. The automatic oil-pressure shutdown may monitor Running only while these gates verify pressure during Startup.

Custom conditions can also use fitted temperature channels, including SPI thermocouples. If MAVLink receive is configured, select **MAVLink throttle demand** and enter its threshold as a percentage. If a custom condition blocks START, use **Review configuration** on its warning to find the block and the input it references.

When the selected input is a switch, choose **ON** or **OFF** for the logical state. The wiring polarity is configured on **Hardware**. Use **Threshold is change from block entry** if the condition should compare the change in state instead of the current state.

### Finding oil-pressure settings

Oil pressure has three separate jobs. Change the setting for the job you need:

| What you want to change | Where to find it |
| --- | --- |
| Pressure the pump aims for while running | **Controllers → your oil pump → Oil Pressure Control → Pressure target**. A mapped target has low and high targets. |
| Pressure below which a running oil circuit warns or shuts down | **Safety → Oil → your pump · low pressure → Low-pressure threshold**. The pump card links here; the protection card links back. With no named pressure controller, use **Safety → Oil → Oil pressure protection → Low-Pressure Limit** instead. |
| Pressure required before ignition | **Sequence → Startup → Build Oil Pressure** or **Spin Up Starter → Minimum pressure before ignition**. These two fields share one value. |

Click the Dashboard oil-pressure card to reveal links to these locations. A running target below its enabled low-pressure limit produces a warning with links to both settings. Disabled controllers and retained legacy target values do not produce that warning. The target is compared only with that circuit's enabled pressure protection. A removed startup step does not activate its retained pressure settings. Warning links open the affected pump or sequence card; following a link within the current editor preserves unsaved edits. **Final Startup Checks → Require oil pressure** uses **Safety → Shared Oil Low-Pressure Limit** by default. Turn off **Use shared minimum** to give the final check a separate minimum or leave it open. A maximum is optional. Accelerate to Idle still uses the shared limit. Each named oil-pressure controller has its own protection threshold.

### Keeping page controls compact

In **System → Appearance** or **Tools → Appearance**, turn off **Automatically show controls while scrolling**. Search and save controls then stay compact until you press the bottom **Show controls** button. Press **Hide controls** to compact them again. The button shows whether there are unsaved changes, even while the full save bar is hidden. This preference applies across settings pages in the current browser; it does not alter ECU settings. Closed settings cards show a warning count without reopening while you type. Following a warning link still opens the relevant card and highlights its setting.

### 5. Custom controllers

For a low-oil switch or another condition requiring an immediate fault, choose **Request Fault Shutdown** as the controller target. This records the controller name and cuts fuel, ignition and starter immediately while preserving protective oil/cooling handling. **Request Normal Shutdown** remains a separate option. Choose activation when oil pressure is expected, such as entering Running or a sequencer block after oil prime, to avoid tripping on the expected unpressurised startup condition. Controller activation fields are directly visible inside the open controller card.

Event history rotates automatically. On a classic ESP32 with run logging on, it keeps about the latest 100 events, because events and run logs share little storage there. Event JSON/CSV views select the latest valid records even if older records are damaged or the recorder's count is still being initialised. When completed CSV sessions prevent new events from fitting within the filesystem reserve, the oldest eligible sessions are reclaimed. Invalid event responses show an error instead of an empty run summary. Full raw history remains available through Event NDJSON.

### Internal variables

Open **Controllers → Internal variables** to define up to five named values.
Select **Variable settings** under a linked field to open its definition. From Sequence this opens a new tab
so you can keep your place. Hover over the selected value to see its initial
value and range.
Dashboard cards infer units from the fields that read the number. For example,
a pressure target of 4 bar displays as about 58 psi with psi selected. A step
that only sets the variable does not give it a unit.
If a save introduces conflicting units, review the linked settings or choose
**Keep both** (or **Keep all** for more than two links). The ECU passes the same number to each field. The dashboard
leaves mixed or unknown values unitless. Seconds and milliseconds are different
uses, as are absolute temperatures and changes in temperature.

Each variable has a name, initial value, minimum and maximum. Use 0 and 1 for two-state logic.
Values always start at their configured initial values at power-up. Under
**Reset to initial value when**, select any combination of entering Startup,
Running, Shutdown and Standby. Startup is selected by default. A reset occurs
once at the selected transition, before the new mode’s sequence and controller
commands. With all boxes cleared, the value persists between runs until power-up or configuration reload.
Live changes do not write to flash.

For a changing idle speed, create a variable with the desired RPM range and
select it under **Idle Target (N1/N2)**. For a pressure target use bar.
Fixed idle fuel and controller output percentages accept variables within
0–100. A value of 34 means 34%. Use the arrow inside a numeric field to select a variable.
Choose **Type a number** to restore the previous number. A greyed-out option
has a range outside the field's limits. Define pressure in bar and temperature
in degrees Celsius, even when the display uses other units.
Controllers read linked values as they run. Sequence steps read their linked
settings when the step starts. An output action reads its value when it executes.
Use seconds for a Timed Delay and milliseconds for waits labelled ms. **Use idle fuel** takes precedence at minimum throttle.
When the variable is unavailable the saved fixed value is used.
Each sequence holds up to 32 blocks. A start or end action can also set a
variable on an existing block without taking another block slot.

For an oil pump that needs 4 bar during pre-lubrication and 2.8 bar later,
create a number named Oil pressure target, a range covering
both values, and an initial value of 4. Set the oil-pressure controller's
**Pressure target set by** to **Pressure value**. In **Pressure target**,
use the arrow to select **Oil pressure target**. In the startup
sequence, add **Set Output** or a start/end action, select Oil pressure target,
and enter 2.8 when the pressure should change. The collapsed Set Output card shows the configured value. The same pump controller
retains ownership and its normal pressure and feedback-loss protections.
The variable must be within the supported 0–20 bar range.

A threshold or mapping controller can write to a variable using a switch
or sensor as its source. Other controllers and custom wait conditions can
read the variable. A feedback controller can use a variable directly as
its engineering-unit target. Commands remain within its configured range.
Controller activation and ownership rules apply to variables as well.
Use Edit cards on the dashboard to show, position or resize individual variable cards. They are hidden by default.
Remove references before changing a variable's range or deleting it.

Open **Controllers → Output controllers → + Create controller** when a fitted output needs behavior not covered by a common turbine controller. Any fitted sensor, switch, or operator input can switch an unowned compatible output at a threshold with hysteresis, map an input range to a variable output, or hold a feedback target. Feedback targets may be fixed, selected by a switch, or mapped from another variable input.

- Select one or more **Activate when** events: Sequencer block, Entering Startup, Entering Running, Entering Shutdown or Entering Standby. Select one or more **Deactivate when** choices. New controllers start on entering Running and stop on entering Shutdown or Standby. A state entry happens once; an active controller then follows its input every control tick until deactivated.
- Choosing **Sequencer block** creates a named Activate/Deactivate block in **Sequence → Needs placement**. Drag the card into the sequence, or select it and choose a “Place here” position. Switch sequence tabs to place it elsewhere. Removing a required block returns it to the placement area; Save remains blocked until it is placed again. Missing required blocks leave only the affected controller inactive for that run; Dashboard identifies it and links to Sequence. START remains available if all other checks pass. Repair the placement to restore controller operation.
- The sequence recap lists outputs actually commanded by that sequence. Main fuel is always included: it shows the sequence command or identifies the controller taking over at sequence completion, including activation on entering RUNNING.
- An active controller owns its output. Conflicting ordinary sequence actions are ghosted with the controller name. Deactivate the controller before those actions. Deactivation commands the output's Hardware safe demand before releasing it; a following block may then command it. At a state transition all deactivations happen before activations and sequence entry.
- **Starts / Stops** summarizes the timing. Status shows **OK**, **Sequence needs setup** or a concrete conflict. Renaming a controller keeps its blocks linked. Removing a controller or changing its sequence timing reviews removal of obsolete linked blocks while retaining other sequence settings.
- Imported older controllers retain their operating-state selection until you choose and save activation timing. Custom controller activation is cleared on fault, aborted startup and reboot; state-entry choices apply when the corresponding state is next entered.
- Hysteresis prevents rapid switching near a threshold. For “above 100 °C” with 5 °C hysteresis, the output turns on above 100 °C and stays on until the input falls to 95 °C.
- Mapping clamps below/above its input limits and is useful for testing proportional outputs from a potentiometer.
- Several scheduled controllers may use one output at different times, but only one may be active. The core starter and its enable relay count as coupled outputs. Dedicated governor, automatic-idle, oil-loop and afterburner functions retain their own settings; protected cutoff, relight and oil/cooldown functions remain authoritative. Disable Standby-active custom controllers before manual Tools output tests.
- A drain valve is an ordinary fitted output here, so it may also follow a switch or sensor controller instead of a sequence block.
- Feedback control inherits the exact pre-handover output on its first tick. Begin with gentle response values and verify direction, loss behavior, and stability on a safe bench setup before connecting a live process.
- Give registry channels stable IDs before controls reference them. Removing a referenced source or target also removes or disables the dependent control rather than leaving an orphaned owner.
- After saving, test minimum, midpoint, maximum, mode exit, sensor loss, reboot persistence, and physical output direction.

Add each main or scavenge flow meter inside its pump's **Flow sensing &
monitoring** subcard in Hardware; it is not a separate top-level input card.
Select its pulse, analog, or supported I²C signal there and enter its
pulses-per-litre or analog calibration. Oil-flow monitoring warns when a
commanded pump remains below its Hardware threshold. It does not shut the
engine down by default. Enable
**Safety → Shutdown on Confirmed Low Oil Flow** only after both the meter and
threshold have been tested; the shared confirmation delay is configured beside
that option.

### Change values while the engine runs

Open **Controllers** while the engine is RUNNING and select **Allow live tuning** to change these values without stopping:

- the numbers of every controller: input and output ends, targets, thresholds, on and off values, and response
- oil pressure target, deadband and response gain
- throttle opening and closing times
- fixed idle fuel, maximum normal idle fuel and automatic-idle tuning
- N2 governor tuning
- maximum fuel in reduced-power mode
- afterburner fuel, light-up and flame-check values

The values you can change are highlighted. A save reaches the running engine at once and is stored when the engine has stopped. Change one value in small steps and keep STOP within reach. Live tuning turns off when the run ends. In STANDBY these same values are saved without restarting the ECU. On a classic ESP32 most other settings still need a restart.

**Calibration** can also save a sensor while the engine runs, if the engine control does not use it. Thrust, torque, fuel flow, fuel pressure, P1, P2, general sensors and current sensors of extra outputs qualify until a shutdown limit, a gradual limit, a controller, a current limit or a sequence step uses them. Select **Allow live tuning** there or on Controllers. The page lists the sensors you can calibrate now.

These stay read-only until the engine has stopped:

- shutdown and gradual limits, and controllers that request a shutdown
- which sensor, output or method a controller uses, whether it is enabled and when it is active
- automatic relight
- the fuel pump minimum, minimum and maximum oil pump commands, and what the oil pump does when pressure feedback is lost
- calibration of every sensor and input that the control uses
- hardware and sequences

The low and high ends of a controller cannot swap, and an oil pressure target must stay above its low-pressure limit.

### 6. Bench-test outputs

Open **Tools** in STANDBY. The page shows only tests whose hardware is fitted. Select a test card to edit its duration and, for proportional outputs, its demand. Relays have a duration only. **Save** closes the editor without starting the test. Use **Run** separately. The active card counts down and offers **STOP**. If you select **Do not ask again** when confirming a test, this browser remembers the choice for all actuator tests until its site data is cleared.

Test outputs individually:

For a wet glow plug, expand **Test individual components** beneath **Wet Glow Test**. **Glow only** heats the element with pilot fuel off; **Pilot-fuel pump / valve only** runs pilot fuel immediately with the element off. Both stop at the shared glow-test duration. The main Wet Glow Test retains the configured heating-to-fuel delay. Configured output mirrors still follow their source. Starter testing retains the starter-enable interlock; use Starter Enable Test to check that output separately.

In **Sequence → Set Output**, choose the fitted **Wet glow plug** by name to use its normal heating and pilot-fuel timing. **Heater only** and **Pilot fuel only** command each component directly at its Hardware output level. To prime, turn pilot fuel on, add a **Timed Delay**, then turn pilot fuel off before selecting the wet glow plug. Its normal pilot-fuel delay starts again. STOP and fault shutdown cut both outputs.

1. Fuel shutoff direction with no fuel pressure
2. Oil and scavenge pumps
3. Starter enable and starter direction
4. Igniter with fuel absent and vapors cleared
5. Throttle/fuel actuator direction and travel
6. Cooling fans, bleed valves, auxiliary pumps, and other accessories

The browser is not the emergency stop. Verify the independent physical stop before continuing.

Developer Mode exposes diagnostics and allows Bench Mode. It is not needed for tuning a running engine. Bench Mode bypasses safety shutdowns and sensor waits for dry testing; it must never be enabled for a fueled or mechanically powered engine. `Skip safety checks` is similarly a development-only control, not an operating mode.


### Control settings and protection settings

**Minimum Fuel During Gradual Protection** is under **Safety → Shared settings → Shared fuel limits**. It is shared by the gradual limiters; normal throttle opening and closing times stay under Throttle Response.

Set normal output behavior in the controller: its input, target, direction, output range and response. A controller’s **feedback-loss fallback** stays there too, because it defines what that output does when its input becomes unavailable.

Set engine limits, confirmation times and fault actions under **Safety**. Each oil-pressure loop has a **low pressure** card under **Safety → Oil** for its low-running-pressure response; its controller links to that card. The controller’s pressure target is separate from this trip threshold. These protections monitor during Running while the corresponding pressure controller is enabled. The general oil-pressure protection has its own **Monitor during** selection and remains independent.

Afterburner temperature guards and running flame-loss protection also live under **Safety → Afterburner Protection**. The afterburner controller retains its ignition commands, required light-up evidence and confirmation deadline. Those describe how an ignition attempt succeeds or fails. A custom controller explicitly assigned **Request Fault Shutdown** or **Request Normal Shutdown** remains a deliberate protection action.

Idle’s **Stop Controlling Above** value releases idle correction above that reading; it does not shut down the engine. Overspeed and temperature limits are configured in Safety.

The unit buttons apply to controller inputs, targets, oil-loop settings and pressure tuning as well as protection fields. Changing units preserves settings and pending edits. Temperature bands are converted as differences: a 100 °C threshold becomes 212 °F, while a 10 °C hysteresis becomes 18 °F. Calibration and CSV fields retain their explicitly labelled units.

Afterburner running flame-loss confirmation is available for both verified flame-sensor and external flame-controller modes. A custom torch cut appears only in Custom guard mode; Automatic uses the engine-temperature reference and margin, and Off applies no torch-only cut.

## Pre-start review

Before every first fueled run or major configuration change:

- Back up the full engine file from System.
- Confirm Hardware has no pin or dependency errors.
- Confirm every safety-critical sensor is healthy and calibrated.
- Compare Safety limits against authoritative engine and sensor information.
- On two-shaft engines, confirm N2 pullback, governor band, N2-based idle, and display warning all leave margin below the hard N2 trip.
- Run the startup sequence dry.
- Confirm STOP cuts every fuel path from web, physical input, and any external controller.
- Confirm loss of browser/Wi-Fi cannot leave a manual test running indefinitely.
- Inspect fuel and oil plumbing for correct routing, restraint, leaks, and heat protection.
- Clear the exclusion zone and prepare fire suppression.

For a first light, use conservative fuel, short attempts, immediate abort criteria, and a second person where possible.

## Updating, backup, and recovery

### Back up

In **System → Maintenance → Backup & restore**, select **Download backup** before an update. Confirm the `.json` file appears in Downloads. It contains hardware, settings, sequences, calibration, and the ECU Wi-Fi AP password; treat it as sensitive. Live ECU timing is under **Connections and runtime**; factory reset is a separate Maintenance card. Tools remains focused on commissioning and physical tests.

To restore, isolate load power and stop tests, keep the ECU in STANDBY or FAULT, select **Upload & restore…**, and choose the complete matching engine file. Back up the current setup before confirming **Restore and reboot**. Rejoin the restored Wi-Fi network if necessary, reopen the interface and inspect the saved hardware, calibration, controllers and sequences before dry-testing again. Current event/session logs remain on the ECU; browser-only Dashboard scales/layout are not in the engine file.

When a save or restore restarts the ECU, keep the browser tab open. The countdown shows when the browser will check the connection. The tab returns to the page once the ECU responds. If you changed the Wi-Fi name or password, reconnect using the new details.

### Update

Use **Update and keep my setup** for normal updates: over USB in the [browser installer](https://elia179.github.io/OpenTurbine-ESP32-Gas-Turbine-ECU/install/), or over Wi-Fi in the OpenTurbine Setup Tool. Both save a copy of the engine file first and do not reset the ECU. Use a fresh installation for a blank board, corrupted installation, intentional clean start, or partition-table change; it erases everything on the selected board.

Classic ESP32 v2.0.1 and later rebalance the clean-install partition table to leave more
room for firmware updates. Existing boards may update over Wi-Fi because the
image still fits the earlier slots, but only a USB clean install applies the new
table. Settings and logs are lost in that erase, so
download them first.

Do not interrupt power during firmware or web-asset installation.

During a manual firmware upload in **System**, progress can return to zero once if the ECU discarded an interrupted transfer. The browser checks that the original ECU is ready before restarting the upload. If the final result is unconfirmed, reconnect and check the installed version before trying again. For a copy of this browser’s dashboard preferences, use **System → Download backup** before updating.

After an update, reconnect to the ECU, verify the displayed firmware version, open every main page once, confirm the hardware/profile identity still matches, and repeat a dry STOP/output-safety check before introducing fuel. A normal update preserves configuration; it cannot prove that an old configuration is safe for newly added features.

### Recovery

- If the ECU Wi-Fi appears but pages fail, reinstall/update the web assets.
- If the board does not appear over USB, try a data cable, another USB port, the official driver page opened by the setup tool, and the board’s BOOT/RESET procedure.
- If a configuration error puts the ECU in FAULT, the web interface remains available for repair.
- If a restored engine file is rejected, verify that it is a complete matching OpenTurbine `.json` backup, not only one section. Keep its downloaded filename; it does not need to be renamed.
- Factory reset erases the turbine setup, hardware assignments, settings, calibration, Wi-Fi password, and logs. It preserves an installed PCB profile because that profile describes the physical board. After reset, only safe assignments explicitly declared as defaults by that profile are restored; other turbine devices remain unassigned until configured. A complete engine setup is a separate engine file, not an implicit property of the PCB. Back up first.

## Troubleshooting index

Use Ctrl+F for the symptom or keyword.

| Symptom | Checks |
|---|---|
| Download says Not Found | No GitHub release with the required asset exists yet. Use only the official Releases page. |
| Windows blocked installer / SmartScreen | Verify the official download, then follow [Windows installer guidance](#if-windows-blocks-the-installer) for the specific warning or policy block. |
| No COM port / board not detected | Data cable, direct USB port, setup-tool-selected CP210x/WCH driver, reconnect only when prompted, close serial monitors. |
| Upload cannot connect / bootloader timeout | Hold BOOT, tap EN/RESET, start upload, release BOOT when connection begins. |
| OpenTurbine Wi-Fi missing | Confirm successful firmware boot and power; reinstall over USB; check serial output if developing. |
| iPhone leaves the ECU Wi-Fi when you open Safari | Use the ECU in the window that opens by itself, or tap **✓** (**Done** on older versions) in that window before you open Safari and go to `http://192.168.4.1`. **✕** or **Cancel** disconnects the Wi-Fi. |
| Wi-Fi connects but page does not open | Browse directly to `http://192.168.4.1`; disable mobile-data/VPN captive routing temporarily; reinstall web assets if necessary. |
| Page reports disconnected | Stay on the ECU Wi-Fi, reload once, check ECU power/noise, and verify another client is not overwhelming the AP. |
| Page stays Loading / configuration load failed | Allow the automatic read retries to finish. If an error remains, close other ECU pages, check the Wi-Fi connection and refresh the affected page. |
| Hardware save rejected | Return to STANDBY/FAULT; resolve missing pins, conflicts, unsupported types, and dependent safety/controller settings. |
| Controller or System field hidden | Start in Configured system; use Explore all features for inactive future settings; confirm prerequisite hardware is fitted. |
| Calibration command rejected | ECU must be STANDBY/FAULT, required hardware must be fitted, and no other actuator test may be active. |
| Sensor reads zero/full-scale/fault | Verify supply, common ground, signal voltage, selected pin/type, ADC1 use, divider, polarity, and calibration. |
| RPM is wrong | Verify pulse conditioning, 3.3 V level, pulses per revolution, target geometry, and independent tachometer reading. |
| N2 gauge says OFF | No N2 limit value is configured for the Dashboard scale. Set the limit in Safety; it remains a visual advisory until N2 overspeed safety is enabled. Governor and pullback settings are separate. |
| N2 configuration warning | Put pullback points, governor target/band, N2 idle target, and display warning below the authoritative hard N2 trip with suitable operating margin. |
| Temperature is wrong | Verify converter chip, thermocouple type/polarity/location, shared SPI wiring, unique CS, and cold-junction/module supply. |
| Pump/servo moves backward | Remove fuel/load, correct active level or servo/PWM endpoints/direction, then repeat Tools testing. |
| Engine enters FAULT at boot | Read the visible fault/config warning; Hardware, Controllers, System, Calibration, Tools, and restore remain available for repair. |
| Full engine restore rejected | Use the complete matching `.json` backup; do not cross hardware/settings sections from different profiles. |
| Wi-Fi password forgotten | Recover over USB and restore/reset configuration. Factory reset removes all settings and calibration. |

Use exactly one active browser tab for the ECU panel. This applies to both
Classic ESP32 and ESP32-S3 targets. Close the old tab before opening the panel
in another tab, window, browser, phone, or computer. The control loop remains
independent of the web interface, but simultaneous dashboard clients can
exhaust the ESP32 network service and require an ECU reset.

## External display or custom controller

OpenTurbine uses **MAVLink 2** for external displays, companion devices and
optional remote engine operation. TX-only monitoring is supported; commands and
remote throttle need RX and explicit configuration.

- [Build a Cluster receiver](../examples/cluster/README.md)
- [Reusable Arduino/ESP32 receiver library](../libraries/OpenTurbineMavlink)
- [MAVLink setup, messages, controls and ArduPilot integration](MAVLINK_TELEMETRY.md)

The ECU retains its normal safety and mode checks. MAVLink throttle is another
controller input and must be selected explicitly. The old OTC wire protocol is
retired; an existing display needs matching new receiver firmware.

## Support and reporting problems

Use the repository’s [Issues page](https://github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU/issues) for reproducible problems. Include:

- Firmware version and ESP32 target
- What hardware is actually fitted
- The exact operating mode and sequence block
- Expected and observed behavior
- Relevant events or session CSV from **Log**
- A sanitized engine file when safe to share—remove the Wi-Fi password first

Do not publish secrets, personal network information, or an unreviewed engine file.

## Developers and beta testers

Most users can stop reading here. Source layout, manual builds, release packaging, validation tools, internal plans, and beta reporting are indexed in [Developer and beta documentation](README.md).

Quick developer build:

```bash
git clone https://github.com/elia179/OpenTurbine-ESP32-Gas-Turbine-ECU.git
cd OpenTurbine
pio run -e esp32dev
pio run -e esp32s3dev
```

Editable split web sources live in `data_src/pages/` plus the remaining
top-level files in `data_src/`. Edit the shared loading screen and startup logic in
`data_src/pages/boot.css` and `data_src/pages/boot.js`. The build inserts them into each page. Run `python tools/build_web_sources.py` first,
then `python tools/gzip_data.py` to produce deterministic LittleFS assets in
`data/`. The complete local release gate is `python tools/run_release_checks.py`.

## License

OpenTurbine is released under the [MIT License](../LICENSE).

### Startup temperature protection (2.6.0)

On **Safety**, open the temperature protection card for the selected TOT or TIT sensor. It separates **Startup protection**, **Running protection**, and **Fuel limiting**. The selected TOT/TIT input supplies all three; its Hardware display name is shown. Fuel limiting progressively reduces demand. Enabling fault shutdown does not enable fuel limiting, and turning fuel limiting off does not disable a trip.

The optional startup guard supports an **Immediate Startup Trip**, a **Sustained Startup Temperature** plus allowed time, or both. Each trip has an enable toggle; disabling it retains its limit. An enabled trip needs a positive limit, and at least one trip is required when the separate guard is enabled. Temperature at or above the immediate limit trips without the sustained timer. The sustained timer counts only continuous time at or above its threshold and resets when temperature drops below it, startup ends, safety checking is suspended, or monitoring has a long gap. Losing the selected sensor during a normally guarded start requests fault shutdown. An explicitly confirmed eligible reduced-power start can override only that unavailable temperature feedback; a recovered healthy temperature still enforces its limits. Limits must come from the engine's approved starting procedure; OpenTurbine does not choose safe limits for an engine.

With the startup guard enabled, it replaces the ordinary temperature trip and temperature fuel pullback during Startup. Those normal temperature protections resume in Running if enabled. With the startup guard disabled, enabled ordinary temperature shutdown and temperature fuel limiting also operate during Startup. Other protections retain their existing arming, confirmation and phase rules. The **Hot-engine start interlock** only blocks a start when the engine is already too hot; it is independent of these in-start trips.

A hung start means failure to accelerate to idle, not just high temperature. Use an N1 confirmation/acceleration step with a timeout in Sequence for that condition. See the [FAA turbine engine starting guidance](https://www.faa.gov/sites/faa.gov/files/12_amtp_ch10_0.pdf) for the distinction between hot and hung starts; engine-specific procedures and limits remain controlling.

Oil-pressure and low-fuel-pressure protection each have a **Monitor during** selection: Startup, Running (default), or Startup and Running. The confirmation timer counts only while the selected phase is active; leaving monitoring resets it. A healthy oil-pressure switch that is ON while stopped does not block START. An enabled but disconnected oil switch still blocks START. Explicit Sequence pressure confirmations and the named oil-circuit pressure protections remain independent.

After a latched run fault, **START** first offers fault acknowledgment when the stopped ECU is ready to clear it. Acknowledgment returns to Standby and opens a separate start review; it does not start the engine. In Standby, START lists missing or stale required inputs. For eligible failures the review offers **Start Reduced Power** and shows the fuel cap. Two or more failed required inputs block START. When feedback recovers, the live warning clears and the dashboard notes recovery. Automatic reduced power stays active until Standby. A latched shutdown fault still requires acknowledgment. Temperature and flame confirmations wait for a valid signal until timeout, then abort or fault as configured. Final checks still require valid readings. Timed actuator fallbacks do not confirm sensor readings. A new failure or a change to the list requires another review before confirming.

How missing readings affect a run depends on where you use them.

- A display-only reading can be unavailable without blocking START.
- A custom **Wait for a condition** block with an absolute threshold waits for a valid reading that meets the condition. If the timer expires, the block follows its selected timeout action. **Continue** can run the following actions without a confirmed reading.
- **Change from block entry** needs a valid initial reading. Without it the block aborts immediately because there is no baseline. If the reading disappears later, the original timer continues.
- A custom controller with an unavailable required input uses its configured off or safe demand. Review that value when setting up the controller.
- **Final Startup Checks** require every selected check to pass together. An unavailable reading resets the stable timer. The overall timeout still leads to a fault.

When the approved override affects Automatic Idle’s RPM or pressure source, the running controller can retain the demand from **Set Main Fuel for Idle**. That demand must be positive, at least the calibrated pump minimum, and within both the idle maximum and reduced-power cap. Otherwise Automatic Idle supplies no floor and a throttle map linked to idle uses its saved low endpoint. Healthy feedback returns control to Automatic Idle. Oil-pressure switch protection and other interlocks remain active.

Dashboard output cards show commanded demand and current ownership; configured targets are labelled as configured. A runtime feedback-hold warning appears only when an attempted increase is actually held. The oil-pressure **run minimum** is a measured healthy running minimum, including zero, not a sequence threshold. Sensor-only oil calibration never requires an electric pump.
