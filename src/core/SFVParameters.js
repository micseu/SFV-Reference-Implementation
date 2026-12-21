/**
 * Single definition of every experiment parameter: name, type, limits, unit and default.
 *
 * The simulator is authoritative; the browser player uses the same names, limits and defaults.
 * `npm run docs:parameters` generates docs/PARAMETERS.md and `schemas/experiment-v1.schema.json`
 * from it; the tests fail while either is out of date.
 *
 * Field properties:
 * - type: integer, number, boolean, string, array, object, range ([min, max]), or trace
 *   ([[timeS, Mbps], ...])
 * - min / max: inclusive limits; exclusiveMin: exclusive lower limit
 * - default: value used when the parameter is left out (Infinity = unlimited)
 * - nullable: null is accepted and means unlimited, because JSON cannot express Infinity
 * - aliasOf: alternative spelling of another parameter of the same section
 * - enum: allowed values
 * - ruleConfig: parameters of the selected ABR rule, checked by `src/rules/registry.js`
 * - section / items / values: section that describes a nested object, each array item, or each
 *   value of a map
 * - description: one or two sentences for the parameter reference (docs/PARAMETERS.md, generated
 *   by `npm run docs:parameters`)
 * - simulatorOnly: why the browser player rejects the parameter
 *
 * The simulator checks the following elsewhere, often when it builds the run; they are stated here
 * for the JSON schema and the reference. test/parameters.test.js checks that the simulator rejects
 * values that break them.
 * - required: the parameter must be given
 * - nonEmpty: a string must not be empty, an array needs at least one item
 * - itemType: type of each item of an array, or of each value of an object; strings must not be
 *   empty
 * - itemMin / itemMax: inclusive limits of each item of an array or range
 */
// Hint for parameters that name a file, which the browser player cannot read.
const RUN_HINT = ' (experiment-config.input.json of a simulator run contains the trace)';

const NETWORK_LIMITS = {
  capacityMbps: {
    type: 'number',
    min: 0,
    default: 8,
    unit: 'Mbit/s',
    description:
      'Constant link capacity. All active requests of all sessions share it in equal parts.'
  },
  latencyMs: {
    type: 'number',
    min: 0,
    default: 50,
    unit: 'ms',
    description: 'Delay before the first byte of every request.'
  },
  cancelTailBytes: {
    type: 'number',
    min: 0,
    default: 0,
    unit: 'bytes',
    description: 'Bytes that a cancelled request still delivers before it ends.',
    simulatorOnly: 'cancelled requests use real HTTP'
  },
  cancelTailMs: {
    type: 'number',
    min: 0,
    default: 0,
    unit: 'ms',
    description: 'Time from cancelling a request until it ends.',
    simulatorOnly: 'cancelled requests use real HTTP'
  }
};

