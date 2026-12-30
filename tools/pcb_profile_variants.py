#!/usr/bin/env python3
"""Print changed copies of the repository's PCB profiles and whether tools/pcb_profile.py accepts them.

tools/test_installer_image.cjs uses them to compare the profile check of the browser installer.
"""
import copy
import json
import random

import pcb_profile

VALUES = [None, 0, 1, -1, 2, 5, 34, 99, True, False, "", "x", "a" * 30, "ä" * 40, [], {}, 1.5, 0.5,
          "generic", "pwm_output", "digital_input", "esp32", "esp32-s3", "i2c", "uart"]


def routes(value, route=()):
    if route:
        yield route
    items = value.items() if isinstance(value, dict) else enumerate(value) if isinstance(value, list) else ()
    for key, item in items:
        yield from routes(item, route + (key,))


def accepted(profile) -> bool:
    try:
        pcb_profile.validate_profile(profile)
        return True
    except (pcb_profile.ProfileError, AttributeError, KeyError, TypeError):
        return False


def main() -> None:
    choose = random.Random(20261230)
    sources = [json.loads(path.read_text(encoding="utf-8")) for path in sorted((pcb_profile.ROOT / "pcb_profiles").glob("*/*.otpcb.json"))]
    variants = list(sources)
    for _ in range(1500):
        profile = copy.deepcopy(choose.choice(sources))
        *parents, last = choose.choice(list(routes(profile)))
        owner = profile
        for key in parents:
            owner = owner[key]
        if choose.random() < 0.3:
            del owner[last]
        else:
            owner[last] = copy.deepcopy(choose.choice(VALUES))
        variants.append(profile)
    print(json.dumps([{"profile": profile, "valid": accepted(profile)} for profile in variants]))


if __name__ == "__main__":
    main()
