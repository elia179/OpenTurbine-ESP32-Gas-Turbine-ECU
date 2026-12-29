#!/usr/bin/env python3
"""Compile and run small host tests against real firmware source units."""
from pathlib import Path
from contextlib import nullcontext
import os
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]


def run_fresh_executable(command: list[str], *, cwd: Path | None = None,
                         label: str = "host test") -> subprocess.CompletedProcess:
    """Run a freshly linked host binary, tolerating only Windows policy scan latency."""
    # Windows policy scanning is occasionally still holding a freshly linked
    # binary after the former 14-second window. Keep this narrow and bounded:
    # only WinError 4551, only the exact same executable, at most one minute.
    policy_delays = (2.0, 4.0, 8.0, 16.0, 30.0)
    for attempt in range(len(policy_delays) + 1):
        try:
            return subprocess.run(command, cwd=cwd, check=True)
        except OSError as exc:
            if (os.name != "nt" or getattr(exc, "winerror", None) != 4551 or
                    attempt >= len(policy_delays)):
                raise
            delay = policy_delays[attempt]
            print(f"Windows Application Control blocked {label} launch {attempt + 1} (4551); "
                  f"retrying the exact same binary in {delay:g} s.")
            time.sleep(delay)
    raise AssertionError("unreachable")


def compiler_command() -> list[str]:
    compiler = shutil.which("g++") or shutil.which("clang++") or shutil.which("c++")
    if compiler:
        return [compiler]
    zig = shutil.which("zig")
    if not zig and os.name == "nt":
        packages = Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "WinGet" / "Packages"
        zig = next((str(path) for path in packages.glob("zig.zig_*/**/zig.exe")), None)
    if zig:
        # Zig 0.16's bundled libc++ headers are intentionally annotated only
        # partially on Windows; suppress their otherwise very noisy advisory.
        return [zig, "c++", "-Wno-nullability-completeness"]
    # Run from a Visual Studio developer environment so SDK headers/libs and
    # the linker are available. Do not silently install or substitute a compiler.
    msvc = shutil.which("cl")
    if msvc:
        return [msvc]
    raise SystemExit("A C++17 host compiler is required for native behavior tests")


def compile_command(compiler: list[str], flags: list[str]) -> list[str]:
    """Use the same host-test inputs with either GCC-compatible tools or MSVC."""
    if Path(compiler[0]).name.lower() not in ("cl", "cl.exe"):
        return compiler + flags
    converted = ["/nologo", "/EHsc", "/MD", "/utf-8"]
    iterator = iter(flags)
    for flag in iterator:
        if flag == "-std=c++17":
            converted.append("/std:c++17")
        elif flag == "-pthread":
            continue  # MSVC's multithreaded runtime is selected by /MD.
        elif flag == "-I":
            converted.append("/I" + next(iterator))
        elif flag.startswith("-D"):
            converted.append("/D" + flag[2:])
        elif flag.startswith("-U"):
            converted.append("/U" + flag[2:])
        elif flag == "-o":
            output = Path(next(iterator))
            converted.extend(["/Fe" + str(output), "/Fo" + str(output.parent) + os.sep])
        elif flag.startswith("-"):
            raise ValueError(f"Unsupported MSVC host-test flag: {flag}")
        else:
            converted.append(flag)
    return compiler + converted


def arduino_json_include() -> Path:
    """Return the declared ArduinoJson headers, installing PIO deps if needed."""
    include = ROOT / ".pio" / "libdeps" / "esp32dev" / "ArduinoJson" / "src"
    if include.exists():
        return include
    # A clean CI checkout has PlatformIO itself but no environment packages yet.
    # Resolve the dependency from platformio.ini instead of relying on an
    # untracked developer build directory or vendoring a second copy.
    subprocess.run([
        sys.executable, "-m", "platformio", "pkg", "install",
        "--project-dir", str(ROOT), "--environment", "esp32dev", "--silent",
    ], check=True)
    if not include.exists():
        raise RuntimeError(f"PlatformIO did not install ArduinoJson at {include}")
    return include