export const PARAMETERS = deepFreeze({
  experiment: {
    $schema: { type: 'string', description: 'Path or URL of the JSON schema, for editors.' },
    schemaVersion: {
      type: 'integer',
      enum: [1],
      required: true,
      description: 'Version of the file format.'
    },
    experimentId: {
      type: 'string',
      required: true,
      nonEmpty: true,
      description: 'Name of the experiment, written to all outputs.'
    },
    content: {
      type: 'object',
      section: 'content',
      description: 'Videos and their order.'
    },
    network: {
      type: 'object',
      section: 'network',
      description: 'Network that all sessions share.'
    },
    timingDefaults: {
      type: 'object',
      section: 'session',
      description:
        'Session parameters for all sessions. A session parameter replaces the default with the same name as a whole, also a section such as `scheduling`.'
    },
    sessions: {
      type: 'array',
      items: 'sessionEntry',
      required: true,
      nonEmpty: true,
      description: 'The sessions (users) of the experiment. The browser player runs exactly one.'
    },
    browser: {
      type: 'object',
      section: 'browser',
      description: 'Settings only for the browser player.'
    }
  },
  content: {
    datasetPath: {
      type: 'string',
      description:
        'Dataset file, relative to the experiment file. Without it and without `dataset`, the packaged fixtures/content/content.json.',
      simulatorOnly: 'it plays the media files; leave it out or set browser.manifestUrls'
    },
    dataset: {
      type: 'object',
      description: 'Dataset inline, instead of `datasetPath`.',
      simulatorOnly: 'it plays the media files; leave it out or set browser.manifestUrls'
    },
    videos: {
      type: 'array',
      itemType: 'string',
      description: 'IDs of the dataset videos that may be used. Without it, all of them.'
    },
    playlist: {
      type: 'array',
      itemType: 'string',
      nonEmpty: true,
      description:
        'Order in which the videos are shown. Without it, `videos`. The browser player requires one of the two.'
    }
  },
  network: {
    ...NETWORK_LIMITS,
    capacityTrace: {
      type: 'trace',
      description:
        'Capacity over time as `[[timeS, Mbps], ...]`, starting at time 0. Each value holds until the next entry. Instead of `capacityMbps`.'
    },
    capacityTracePath: {
      type: 'string',
      description:
        'File with the capacity trace, relative to the experiment file: an array or `{ "trace": [...] }`.',
      simulatorOnly: `the browser cannot read files; use capacityTrace${RUN_HINT}`
    },
    capacityGenerator: {
      type: 'object',
      section: 'capacityGenerator',
      description: 'Generates the capacity trace before the run. Instead of `capacityMbps`.'
    },
    faults: {
      type: 'array',
      items: 'fault',
      description:
        'Requests that fail. A request that matches all given selectors of an entry is transferred, then fails.'
    },
    resolvedCapacityTracePath: {
      type: 'string',
      description:
        'Written by `run-experiment` into its exported input: the file the trace came from. Not read.'
    }
  },
  capacityGenerator: {
    type: {
      type: 'string',
      enum: ['sequence', 'seeded'],
      required: true,
      description: '`sequence` uses `trace` as it is; `seeded` draws a trace from the seed.'
    },
    trace: { type: 'trace', description: 'Capacity trace of a `sequence` generator.' },
    seed: { type: 'integer', default: 1, description: 'Seed of a `seeded` generator.' },
    capacityChoicesMbps: {
      type: 'array',
      itemType: 'number',
      itemMin: 0,
      nonEmpty: true,
      unit: 'Mbit/s',
      description: 'Capacities that a `seeded` generator chooses from, with equal probability.'
    },
    holdDurationRangeS: {
      type: 'range',
      itemMin: 0,
      unit: 's',
      description: 'How long each capacity holds, drawn uniformly from `[min, max]`.'
    },
    changes: {
      type: 'integer',
      min: 0,
      max: 100000,
      description: 'Number of capacity changes after the first value.'
    }
  },
  fault: {
    videoId: { type: 'string', description: 'Only requests of this video.' },
    resourceType: {
      type: 'string',
      enum: ['manifest', 'init', 'media'],
      description: 'Only requests of this type.'
    },
    representationId: { type: 'string', description: 'Only requests of this quality.' },
    segmentIndex: { type: 'integer', min: 0, description: 'Only this media segment.' },
    attempt: {
      type: 'integer',
      min: 0,
      description: 'Only this attempt: 0 is the first request, 1 its first retry.'
    },
    reason: {
      type: 'string',
      description: 'Error recorded for the failed request. Default: `INJECTED_FAILURE`.'
    }
  },
  sessionEntry: {
    abr: {
      type: 'object',
      section: 'abrEntry',
      required: true,
      description: 'ABR rule of the session.'
    },
    config: {
      type: 'object',
      section: 'session',
      description: 'Parameters of the session, on top of `timingDefaults`.'
    }
  },
  abrEntry: {
    name: {
      type: 'string',
      required: true,
      nonEmpty: true,
      description:
        'Registered rule: `current` (B1, current video only), `prefetch` (B2, segment-count lookahead), or `adaptive` (seconds-normalized active and multi-video preload budgets with rate-modulated ABR).'
    },
    config: {
      type: 'object',
      ruleConfig: true,
      description: 'Parameters of the rule: the common ones below and those of the rule itself.'
    }
  },
  browser: {
    networkEmulation: {
      type: 'boolean',
      default: true,
      description:
        '`false`: no emulation; the browser uses the connection as it is, and `network` does not apply.'
    },
    timeLimit: {
      type: 'boolean',
      default: true,
      description:
        '`false`: no `maxTimeS`, for a session that a person ends. Cannot be combined with `maxTimeS`.'
    },
    httpFaults: {
      type: 'array',
      items: 'httpFault',
      description: 'Changes HTTP responses of the media server.'
    },
    manifestUrls: {
      type: 'object',
      itemType: 'string',
      description:
        'Manifest URL by video ID. Without it, the packaged `media/<videoId>/manifest-video-only.mpd`.'
    }
  },
  httpFault: {
    pathIncludes: {
      type: 'string',
      required: true,
      description: 'Only requests whose path contains this text.'
    },
    status: {
      type: 'integer',
      min: 400,
      max: 599,
      description: 'Respond with this HTTP status instead of the file.'
    },
    truncateAfterBytes: {
      type: 'integer',
      min: 0,
      unit: 'bytes',
      description: 'End the response after this many bytes.'
    },
    occurrence: {
      type: 'integer',
      min: 1,
      description: 'Only the n-th request of the same path; 1 is the first. Without it, every one.'
    }
  },
  // Common to all rules. A rule declares further parameters in its own `static parameters`.
  abr: {
    activeBufferTargetSegments: {
      type: 'integer',
      min: 1,
      default: 2,
      unit: 'segments',
      description:
        'Media segments of the current video that the rule keeps requested ahead of the playback position.'
    },
    max_preload_segments: {
      type: 'integer',
      min: 0,
      default: 6,
      unit: 'segments',
      description:
        'MPS: media segments of upcoming videos that may be cached or in flight at a time. `prefetch` only.'
    },
    preload_segments_per_video: {
      type: 'integer',
      min: 0,
      default: 2,
      unit: 'segments',
      description: 'PSPV: media segments preloaded per upcoming video. `prefetch` only.'
    },
    maxPreloadSegments: { type: 'integer', min: 0, aliasOf: 'max_preload_segments' },
    preloadSegmentsPerVideo: { type: 'integer', min: 0, aliasOf: 'preload_segments_per_video' },
    throughput: {
      type: 'object',
      section: 'throughput',
      description: 'Throughput estimator, as in dash.js.'
    },
    planSafetyFactor: {
      type: 'number',
      description:
        'Share of the signalled plan rate (`plan_downlink_mbps`) that caps the chosen quality. Default: `throughput.safetyFactor`.'
    },
    usePlanOnColdStart: {
      type: 'boolean',
      default: false,
      description:
        'Before the first throughput measurement, choose the quality from the plan rate instead of the lowest one.'
    }
  },
  throughput: {
    fastHalfLifeS: {
      type: 'number',
      default: 3,
      unit: 's',
      description: 'Half-life of the fast moving average.'
    },
    slowHalfLifeS: {
      type: 'number',
      default: 8,
      unit: 's',
      description: 'Half-life of the slow moving average.'
    },
    weightFactor: {
      type: 'number',
      default: 0.0015,
      unit: '1/ms',
      description: 'Weight of a sample per millisecond of its download time.'
    },
    safetyFactor: {
      type: 'number',
      default: 0.9,
      description: 'The rule uses this share of the lower of both averages to choose the quality.'
    },
    includeTtfb: {
      type: 'boolean',
      default: false,
      description:
        'Measure sample download time from request start (`endTime - startTime`, including queue wait and TTFB) instead of `endTime - firstByteTime`.'
    }
  },
  session: {
    sessionId: {
      type: 'string',
      description: 'Name of the session in the outputs. Default: `ue-<index>`.'
    },
    ueId: { type: 'integer', description: 'Number of the user. Default: index in `sessions`.' },
    runId: { type: 'string', description: 'Label written to the session record.' },
    seed: {
      type: 'integer',
      default: 1,
      description:
        'Seed for drawn session times (together with `ueId` and `sessionId`) and for a `seeded` user model without a seed of its own.'
    },
    playerBehavior: {
      type: 'string',
      description: 'Label written to the session record. Default: name of the rule.'
    },
    condition: {
      type: 'string',
      description: 'Label written to the session record. Default: `synthetic`.'
    },
    signalingLevel: {
      type: 'string',
      description: 'Label written to the session record. Default: `L0`.'
    },
    swipeProfile: {
      type: 'string',
      description: 'Label written to the session record. Default: `userModel.type`.'
    },
    latencyMeasurementSource: {
      type: 'string',
      description: 'Label for how playback start is measured, written to the session record.',
      simulatorOnly: 'the browser sets it itself'
    },
    maxTimeS: {
      type: 'number',
      exclusiveMin: 0,
      default: 30,
      unit: 's',
      description:
        'End of the run on the experiment clock. A session still running ends with `simulation_cutoff`.'
    },
    sessionStartTimeS: {
      type: 'number',
      min: 0,
      default: 0,
      unit: 's',
      description: 'Start of the session on the experiment clock.'
    },
    sessionStartWindowS: {
      type: 'range',
      itemMin: 0,
      unit: 's',
      description: 'Start drawn uniformly from `[min, max]`. Instead of `sessionStartTimeS`.'
    },
    sessionEndTimeS: {
      type: 'number',
      min: 0,
      unit: 's',
      description: 'End of the session on the experiment clock.'
    },
    sessionDurationS: {
      type: 'number',
      exclusiveMin: 0,
      unit: 's',
      description: 'End of the session, after its start. Instead of `sessionEndTimeS`.'
    },
    sessionDurationRangeS: {
      type: 'range',
      itemMin: 0,
      unit: 's',
      description: 'Duration drawn uniformly from `[min, max]`. Instead of `sessionDurationS`.'
    },
    swipeTimesS: {
      type: 'array',
      itemType: 'number',
      itemMin: 0,
      unit: 's',
      description:
        'Swipe times after the session start; short for a `sequence` user model. Instead of `userModel`.'
    },
    userModel: { type: 'object', section: 'userModel', description: 'When the user swipes.' },
    scheduling: { type: 'object', section: 'scheduling', description: 'Request scheduling.' },
    cache: { type: 'object', section: 'cache', description: 'Segment cache of the session.' },
    requestRetry: {
      type: 'object',
      section: 'requestRetry',
      description: 'Behaviour after failed requests.'
    },
    playbackTiming: {
      type: 'object',
      section: 'playbackTiming',
      description: 'Simulated delays of the player. Without it, playback reacts without delay.',
      simulatorOnly: 'the browser measures playback timing itself'
    },
    diagnostics: { type: 'object', section: 'diagnostics', description: 'Additional output.' },
    capReport: {
      type: 'object',
      section: 'capReport',
      description: 'CAP reports to the network (VQEG collaboration).'
    },
    transport: {
      type: 'object',
      section: 'transport',
      description: 'Network of this session, only used when the experiment has no `network`.',
      simulatorOnly: 'use network'
    },
    rule: {
      type: 'object',
      ruleConfig: true,
      description: 'Rule parameters, only used when the session has no `abr.config`.',
      simulatorOnly: 'use abr.config'
    }
  },
  transport: { ...NETWORK_LIMITS },
  userModel: {
    type: {
      type: 'string',
      enum: ['sequence', 'seeded', 'jung_2025', 'hunt_then_watch'],
      required: true,
      description:
        '`sequence` swipes at `swipeTimesS`; `seeded` draws uniform watch times from `watchDurationRangeS`; `jung_2025` draws completion-share quartiles; `hunt_then_watch` alternates bursts of rapid skips with engaged watches.'
    },
    seed: { type: 'integer', description: 'Seed of a random user model. Default: session `seed`.' },
    swipeTimesS: {
      type: 'array',
      itemType: 'number',
      itemMin: 0,
      unit: 's',
      description: 'Swipe times of a `sequence` model, after the session start.'
    },
    tracePath: {
      type: 'string',
      description:
        'File with the swipe times, relative to the experiment file: an array or `{ "swipeTimesS": [...] }`.',
      simulatorOnly: `the browser cannot read files; use swipeTimesS${RUN_HINT}`
    },
    watchDurationRangeS: {
      type: 'range',
      itemMin: 0,
      unit: 's',
      description: 'Watch time per video of a `seeded` model, drawn uniformly from `[min, max]`.'
    },
    videoDurationsS: {
      type: 'array',
      itemType: 'number',
      itemMin: 0.001,
      nonEmpty: true,
      unit: 's',
      description:
        'Clip durations `[d_1, ...]` along the playlist used by `jung_2025` and `hunt_then_watch` (inferred from the dataset in the simulator when omitted; required in the browser player).'
    },
    resolvedTracePath: {
      type: 'string',
      description:
        'Written by `run-experiment` into its exported input: the file the swipe times came from. Not read.'
    }
  },
  scheduling: {
    requestProgress: {
      type: 'boolean',
      default: false,
      description: 'Download progress also prompts a decision of the ABR rule.'
    },
    swipeCancellation: {
      type: 'boolean',
      default: true,
      description: 'A swipe cancels the open init and media requests of the video left.'
    },
    maxConcurrentRequests: {
      type: 'integer',
      min: 1,
      default: Infinity,
      nullable: true,
      description: 'Requests of the session at a time; further ones wait in a queue.'
    }
  },
  cache: {
    maxBytes: {
      type: 'integer',
      min: 0,
      default: Infinity,
      nullable: true,
      unit: 'bytes',
      description: 'Size of the segment cache. A segment that does not fit is not cached.'
    }
  },
  requestRetry: {
    maxRetries: {
      type: 'integer',
      min: 0,
      max: 100,
      default: 0,
      description: 'Retries of a failed request, without the rule deciding again.'
    },
    delayS: {
      type: 'number',
      min: 0,
      default: 0.25,
      unit: 's',
      description: 'Wait before each retry.'
    },
    failureBackoffS: {
      type: 'number',
      min: 0,
      default: 0.5,
      unit: 's',
      description:
        'After a failure without a retry left: wait before the rule may request the resource again. Doubles with every further failure; 0 means no wait.'
    },
    failureBackoffMaxS: {
      type: 'number',
      min: 0,
      default: 8,
      unit: 's',
      description: 'Longest wait of `failureBackoffS`.'
    }
  },
  playbackTiming: {
    mode: {
      type: 'string',
      enum: ['causal-simple', 'browser-platform-trace'],
      required: true,
      description:
        '`causal-simple` uses the fixed delays below; `browser-platform-trace` uses delays measured in a browser recording, written by the replay scripts.'
    },
    slotPreparationS: {
      type: 'number',
      min: 0,
      max: 1e5,
      unit: 's',
      description: '`causal-simple`: time to prepare the player for a video before appending.'
    },
    appendProcessingS: {
      type: 'number',
      min: 0,
      max: 1e5,
      unit: 's',
      description: '`causal-simple`: time each append takes; appends run one after another.'
    },
    startupDelayS: {
      type: 'number',
      min: 0,
      max: 1e5,
      unit: 's',
      description: '`causal-simple`: time from the first append until playback starts.'
    },
    recoveryDelayS: {
      type: 'number',
      min: 0,
      max: 1e5,
      unit: 's',
      description: '`causal-simple`: time from new data until a stalled playback resumes.'
    },
    observationIntervalS: {
      type: 'number',
      min: 0.001,
      max: 1e5,
      unit: 's',
      description: '`causal-simple`: interval of playback position samples.'
    },
    videos: {
      type: 'object',
      values: 'playbackTimingVideo',
      description: '`browser-platform-trace`: measured delays by video ID.'
    }
  },
  playbackTimingVideo: {
    slotReadyAtS: {
      type: 'number',
      min: 0,
      max: 1e5,
      unit: 's',
      description: 'When the player was ready for the video, after the session start.'
    },
    startupDelayS: {
      type: 'number',
      min: 0,
      max: 1e5,
      unit: 's',
      description: 'Time from the first append until playback started.'
    },
    recoveryDelayS: {
      type: 'number',
      min: 0,
      max: 1e5,
      unit: 's',
      description: 'Time from new data until a stalled playback resumed.'
    },
    sampleOffsetsS: {
      type: 'array',
      itemType: 'number',
      itemMin: 0,
      itemMax: 100000,
      nonEmpty: true,
      unit: 's',
      description: 'Times of playback position samples after playback start.'
    }
  },
  diagnostics: {
    abrDecisions: {
      type: 'boolean',
      default: false,
      description:
        'Record every ABR decision with its input, for the replay checks. Makes outputs much larger.'
    }
  },
  capReport: {
    bufferDeltaS: {
      type: 'number',
      exclusiveMin: 0,
      default: 1,
      unit: 's',
      description: 'A buffer change of at least this much triggers a report.'
    },
    minIntervalS: {
      type: 'number',
      min: 0,
      default: 1,
      unit: 's',
      description: 'Shortest time between two reports of a session.'
    }
  }
});

