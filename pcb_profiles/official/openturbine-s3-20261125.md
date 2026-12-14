# OpenTurbine PCB V2

In Setup Tool, choose **OpenTurbine PCB V2**. The profile uses the ESP32-S3 image for 8 MB flash and does not require PSRAM. The connector assignments match [PCB v1.0](openturbine-s3-20261102.md), including six protected PWM power outputs and six separate 5 V signal outputs.

U5 and U6 are DRV8353SRTAR. The supplied V2 project grounds SPx and SNx, connects VREF to 3.3 V, and leaves SOA, SOB and SOC unconnected. The firmware sets `DIS_SEN` and verifies the CSA register on both drivers during startup and fault checks. It retains latched MOSFET VDS overcurrent and the gate-drive, undervoltage and thermal protections. The power connectors supply no measured current to Calibration, Dashboard or logging. [TI DRV835x datasheet](https://www.ti.com/lit/ds/symlink/drv8353.pdf)

PWM igniter outputs support simple on/off and timed dwell. Current-limited coil dwell requires dedicated current feedback. For external current monitoring, add a **General current** input on a PCB ADC connector.

The generated profile comes from the 25 November 2026 EasyEDA Pro export, SHA-256 `87e16f9d823b5dc38f53e0e04cfda46d18aac3d9cd11be622450fffa296fb3b6`. GPIO assignments and driver configuration were checked against the file. Electrical operation under load requires a populated board.

## First bench check

Use **Clean install / reinstall** and select **OpenTurbine PCB V2**. Start with the engine and output loads disconnected. After reboot, open Hardware and confirm the board identifies as V2 and displays its named connectors. With bench power applied, check both power drivers under **Hardware → Shared sensor buses**. Exercise the Stop input before testing outputs. The power outputs should offer no built-in current measurement.

The heartbeat controls the hardware latch for **DRV_ENABLE**. The separate 15 V gate supply comes from the 5 V rail. The ECU shows a reset prompt if the heartbeat times out or a driver stops responding during startup. Check board power and connections, then use **RESET (SW1)** or fully cycle board power with the loads disconnected. Check both driver statuses again before proceeding.

Display names, the engine description, the MAVLink channel packet interval, individual logging intervals, and Tools test defaults can save without a reboot. In Standby, Sequence edits that only change blocks can also apply live. START stays locked until the ECU applies the saved blocks. Complete settings updates, pin assignments, driver types, and firmware updates restart the ECU. The save screen shows when a restart is required. If the output drivers fail to communicate after a software restart, the reconnect screen tells you when to press **RESET (SW1)** or power-cycle. The instruction also appears when you reopen the ECU page directly.

Next, test one connector and one low-energy load at a time on the bench. Check that the selected output responds and returns to Off, and that Stop cancels a temporary output test. Test the ADC, pulse inputs, temperature inputs and indicators separately before trying an engine setup. A software build or a profile audit cannot establish that an assembled board’s power stage behaves correctly under load.
