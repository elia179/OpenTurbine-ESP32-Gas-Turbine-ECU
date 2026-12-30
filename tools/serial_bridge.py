#!/usr/bin/env python3
"""Connect a serial port to standard input and output for tools/live_web_installer.cjs.

Commands, one per line: oBAUD open, wBASE64 write, sDR set DTR and RTS (1, 0 or - to keep), c close,
x close at once like an unplugged cable (no answer). Every other command answers "ok" or an error text.
Received bytes are printed as dBASE64.
"""
import base64
import sys
import threading

import serial


def main() -> None:
    name = sys.argv[1]
    port = reader = None
    stopping = threading.Event()
    lock = threading.Lock()

    def send(text: str) -> None:
        with lock:
            sys.stdout.write(text + "\n")
            sys.stdout.flush()

    def listen(source) -> None:
        while not stopping.is_set():
            try:
                data = source.read(max(1, source.in_waiting))
            except (serial.SerialException, OSError, TypeError, AttributeError):
                return
            if data:
                send("d" + base64.b64encode(data).decode())

    for line in sys.stdin:
        command, value = line[0], line[1:].strip()
        try:
            if command == "o":
                port = serial.Serial(baudrate=int(value), timeout=0.05, write_timeout=5)
                port.port = name
                # Like the browser, opening the port must not reset the board.
                port.dtr = port.rts = False
                port.open()
                stopping.clear()
                reader = threading.Thread(target=listen, args=(port,), daemon=True)
                reader.start()
            elif command in "cx":
                if reader:  # Windows refuses to open the port again while the old one is still being read.
                    stopping.set()
                    reader.join()
                    reader = None
                if port:
                    port.close()
                if command == "x":
                    continue
            elif command == "w":
                port.write(base64.b64decode(value))
            elif command == "s":
                if value[0] != "-":
                    port.dtr = value[0] == "1"
                if value[1] != "-":
                    port.rts = value[1] == "1"
            send("ok")
        except (serial.SerialException, OSError, AttributeError) as error:
            send(f"The port failed: {error}".replace("\n", " "))


if __name__ == "__main__":
    main()