/** Title and introduction of each section, for the parameter reference. */
export const SECTIONS = deepFreeze({
  experiment: { title: 'Experiment file', description: 'Top level of an experiment file.' },
  content: { title: 'Content' },
  network: {
    title: 'Network',
    description:
      'Give at most one of `capacityMbps`, `capacityTrace`, `capacityTracePath` and `capacityGenerator`.'
  },
  capacityGenerator: { title: 'Capacity generator' },
  fault: {
    title: 'Network faults',
    description: 'Selectors left out match every request. They work in both players.'
  },
  sessionEntry: { title: 'Session' },
  abrEntry: { title: 'ABR rule' },
  abr: {
    title: 'Common rule parameters',
    description:
      'Every rule accepts these. Parameters of a single rule are listed under [Rule parameters](#rule-parameters).'
  },
  throughput: { title: 'Throughput estimator' },
  session: {
    title: 'Session parameters',
    description:
      'Give at most one of the start parameters and one of the end parameters. Without an end, the session runs until `maxTimeS`. In a run with several sessions, a session without start or end gets them drawn from its seed and `maxTimeS`; `run-experiment` prints the drawn values.'
  },
  transport: {
    title: 'Session network',
    description: 'Same meaning as under [Network](#network).'
  },
  userModel: { title: 'User model' },
  scheduling: { title: 'Scheduling' },
  cache: { title: 'Cache' },
  requestRetry: { title: 'Failed requests' },
  playbackTiming: { title: 'Playback timing' },
  playbackTimingVideo: { title: 'Measured playback timing of a video' },
  diagnostics: { title: 'Diagnostics' },
  capReport: { title: 'CAP reports' },
  browser: {
    title: 'Browser player',
    description: 'The simulator checks these settings but does not use them.'
  },
  httpFault: { title: 'HTTP faults', description: 'Browser player only.' }
});

