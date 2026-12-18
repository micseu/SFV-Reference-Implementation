/**
 * Single definition of every experiment parameter: name, type, limits, unit and default.
 *
 * The simulator is authoritative; the browser player uses the same names, limits and defaults.
 * `schemas/experiment-v1.schema.json` describes the same parameters; a test keeps both in sync.
 *
 * Field properties:
 * - type: integer, number, boolean, string, array, object, range ([min, max]), or trace
 *   ([[timeS, Mbps], ...])
 * - min / max: inclusive limits; exclusiveMin: exclusive lower limit
 * - default: value used when the parameter is left out (Infinity = unlimited)
 * - nullable: null is accepted and means unlimited, because JSON cannot express Infinity
 * - aliasOf: alternative spelling of another parameter of the same section
 * - enum: allowed values of a string
 * - ruleConfig: parameters of the selected ABR rule, checked by `src/rules/registry.js`
 * - section / items / values: section that describes a nested object, each array item, or each
 *   value of a map
 */
const NETWORK_LIMITS = {
  capacityMbps: { type: 'number', min: 0, default: 8, unit: 'Mbit/s' },
  latencyMs: { type: 'number', min: 0, default: 50, unit: 'ms' },
  cancelTailBytes: { type: 'number', min: 0, default: 0, unit: 'bytes' },
  cancelTailMs: { type: 'number', min: 0, default: 0, unit: 'ms' }
};