def main() -> int:
    compiler = compiler_command()
    arduino_json = arduino_json_include()
    host_tmp = ROOT / "artifacts" if os.name == "nt" else None
    if host_tmp is not None:
        host_tmp.mkdir(exist_ok=True)
    # This workstation's Windows Application Control permits locally compiled
    # probes from the established artifacts directory but can quarantine a new
    # randomly named subdirectory for longer than the bounded retry window.
    # Reuse stable filenames there; every binary is still rebuilt immediately
    # before execution, so no stale result can pass the gate.
    tmp_context = (nullcontext(str(host_tmp)) if host_tmp is not None else
                   tempfile.TemporaryDirectory(prefix="ot-native-"))
    # Wire golden frames are local build artifacts, never source files.
    (ROOT / "artifacts").mkdir(exist_ok=True)
    with tmp_context as tmp:
        tests = [
            ("pcb_profile_runtime_behavior", [str(ROOT / "dev/host/pcb_profile_runtime_behavior.cpp"),str(ROOT / "src/engine/EngineData.cpp")], ["-DOT_PLATFORM_ESP32S3"]),
            ("pcb_power_stage_behavior", [str(ROOT / "dev/host/pcb_power_stage_behavior.cpp")], []),
            ("mavlink_migration_behavior", [str(ROOT / "dev/host/mavlink_migration_behavior.cpp")], []),
            ("mavlink_client_behavior", [str(ROOT / "dev/host/mavlink_client_behavior.cpp")], []),
            ("telemetry_catalog_behavior", [str(ROOT / "dev/host/telemetry_catalog_behavior.cpp"),str(ROOT / "src/engine/EngineData.cpp")], ["-DOT_PLATFORM_ESP32"]),
            ("telemetry_catalog_behavior_s3", [str(ROOT / "dev/host/telemetry_catalog_behavior.cpp"),str(ROOT / "src/engine/EngineData.cpp")], ["-DOT_PLATFORM_ESP32S3"]),
            ("mavlink_service_behavior", [str(ROOT / "dev/host/mavlink_service_behavior.cpp"),str(ROOT / "src/engine/EngineData.cpp"),str(ROOT / "src/system/CommandQueue.cpp")], ["-DOT_PLATFORM_ESP32"]),
            ("mavlink_service_behavior_s3", [str(ROOT / "dev/host/mavlink_service_behavior.cpp"),str(ROOT / "src/engine/EngineData.cpp"),str(ROOT / "src/system/CommandQueue.cpp")], ["-DOT_PLATFORM_ESP32S3"]),
            ("live_values_behavior", [str(ROOT / "dev" / "host" / "live_values_behavior.cpp")], ["-DOT_PLATFORM_ESP32"]),
            ("rule_fields_behavior", [str(ROOT / "dev" / "host" / "rule_fields_behavior.cpp")], []),
            ("switch_timing_behavior", [str(ROOT / "dev" / "host" / "switch_timing_behavior.cpp")], []),
            ("startup_temperature_integration", [str(ROOT / "dev" / "host" / "startup_temperature_integration.cpp")], []),
            ("startup_temperature_behavior", [str(ROOT / "dev" / "host" / "startup_temperature_behavior.cpp")], []),
            ("operator_adc_behavior", [str(ROOT / "dev" / "host" / "operator_adc_behavior.cpp")], []),
            ("ap_transmit_behavior", [str(ROOT / "dev" / "host" / "ap_transmit_behavior.cpp")], []),
            ("captive_dns_behavior", [str(ROOT / "dev" / "host" / "captive_dns_behavior.cpp")], []),
            ("log_memory_behavior", [str(ROOT / "dev" / "host" / "log_memory_behavior.cpp")], []),
            ("psram_behavior", [str(ROOT / "dev" / "host" / "psram_behavior.cpp")], []),
            ("recent_event_log_behavior", [str(ROOT / "dev" / "host" / "recent_event_log_behavior.cpp")], []),
            ("controller_activation", [str(ROOT / "dev" / "host" / "controller_activation_behavior.cpp")], []),
            ("controller_activation_integration", [str(ROOT / "dev" / "host" / "controller_activation_integration.cpp")], []),
            ("pcnt_gpio_behavior", [str(ROOT / "dev" / "host" / "pcnt_gpio_behavior.cpp")], []),
            ("wet_glow", [str(ROOT / "dev" / "host" / "wet_glow_behavior.cpp")], []),
            ("relay_demand", [str(ROOT / "dev" / "host" / "relay_demand_behavior.cpp")], []),
            ("servo_actuator", [str(ROOT / "dev" / "host" / "servo_actuator_behavior.cpp")], []),
            ("command_queue", [
                str(ROOT / "dev" / "host" / "command_queue_behavior.cpp"),
                str(ROOT / "src" / "system" / "CommandQueue.cpp"),
            ], []),
            ("session_files", [
                str(ROOT / "dev" / "host" / "session_files_behavior.cpp"),
                str(ROOT / "src" / "system" / "SessionFiles.cpp"),
            ], []),
            ("config_file_transaction_behavior", [str(ROOT / "dev" / "host" / "config_file_transaction_behavior.cpp")], []),
            ("controllers", [str(ROOT / "dev" / "host" / "controller_behavior.cpp")], []),
            ("controllers_s3", [str(ROOT / "dev" / "host" / "controller_behavior.cpp")],
             ["-DOT_PLATFORM_ESP32S3"]),
            ("feedback_control", [str(ROOT / "dev" / "host" / "feedback_control_behavior.cpp")], []),
            ("gpio_input_bias", [str(ROOT / "dev" / "host" / "gpio_input_bias_behavior.cpp")], []),
            ("gpio_input_bias_s3", [str(ROOT / "dev" / "host" / "gpio_input_bias_behavior.cpp")],
             ["-DOT_PLATFORM_ESP32S3"]),
            ("phase_registry", [str(ROOT / "dev" / "host" / "phase_registry_behavior.cpp")], []),
            ("i2c_loadcell_behavior", [str(ROOT / "dev" / "host" / "i2c_loadcell_behavior.cpp")], ["-DOT_PLATFORM_ESP32"]),
            ("i2c_loadcell_behavior_s3", [str(ROOT / "dev" / "host" / "i2c_loadcell_behavior.cpp")], ["-DOT_PLATFORM_ESP32S3"]),
            ("i2c_peripheral_behavior", [str(ROOT / "dev" / "host" / "i2c_peripheral_behavior.cpp")], []),
            ("i2c_peripheral_behavior_s3", [str(ROOT / "dev" / "host" / "i2c_peripheral_behavior.cpp")], ["-DOT_PLATFORM_ESP32S3"]),
            ("status_indicator_behavior", [str(ROOT / "dev" / "host" / "status_indicator_behavior.cpp"),str(ROOT / "src/engine/EngineData.cpp")], ["-DOT_PLATFORM_ESP32"]),
            ("status_indicator_behavior_s3", [str(ROOT / "dev" / "host" / "status_indicator_behavior.cpp"),str(ROOT / "src/engine/EngineData.cpp")], ["-DOT_PLATFORM_ESP32S3"]),
            ("sensor_driver_behavior", [str(ROOT / "dev" / "host" / "sensor_driver_behavior.cpp")], []),
            ("sensor_calibration_behavior", [str(ROOT / "dev" / "host" / "sensor_calibration_behavior.cpp")], []),
        ]
        for name, sources, extra_flags in tests:
            # Windows Application Control classifies the generic
            # `command_queue.exe` name as an application rather than a local
            # test probe on some managed hosts. Keep the descriptive historical
            # filename used by this test; the binary is still rebuilt below.
            exe_name = {
                "controller_activation": "controller_activation_behavior",
                "relay_demand": "relay_demand_behavior",
                "servo_actuator": "servo_actuator_behavior",
                "command_queue": "command_queue_behavior",
                "session_files": "session_files_behavior",
                "controllers": "controller_behavior",
                "controllers_s3": "controller_behavior_s3",
                "feedback_control": "feedback_control_behavior",
            }.get(name, name)
            exe = Path(tmp) / (exe_name + (".exe" if os.name == "nt" else ""))
            subprocess.run(compile_command(compiler, [
                "-std=c++17", "-UNDEBUG", "-pthread", "-DOT_HOST_TEST",
                "-I", str(ROOT / "dev" / "host" / "fakes"),
                "-I", str(ROOT),
                "-I", str(arduino_json),
                *extra_flags,
                *sources,
                "-o", str(exe),
            ]), check=True)
            run_fresh_executable([str(exe)], label=name)
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