/** Defaults per section, e.g. `PARAMETER_DEFAULTS.network.latencyMs`. */
export const PARAMETER_DEFAULTS = deepFreeze(
  Object.fromEntries(
    Object.entries(PARAMETERS).map(([section, fields]) => [section, parameterDefaults(fields)])
  )
);

/**
 * Session timing the simulator applies to runs with more than one session when a session sets no
 * start or no end. Fractions refer to `maxTimeS`.
 */
export const MULTI_UE_DEFAULTS = deepFreeze({
  startWindowFraction: 0.2,
  startWindowLimitS: 5,
  durationFractions: [0.35, 0.6]
});

// Names that are valid for the browser player or elsewhere, with the simulator's equivalent.
const HINTS = {
  'requestRetry.delayMs': 'use delayS (seconds)',
  'userModel.sessionDurationS': 'set sessionDurationS in the session config',
  'userModel.sessionStartDelayS': 'set sessionStartTimeS in the session config',
  'userModel.sessionStartWindowS': 'set sessionStartWindowS in the session config',
  'fault.pathIncludes':
    'select faults by videoId, resourceType, representationId or segmentIndex, or use browser.httpFaults',
  'network.httpFaults': 'use browser.httpFaults',
  'network.enabled': 'use browser.networkEmulation'
};

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Throw on any key that the section does not define, including nested sections. Values are not
 * checked here: a key that nobody reads would otherwise be ignored without notice.
 */