export const PARAMETERS = deepFreeze({
  experiment: {
    $schema: { type: 'string' },
    schemaVersion: { type: 'integer' },
    experimentId: { type: 'string' },
    content: { type: 'object', section: 'content' },
    network: { type: 'object', section: 'network' },
    timingDefaults: { type: 'object', section: 'session' },
    sessions: { type: 'array', items: 'sessionEntry' },
    browser: { type: 'object', section: 'browser' }
  },
  content: {
    datasetPath: { type: 'string' },
    dataset: { type: 'object' },
    videos: { type: 'array' },
    playlist: { type: 'array' }
  },
  network: {
    ...NETWORK_LIMITS,
    capacityTrace: { type: 'trace' },
    capacityTracePath: { type: 'string' },
    capacityGenerator: { type: 'object', section: 'capacityGenerator' },
    faults: { type: 'array', items: 'fault' },
    // Written by run-experiment into its exported input, which can be run again.
    resolvedCapacityTracePath: { type: 'string' }
  },
  capacityGenerator: {
    type: { type: 'string' },
    trace: { type: 'trace' },
    seed: { type: 'integer', default: 1 },
    capacityChoicesMbps: { type: 'array' },
    holdDurationRangeS: { type: 'range', unit: 's' },
    changes: { type: 'integer', min: 0, max: 100000 }
  },
  fault: {
    videoId: { type: 'string' },
    resourceType: { type: 'string' },
    representationId: { type: 'string' },
    segmentIndex: { type: 'integer', min: 0 },
    attempt: { type: 'integer', min: 0 },
    reason: { type: 'string' }
  },
  sessionEntry: {
    abr: { type: 'object', section: 'abrEntry' },
    config: { type: 'object', section: 'session' }
  },
  abrEntry: {
    name: { type: 'string' },
    config: { type: 'object', ruleConfig: true }
  },
  // Settings of the browser player that the simulator has no counterpart for. It checks them, but
  // does not use them.
  browser: {
    // false: no emulation, the browser uses the connection as it is.
    networkEmulation: { type: 'boolean', default: true },
    // false: no maxTimeS, for sessions that a person ends.
    timeLimit: { type: 'boolean', default: true },
    httpFaults: { type: 'array', items: 'httpFault' },
    // Manifest URL by videoId, for media other than the packaged fixtures.
    manifestUrls: { type: 'object' }
  },
  httpFault: {
    pathIncludes: { type: 'string' },
    status: { type: 'integer', min: 400, max: 599 },
    truncateAfterBytes: { type: 'integer', min: 0, unit: 'bytes' },
    occurrence: { type: 'integer', min: 1 }
  },
  // Common to all rules. A rule declares further parameters in its own `static parameters`.
  abr: {
    activeBufferTargetSegments: { type: 'integer', min: 1, default: 2, unit: 'segments' },
    max_preload_segments: { type: 'integer', min: 0, default: 6, unit: 'segments' },
    preload_segments_per_video: { type: 'integer', min: 0, default: 2, unit: 'segments' },
    maxPreloadSegments: { type: 'integer', min: 0, aliasOf: 'max_preload_segments' },
    preloadSegmentsPerVideo: { type: 'integer', min: 0, aliasOf: 'preload_segments_per_video' },
    throughput: { type: 'object', section: 'throughput' },
    // Falls back to throughput.safetyFactor, so it has no default of its own.
    planSafetyFactor: { type: 'number' },
    usePlanOnColdStart: { type: 'boolean', default: false }
  },
  throughput: {
    fastHalfLifeS: { type: 'number', default: 3, unit: 's' },
    slowHalfLifeS: { type: 'number', default: 8, unit: 's' },
    weightFactor: { type: 'number', default: 0.0015, unit: '1/ms' },
    safetyFactor: { type: 'number', default: 0.9 }
  },
  session: {
    sessionId: { type: 'string' },
    ueId: { type: 'integer' },
    runId: { type: 'string' },
    seed: { type: 'integer', default: 1 },
    playerBehavior: { type: 'string' },
    condition: { type: 'string' },
    signalingLevel: { type: 'string' },
    swipeProfile: { type: 'string' },
    latencyMeasurementSource: { type: 'string' },
    maxTimeS: { type: 'number', exclusiveMin: 0, default: 30, unit: 's' },
    sessionStartTimeS: { type: 'number', min: 0, default: 0, unit: 's' },
    sessionStartWindowS: { type: 'range', unit: 's' },
    sessionEndTimeS: { type: 'number', min: 0, unit: 's' },
    sessionDurationS: { type: 'number', exclusiveMin: 0, unit: 's' },
    sessionDurationRangeS: { type: 'range', unit: 's' },
    swipeTimesS: { type: 'array', unit: 's' },
    userModel: { type: 'object', section: 'userModel' },
    scheduling: { type: 'object', section: 'scheduling' },
    cache: { type: 'object', section: 'cache' },
    requestRetry: { type: 'object', section: 'requestRetry' },
    playbackTiming: { type: 'object', section: 'playbackTiming' },
    diagnostics: { type: 'object', section: 'diagnostics' },
    capReport: { type: 'object', section: 'capReport' },
    // Used only when the experiment has no `network`.
    transport: { type: 'object', section: 'transport' },
    // Used only when the session has no `abr.config`.
    rule: { type: 'object', ruleConfig: true }
  },
  transport: { ...NETWORK_LIMITS },
  userModel: {
    type: { type: 'string' },
    seed: { type: 'integer' },
    swipeTimesS: { type: 'array', unit: 's' },
    tracePath: { type: 'string' },
    watchDurationRangeS: { type: 'range', unit: 's' },
    // Written by run-experiment into its exported input, which can be run again.
    resolvedTracePath: { type: 'string' }
  },
  scheduling: {
    requestProgress: { type: 'boolean', default: false },
    swipeCancellation: { type: 'boolean', default: true },
    maxConcurrentRequests: { type: 'integer', min: 1, default: Infinity, nullable: true }
  },
  cache: {
    maxBytes: { type: 'integer', min: 0, default: Infinity, nullable: true, unit: 'bytes' }
  },
  requestRetry: {
    maxRetries: { type: 'integer', min: 0, max: 100, default: 0 },
    delayS: { type: 'number', min: 0, default: 0.25, unit: 's' },
    // After a failure without a retry left: wait before the rule may request the resource again.
    // Doubles with every further failure, up to the maximum. 0 means no wait.
    failureBackoffS: { type: 'number', min: 0, default: 0.5, unit: 's' },
    failureBackoffMaxS: { type: 'number', min: 0, default: 8, unit: 's' }
  },
  playbackTiming: {
    mode: { type: 'string' },
    slotPreparationS: { type: 'number', min: 0, max: 1e5, unit: 's' },
    appendProcessingS: { type: 'number', min: 0, max: 1e5, unit: 's' },
    startupDelayS: { type: 'number', min: 0, max: 1e5, unit: 's' },
    recoveryDelayS: { type: 'number', min: 0, max: 1e5, unit: 's' },
    observationIntervalS: { type: 'number', min: 0.001, max: 1e5, unit: 's' },
    videos: { type: 'object', values: 'playbackTimingVideo' }
  },
  playbackTimingVideo: {
    slotReadyAtS: { type: 'number', min: 0, max: 1e5, unit: 's' },
    startupDelayS: { type: 'number', min: 0, max: 1e5, unit: 's' },
    recoveryDelayS: { type: 'number', min: 0, max: 1e5, unit: 's' },
    sampleOffsetsS: { type: 'array', unit: 's' }
  },
  diagnostics: {
    abrDecisions: { type: 'boolean', default: false }
  },
  capReport: {
    bufferDeltaS: { type: 'number', exclusiveMin: 0, default: 1, unit: 's' },
    minIntervalS: { type: 'number', min: 0, default: 1, unit: 's' }
  }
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
  const supported = ['type', 'min', 'max', 'exclusiveMin', 'default', 'nullable', 'enum', 'unit'];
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
