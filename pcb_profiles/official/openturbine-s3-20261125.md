# OpenTurbine PCB V2

In Setup Tool, choose **OpenTurbine PCB V2**. The profile uses the ESP32-S3 image for 8 MB flash and does not require PSRAM. The connector assignments match [PCB v1.0](openturbine-s3-20261102.md), including six protected PWM power outputs and six separate 5 V signal outputs.

U5 and U6 are DRV8353SRTAR. The supplied V2 project grounds SPx and SNx, connects VREF to 3.3 V, and leaves SOA, SOB and SOC unconnected. The firmware sets `DIS_SEN` and verifies the CSA register on both drivers during startup and fault checks. It retains latched MOSFET VDS overcurrent and the gate-drive, undervoltage and thermal protections. The power connectors supply no measured current to Calibration, Dashboard or logging. [TI DRV835x datasheet](https://www.ti.com/lit/ds/symlink/drv8353.pdf)

PWM igniter outputs support simple on/off and timed dwell. Current-limited coil dwell requires dedicated current feedback. For external current monitoring, add a **General current** input on a PCB ADC connector.

The generated profile comes from the 25 November 2026 EasyEDA Pro export, SHA-256 `87e16f9d823b5dc38f53e0e04cfda46d18aac3d9cd11be622450fffa296fb3b6`. GPIO assignments and driver configuration were checked against the file. Electrical operation under load requires a populated board.