export function assertKnownParameters(value, section, path) {
  if (!isObject(value)) return;
  const fields = PARAMETERS[section];
  for (const [key, nested] of Object.entries(value)) {
    if (!Object.hasOwn(fields, key)) {
      const hint = HINTS[`${section}.${key}`];
      throw new TypeError(`${path}.${key} is not supported${hint ? `; ${hint}` : ''}`);
    }
    const field = fields[key];
    // Top-level parameters are reported without the "experiment." prefix of their parent.
    const nestedPath = section === 'experiment' ? key : `${path}.${key}`;
    if (field.section) assertKnownParameters(nested, field.section, nestedPath);
    if (field.items && Array.isArray(nested))
      nested.forEach((item, i) => assertKnownParameters(item, field.items, `${nestedPath}[${i}]`));
    if (field.values && isObject(nested))
      for (const [id, item] of Object.entries(nested))
        assertKnownParameters(item, field.values, `${nestedPath}.${id}`);
  }
}

const isRangeOfNumbers = value =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every(Number.isFinite) &&
  value[0] <= value[1];
const TYPES = {
  integer: { label: 'a safe integer', check: Number.isSafeInteger },
  number: { label: 'a finite number', check: Number.isFinite },
  boolean: { label: 'boolean', check: value => typeof value === 'boolean' },
  string: { label: 'a string', check: value => typeof value === 'string' },
  array: { label: 'an array', check: Array.isArray },
  object: { label: 'an object', check: isObject },
  range: { label: 'a [min, max] pair of numbers', check: isRangeOfNumbers }
};

