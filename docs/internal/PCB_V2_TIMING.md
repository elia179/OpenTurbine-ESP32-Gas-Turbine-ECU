# V2 timing and settings-save bench record

PCB 4 used the official openturbine-s3-20261125 profile, a 400 Hz loop target,
eight analog inputs, six digital pull-ups and two open thermocouple inputs.
Engine and actuator loads were disconnected. All live saves were in Standby.

| Build | Observation |
| --- | --- |
| f704fd14016d4d9a | Repeated Log saves caused a 90 ms heartbeat gap on boot 11. The PCB entered FAULT without rebooting. Configuration matched the baseline after SW1. |
| 8b49317f759c5826 | Sixteen alternating 1,100 ms and 1,000 ms CSV interval saves succeeded on boot 16. The complete export matched after each write except for the requested interval. Both drivers remained ready and the final export matched the baseline. |

The comparison build spread routine driver verification across control cycles
and split the settings payload into smaller writes. Both changes were present
in the same test. The result cannot isolate their individual effects or bound
the duration of a flash erase. The heartbeat deadline remained 75 ms.

The comparison still recorded cycles longer than 2.5 ms. One sampled window
during saves reached 49.244 ms between loop starts. The stage timings identify
where time elapsed, including preemption. They do not prove which task caused
a pause.

## Subsequent offline work

The input scheduler wrap fix, bounded retry after a stale ADC channel ID,
and expander readback scheduling fix came after the bench run. Native tests
exercise these cases in both chip configurations. Physical timing on those
changes remains unmeasured.

## Next bench comparison

Use the same profile and preserve the original export. Compare equal-length
idle and browsing windows using differences in loop and overrun counters.
Record worst loop period separately from average rate. Repeat the Log save
pairs and compare every export. Check the boot count, driver readiness,
reset request and output state after each write. Stop on any unexpected fault.
A same-boot fault is a failed test. Verify the original export after recovery.
