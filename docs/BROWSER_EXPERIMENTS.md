# Browser experiments

The browser player reads the same experiment files as the simulator, as long as they have exactly
one session. `src/core/SFVParameters.js` defines names, units, limits and defaults once for both;
[PARAMETERS.md](PARAMETERS.md) lists them all, generated from that file.
See `web/public/experiment-example.json` for a complete file, which also runs in the simulator:

```sh
node scripts/run-experiment.mjs web/public/experiment-example.json out/example
```

The exported session JSON contains the experiment of the run as such a file, under
`browserExperiment.profile.experiment`. **Copy Manual Fields to JSON** creates one from the form.

## Settings only for the browser

The optional `browser` block holds what the simulator has no counterpart for. The simulator checks
it, does not use it, and prints a note for each setting that makes the two runs differ.

| `browser` setting         | Effect                                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------- |
| `networkEmulation: false` | The connection is used as it is; `network`, including its `faults`, does not apply.            |
| `timeLimit: false`        | No `maxTimeS`, for a session that a person ends.                                               |
| `httpFaults`              | Changes HTTP responses, see [Faults](#faults).                                                 |
| `manifestUrls`            | Manifest URL by `videoId`. Without it, the packaged `media/<videoId>/manifest-video-only.mpd`. |

## Not available in the browser

These are rejected with an explanation:

- more than one entry in `sessions`
- `content.dataset` and `content.datasetPath`: the browser plays the media files. Results are only
  comparable if the simulator's dataset describes the same media. `content.playlist` is required.
- `network.capacityTracePath` and `userModel.tracePath`: the page cannot read files. After a
  simulator run, `experiment-config.input.json` in its output directory contains the traces.
- `playbackTiming`, `network.cancelTailBytes` and `network.cancelTailMs`: the browser has real
  playback and real HTTP.
- `transport` and `rule` in a session: use `network` and `abr.config`.

## Defaults worth knowing

| Left out                                             | Result                                                               |
| ---------------------------------------------------- | -------------------------------------------------------------------- |
| `network`                                            | 8 Mbit/s and 50 ms are emulated.                                     |
| `maxTimeS`                                           | The run ends after 30 s with termination reason `simulation_cutoff`. |
| `max_preload_segments`                               | 6                                                                    |
| `scheduling.maxConcurrentRequests`, `cache.maxBytes` | `null`: unlimited                                                    |

**Enter Configuration** uses these rules. Sessions started from the manual fields have no time
limit, and a blank network field means no emulation.

## Time

The capacity trace and `maxTimeS` run on the experiment clock, which starts at launch. With
`sessionStartTimeS: 5`, the session therefore begins 5 s into the trace. Start windows and
duration ranges give the same values as a simulator run with the same seed, `ueId` and `sessionId`.

## Faults

- `network.faults` selects requests by `videoId`, `resourceType`, `representationId`,
  `segmentIndex` and `attempt`, as in the simulator: the request is transferred, then fails.
- `browser.httpFaults` is browser only: `pathIncludes` with `status`, `truncateAfterBytes` and
  `occurrence` changes the HTTP response itself.

A failed request is first retried `requestRetry.maxRetries` times (default 0), `delayS` apart. After
that the resource waits before the ABR rule may request it again: `failureBackoffS` (default 0.5 s),
doubling with every further failure up to `failureBackoffMaxS` (default 8 s). Swiping to a video ends
its waits. `failureBackoffS: 0` requests again at once, which can repeat a failing download many
times. Waits appear as `RETRY_BACKOFF_STARTED` and `RETRY_BACKOFF_ENDED` in the events. The simulator
behaves the same.

## Earlier format

Earlier browser files have no `sessions`: the session parameters, `abr` and `playlist` stand at the
top level. The browser player still accepts them and prints a note; the simulator does not. To
convert a file, start it in the browser and take `browserExperiment.profile.experiment` from the
export, or move the settings:

| Earlier                                                            | Now                                |
| ------------------------------------------------------------------ | ---------------------------------- |
| `abr`                                                              | `sessions[0].abr`                  |
| `playlist`                                                         | `content.playlist`                 |
| `playlist[].manifestUrl`                                           | `browser.manifestUrls`             |
| `seed`, `userModel`, `scheduling` and the other session parameters | `sessions[0].config`               |
| `network: null` or `network.enabled: false`                        | `browser.networkEmulation: false`  |
| `maxTimeS: null`                                                   | `browser.timeLimit: false`         |
| `network.httpFaults`, or `network.faults` with `pathIncludes`      | `browser.httpFaults`               |
| `requestRetry.delayMs: 250`                                        | `requestRetry.delayS: 0.25`        |
| `scheduling.maxConcurrentRequests: 0`                              | `null`                             |
| `userModel.sessionStartDelayS`                                     | `sessionStartTimeS`                |
| `userModel.sessionStartWindowS`, `userModel.sessionDurationS`      | same names in `sessions[0].config` |

Earlier files that relied on defaults run differently now: they had 4 preload segments, no network
emulation and no time limit. Set these values explicitly to repeat such a run.