function isValidValue(value, field) {
  if (field.nullable && value === null) return true;
  return (
    TYPES[field.type].check(value) &&
    (field.min === undefined || value >= field.min) &&
    (field.max === undefined || value <= field.max) &&
    (field.exclusiveMin === undefined || value > field.exclusiveMin) &&
    (field.enum === undefined || field.enum.includes(value))
  );
}

/** Check a value against one field definition and return it. */
export function assertParameterValue(value, field, path) {
  if (isValidValue(value, field)) return value;
  const limits = [
    field.min === undefined ? null : `>= ${field.min}`,
    field.exclusiveMin === undefined ? null : `> ${field.exclusiveMin}`,
    field.max === undefined ? null : `<= ${field.max}`
  ].filter(Boolean);
  throw new TypeError(
    `${path} must be ${field.enum ? `one of ${field.enum.join(', ')}` : TYPES[field.type].label}` +
      (limits.length ? ` ${limits.join(' and ')}` : '') +
      (field.nullable ? ', or null for unlimited' : '')
  );
}

/** Whether a value has the type and limits of a parameter in PARAMETERS. */
export function isValidParameter(value, section, name) {
  return isValidValue(value, PARAMETERS[section][name]);
}

/** Like isValidParameter, but throws an error that names the parameter and its limits. */
export function assertParameter(value, section, name, path) {
  return assertParameterValue(value, PARAMETERS[section][name], path);
}

/** Check definitions that were not written in this file, such as those of an ABR rule. */
export function assertParameterDefinitions(fields, owner) {
  const supported = [
    'type',
    'min',
    'max',
    'exclusiveMin',
    'default',
    'nullable',
    'enum',
    'unit',
    'description'
  ];
  for (const [name, field] of Object.entries(fields)) {
    if (!isObject(field) || !Object.hasOwn(TYPES, field.type))
      throw new TypeError(`${owner}: parameter ${name} needs a type: ${Object.keys(TYPES)}`);
    for (const key of Object.keys(field))
      if (!supported.includes(key))
        throw new TypeError(`${owner}: parameter ${name} has unknown property ${key}`);
    // Infinity is the default for unlimited values, as in PARAMETERS.
    if (field.default !== undefined && !(field.nullable && field.default === Infinity))
      assertParameterValue(field.default, field, `${owner}: default of ${name}`);
  }
}

/** Defaults of a set of field definitions. */
export function parameterDefaults(fields) {
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([, field]) => field.default !== undefined)
      .map(([name, field]) => [name, field.default])
  );
}

function deepFreeze(value) {
  for (const nested of Object.values(value))
    if (nested !== null && typeof nested === 'object') deepFreeze(nested);
  return Object.freeze(value);
}
