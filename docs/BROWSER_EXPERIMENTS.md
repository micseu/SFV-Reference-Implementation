# Browser experiments

A browser experiment is a JSON file for one session. Parameters have the same names, units,
limits and defaults as in the simulator; `src/core/SFVParameters.js` defines them once for both.
See `web/public/experiment-example.json` for a complete file.

The simulator's session parameters (`seed`, `sessionId`, `sessionDurationS`, `userModel`,
`scheduling`, ...) stand at the top level, next to `abr`, `playlist` and `network`.

## Defaults worth knowing

| Left out                                             | Result                                                                                                        |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `network`                                            | 8 Mbit/s and 50 ms are emulated. `null` turns emulation off.                                                  |
| `maxTimeS`                                           | The run ends after 30 s with termination reason `simulation_cutoff`. `null` removes the limit (browser only). |
| `max_preload_segments`                               | 6                                                                                                             |
| `scheduling.maxConcurrentRequests`, `cache.maxBytes` | `null`: unlimited                                                                                             |

**Enter Configuration** uses these rules. Sessions started from the manual fields have no time
limit, and a blank network field means no emulation.

## Time

The capacity trace and `maxTimeS` run on the experiment clock, which starts at launch. With
`sessionStartTimeS: 5`, the session therefore begins 5 s into the trace. Start windows and
duration ranges give the same values as a simulator run with the same seed, `ueId` and `sessionId`.

## Faults

- `network.faults` selects requests by `videoId`, `resourceType`, `representationId`,
  `segmentIndex` and `attempt`, as in the simulator: the request is transferred, then fails.
- `network.httpFaults` is browser only: `pathIncludes` with `status`, `truncateAfterBytes` and
  `occurrence` changes the HTTP response itself.

A failed request is first retried `requestRetry.maxRetries` times (default 0), `delayS` apart. After
that the resource waits before the ABR rule may request it again: `failureBackoffS` (default 0.5 s),
doubling with every further failure up to `failureBackoffMaxS` (default 8 s). Swiping to a video ends
its waits. `failureBackoffS: 0` requests again at once, which can repeat a failing download many
times. Waits appear as `RETRY_BACKOFF_STARTED` and `RETRY_BACKOFF_ENDED` in the events. The simulator
behaves the same.

## Earlier names

These still work and print a note:

| Earlier                               | Now                         |
| ------------------------------------- | --------------------------- |
| `requestRetry.delayMs: 250`           | `requestRetry.delayS: 0.25` |
| `scheduling.maxConcurrentRequests: 0` | `null`                      |
| `userModel.sessionStartDelayS`        | `sessionStartTimeS`         |
| `userModel.sessionStartWindowS`       | `sessionStartWindowS`       |
| `userModel.sessionDurationS`          | `sessionDurationS`          |
| `network.faults` with `pathIncludes`  | `network.httpFaults`        |

Earlier files that relied on defaults run differently now: they had 4 preload segments, no network
emulation and no time limit. Set these values explicitly to repeat such a run.

## Not available in the browser

`playbackTiming`, `network.cancelTailBytes`, `network.cancelTailMs`, `network.capacityTracePath`
and `userModel.tracePath` are rejected with an explanation.
