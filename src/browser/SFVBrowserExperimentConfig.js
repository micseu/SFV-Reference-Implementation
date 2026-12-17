import {
  assertKnownParameters,
  assertParameter,
  PARAMETER_DEFAULTS,
  parameterDefaults,
  PARAMETERS
} from '../core/SFVParameters.js';
import { assertRuleConfig, ruleNames, ruleParameters } from '../rules/registry.js';
import {
  resolveCapacityGenerator,
  resolveUserInteractions
} from '../simulation/generators/SFVGenerators.js';
import { resolveSessionTiming } from '../simulation/SFVSessionTiming.js';

export const BROWSER_EXPERIMENT_SCHEMA_VERSION = 1;

// Simulator session parameters that the browser format takes at the top level.
const SESSION_LABELS = ['runId', 'playerBehavior', 'condition', 'signalingLevel', 'swipeProfile'];
const SESSION_TIMING = [
  'sessionStartTimeS',
  'sessionStartWindowS',
  'sessionEndTimeS',
  'sessionDurationS',
  'sessionDurationRangeS'
];
const TOP_LEVEL = [
  'schemaVersion',
  'experimentId',
  'abr',
  'playlist',
  'network',
  'sessionId',
  'ueId',
  'seed',
  'maxTimeS',
  'swipeTimesS',
  'userModel',
  'cache',
  'scheduling',
  'requestRetry',
  'diagnostics',
  'capReport',
  ...SESSION_LABELS,
  ...SESSION_TIMING
];
const NETWORK = ['capacityMbps', 'capacityTrace', 'capacityGenerator', 'latencyMs', 'faults'];
const DEFAULT_NETWORK = PARAMETER_DEFAULTS.network;
const USER_MODEL = ['type', 'seed', 'swipeTimesS', 'watchDurationRangeS'];

// Simulator parameters without a browser equivalent.
const SIMULATOR_ONLY = {
  'experiment.playbackTiming': 'the browser measures playback timing itself',
  'experiment.latencyMeasurementSource': 'the browser sets it itself',
  'experiment.transport': 'use network',
  'experiment.rule': 'use abr.config',
  'network.cancelTailBytes': 'cancelled requests use real HTTP',
  'network.cancelTailMs': 'cancelled requests use real HTTP',
  'network.capacityTracePath': 'the browser cannot read files; use capacityTrace',
  'userModel.tracePath': 'the browser cannot read files; use swipeTimesS'
};

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function object(value, name) {
  if (!isObject(value)) throw new TypeError(`${name} must be an object`);
  return value;
}
function keys(value, allowed, name) {
  for (const key of Object.keys(value)) {
    if (allowed.includes(key)) continue;
    const hint = SIMULATOR_ONLY[`${name}.${key}`];
    throw new TypeError(
      `${name}.${key} is not supported${hint ? ` by the browser player; ${hint}` : ''}`
    );
  }
}
function finiteNumber(value, name, { min = 0, integer = false } = {}) {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < min ||
    (integer && !Number.isSafeInteger(value))
  ) {
    throw new TypeError(
      `${name} must be a ${integer ? 'safe integer' : 'finite number'} >= ${min}`
    );
  }
  return value;
}
/** Simulator defaults of a section, with the given values on top; every value is checked. */
function section(value, name, path = name) {
  const config = object(value ?? {}, path);
  keys(config, Object.keys(PARAMETERS[name]), path);
  const resolved = { ...PARAMETER_DEFAULTS[name] };
  for (const [key, entry] of Object.entries(config))
    if (entry !== undefined) resolved[key] = assertParameter(entry, name, key, `${path}.${key}`);
  // JSON cannot express Infinity: exported configurations state null for unlimited.
  for (const key of Object.keys(resolved)) if (resolved[key] === Infinity) resolved[key] = null;
  return resolved;
}
function validatedCapacityTrace(trace) {
  if (
    !Array.isArray(trace) ||
    !trace.length ||
    trace.some(
      (entry, i) =>
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        !Number.isFinite(entry[0]) ||
        entry[0] < 0 ||
        !Number.isFinite(entry[1]) ||
        entry[1] < 0 ||
        (i === 0 && entry[0] !== 0) ||
        (i > 0 && entry[0] <= trace[i - 1][0])
    )
  ) {
    throw new TypeError(
      'network.capacityTrace must start at time 0 and contain increasing [timeS, capacityMbps] pairs'
    );
  }
}

/**
 * Translate names and values of earlier browser configurations to the simulator's. Returns a new
 * object; every translation is reported through `warn`.
 */
function translateDeprecated(value, warn) {
  const input = { ...value };
  const move = (container, oldName, newName, convert = x => x) => {
    if (!isObject(input[container]) || input[container][oldName] === undefined) return;
    const { [oldName]: old, ...rest } = input[container];
    input[container] = rest;
    const [section, key] = newName.split('.');
    const target = key ? (input[section] = { ...input[section] }) : input;
    if (target[key ?? section] !== undefined)
      throw new TypeError(`Use ${newName} OR ${container}.${oldName} (deprecated)`);
    target[key ?? section] = convert(old);
    warn(`${container}.${oldName} is deprecated; use ${newName}`);
  };
  move('requestRetry', 'delayMs', 'requestRetry.delayS', ms =>
    typeof ms === 'number' ? ms / 1000 : ms
  );
  move('userModel', 'sessionStartDelayS', 'sessionStartTimeS');
  move('userModel', 'sessionStartWindowS', 'sessionStartWindowS');
  move('userModel', 'sessionDurationS', 'sessionDurationS');
  if (isObject(input.scheduling) && input.scheduling.maxConcurrentRequests === 0) {
    input.scheduling = { ...input.scheduling, maxConcurrentRequests: null };
    warn('scheduling.maxConcurrentRequests: 0 is deprecated; use null for unlimited');
  }
  if (isObject(input.network) && Array.isArray(input.network.faults)) {
    const isHttpFault = fault => isObject(fault) && 'pathIncludes' in fault;
    const httpFaults = input.network.faults.filter(isHttpFault);
    if (httpFaults.length) {
      const faults = input.network.faults.filter(fault => !isHttpFault(fault));
      input.network = {
        ...input.network,
        httpFaults: [...(input.network.httpFaults ?? []), ...httpFaults]
      };
      if (faults.length) input.network.faults = faults;
      else delete input.network.faults;
      warn('network.faults entries with pathIncludes are deprecated; use network.httpFaults');
    }
  }
  return input;
}

function validatedAbr(value) {
  const abr = object(value, 'abr');
  keys(abr, ['name', 'config'], 'abr');
  if (!ruleNames().includes(abr.name))
    throw new TypeError(`abr.name must be one of ${ruleNames().join(', ')}`);
  const rule = { ...object(abr.config ?? {}, 'abr.config') };
  assertRuleConfig(abr.name, rule, 'abr.config');
  for (const [key, field] of Object.entries(PARAMETERS.abr)) {
    if (rule[key] === undefined) continue;
    if (field.section) section(rule[key], field.section, `abr.config.${key}`);
    else assertParameter(rule[key], 'abr', key, `abr.config.${key}`);
    if (field.aliasOf) {
      // As in the rules, the main spelling wins. Only that one is exported.
      rule[field.aliasOf] ??= rule[key];
      delete rule[key];
    }
  }
  return {
    name: abr.name,
    config: { ...PARAMETER_DEFAULTS.abr, ...parameterDefaults(ruleParameters(abr.name)), ...rule }
  };
}

function validatedPlaylist(playlist) {
  if (!Array.isArray(playlist) || !playlist.length)
    throw new TypeError('playlist must be a nonempty array');
  const seen = new Set();
  return playlist.map((entry, index) => {
    const item =
      typeof entry === 'string' ? { videoId: entry } : object(entry, `playlist[${index}]`);
    keys(item, ['videoId', 'manifestUrl'], `playlist[${index}]`);
    if (typeof item.videoId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(item.videoId))
      throw new TypeError(`playlist[${index}].videoId must contain only letters, digits, _ or -`);
    if (seen.has(item.videoId))
      throw new TypeError(`Duplicate videoId in playlist: ${item.videoId}`);
    seen.add(item.videoId);
    if (item.manifestUrl !== undefined) {
      if (typeof item.manifestUrl !== 'string' || !item.manifestUrl.trim())
        throw new TypeError(`playlist[${index}].manifestUrl must be a nonempty URL`);
      let url;
      try {
        url = new URL(item.manifestUrl, 'http://localhost/');
      } catch {
        throw new TypeError(`playlist[${index}].manifestUrl is not a valid URL`);
      }
      if (!['http:', 'https:'].includes(url.protocol))
        throw new TypeError(`playlist[${index}].manifestUrl must use HTTP(S)`);
    }
    return { ...item };
  });
}

function validatedHttpFaults(faults) {
  if (!Array.isArray(faults)) throw new TypeError('network.httpFaults must be an array');
  for (const [i, f] of faults.entries()) {
    const path = `network.httpFaults[${i}]`;
    object(f, path);
    keys(f, ['pathIncludes', 'status', 'truncateAfterBytes', 'occurrence'], path);
    if (typeof f.pathIncludes !== 'string')
      throw new TypeError(`${path}.pathIncludes must be a string`);
    if (f.status !== undefined)
      finiteNumber(f.status, `${path}.status`, { integer: true, min: 400 });
    if (f.status !== undefined && f.status > 599)
      throw new TypeError('HTTP fault status must be <= 599');
    if (f.truncateAfterBytes !== undefined)
      finiteNumber(f.truncateAfterBytes, `${path}.truncateAfterBytes`, { integer: true });
    if (f.occurrence !== undefined)
      finiteNumber(f.occurrence, `${path}.occurrence`, { integer: true, min: 1 });
  }
}

/** Without `network` the simulator's default network applies; `null` means no emulation. */
function validatedNetwork(value) {
  if (value === null) return null;
  const n = object(value ?? {}, 'network');
  keys(n, [...NETWORK, 'enabled', 'httpFaults'], 'network');
  if (n.enabled !== undefined && typeof n.enabled !== 'boolean')
    throw new TypeError('network.enabled must be boolean');
  if (
    n.capacityGenerator !== undefined &&
    (n.capacityTrace !== undefined || n.capacityMbps !== undefined)
  ) {
    throw new TypeError('Use network.capacityGenerator OR capacityTrace/capacityMbps');
  }
  if (n.capacityTrace !== undefined && n.capacityMbps !== undefined)
    throw new TypeError('Use network.capacityTrace OR capacityMbps');
  if (n.capacityMbps !== undefined)
    assertParameter(n.capacityMbps, 'network', 'capacityMbps', 'network.capacityMbps');
  if (n.capacityTrace !== undefined) validatedCapacityTrace(n.capacityTrace);
  if (n.latencyMs !== undefined)
    assertParameter(n.latencyMs, 'network', 'latencyMs', 'network.latencyMs');
  if (n.faults !== undefined) {
    if (!Array.isArray(n.faults)) throw new TypeError('network.faults must be an array');
    for (const [i, fault] of n.faults.entries()) {
      const path = `network.faults[${i}]`;
      assertKnownParameters(object(fault, path), 'fault', path);
      for (const [key, entry] of Object.entries(fault))
        assertParameter(entry, 'fault', key, `${path}.${key}`);
    }
  }
  if (n.httpFaults !== undefined) validatedHttpFaults(n.httpFaults);
  if (n.capacityGenerator !== undefined) {
    object(n.capacityGenerator, 'network.capacityGenerator');
    assertKnownParameters(n.capacityGenerator, 'capacityGenerator', 'network.capacityGenerator');
    validatedCapacityTrace(resolveCapacityGenerator(n.capacityGenerator).trace);
  }
  const network = { ...structuredClone(n), latencyMs: n.latencyMs ?? DEFAULT_NETWORK.latencyMs };
  if (n.capacityTrace === undefined && n.capacityGenerator === undefined)
    network.capacityMbps ??= DEFAULT_NETWORK.capacityMbps;
  return network;
}

function validatedUserModel(input) {
  if (input.swipeTimesS !== undefined) {
    if (input.userModel !== undefined && input.userModel !== null)
      throw new TypeError('Specify userModel or swipeTimesS, not both');
    return { type: 'sequence', swipeTimesS: structuredClone(input.swipeTimesS) };
  }
  if (input.userModel === undefined || input.userModel === null) return null;
  const model = object(input.userModel, 'userModel');
  keys(model, USER_MODEL, 'userModel');
  if (!['sequence', 'seeded'].includes(model.type))
    throw new TypeError('userModel.type must be "sequence" or "seeded"');
  if (model.seed !== undefined) finiteNumber(model.seed, 'userModel.seed', { integer: true });
  return structuredClone(model);
}

/**
 * Validate a browser experiment BEFORE changing an existing session or network profile.
 *
 * Parameters have the simulator's names, units, limits and defaults (src/core/SFVParameters.js).
 * The result states every default explicitly and passes validation again unchanged. Names of
 * earlier browser configurations are translated; `onWarning` receives one message for each.
 */
export function validateBrowserExperimentConfig(
  value,
  { onWarning = message => console.warn(message) } = {}
) {
  const input = translateDeprecated(object(value, 'experiment'), onWarning);
  keys(input, TOP_LEVEL, 'experiment');
  if (input.schemaVersion !== BROWSER_EXPERIMENT_SCHEMA_VERSION)
    throw new TypeError('experiment.schemaVersion must be 1');
  if (typeof input.experimentId !== 'string' || !input.experimentId.trim())
    throw new TypeError('experiment.experimentId must be a nonempty string');
  const config = {
    schemaVersion: BROWSER_EXPERIMENT_SCHEMA_VERSION,
    experimentId: input.experimentId,
    sessionId: input.sessionId ?? 'ue-0',
    ueId: finiteNumber(input.ueId ?? 0, 'ueId', { integer: true }),
    seed: finiteNumber(input.seed ?? PARAMETER_DEFAULTS.session.seed, 'seed', { integer: true }),
    abr: validatedAbr(input.abr),
    playlist: validatedPlaylist(input.playlist),
    network: validatedNetwork(input.network),
    userModel: validatedUserModel(input),
    cache: section(input.cache, 'cache'),
    scheduling: section(input.scheduling, 'scheduling'),
    requestRetry: section(input.requestRetry, 'requestRetry'),
    diagnostics: section(input.diagnostics, 'diagnostics'),
    capReport: section(input.capReport, 'capReport'),
    // Browser only: null means no time limit, for sessions that a person ends.
    maxTimeS: input.maxTimeS === undefined ? PARAMETER_DEFAULTS.session.maxTimeS : input.maxTimeS
  };
  for (const name of ['sessionId', ...SESSION_LABELS]) {
    const label = input[name] ?? config[name];
    if (label === undefined) continue;
    config[name] = assertParameter(label, 'session', name, name);
  }
  if (config.maxTimeS !== null) assertParameter(config.maxTimeS, 'session', 'maxTimeS', 'maxTimeS');
  for (const name of SESSION_TIMING)
    if (input[name] !== undefined) config[name] = structuredClone(input[name]);
  const timing = resolveBrowserSession(config);
  if (input.maxTimeS === undefined && timing.sessionEndTimeS > config.maxTimeS)
    onWarning(
      `The session ends at the default maxTimeS of ${config.maxTimeS} s, before its own end; set maxTimeS`
    );
  return config;
}

/**
 * Start, end and swipes of the session, drawn exactly as the simulator draws them.
 * Start and end refer to the experiment clock, swipes to the session start. `durationS` is null
 * when nothing ends the session automatically.
 */
export function resolveBrowserSession(config) {
  const { startTimeS, endTimeS } = resolveSessionTiming(config);
  const cutoffS = config.maxTimeS ?? Infinity;
  const stopS = Math.min(endTimeS, cutoffS);
  if (startTimeS >= stopS)
    throw new RangeError(
      `The session would start at ${startTimeS} s, after the experiment ends at maxTimeS (${cutoffS} s)`
    );
  return {
    startTimeS,
    sessionEndTimeS: Number.isFinite(endTimeS) ? endTimeS : null,
    durationS: Number.isFinite(stopS) ? stopS - startTimeS : null,
    terminationReason: endTimeS <= cutoffS ? 'session_end' : 'simulation_cutoff',
    swipeTimesS: config.userModel
      ? resolveUserInteractions(config.userModel, {
          seed: config.seed,
          maxSwipes: Math.max(0, config.playlist.length - 1),
          horizonS: stopS - startTimeS
        })
      : []
  };
}

export function parseBrowserExperimentConfig(json, options) {
  let value;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw new SyntaxError(`Invalid experiment JSON: ${error.message}`);
  }
  return validateBrowserExperimentConfig(value, options);
}

/** Network profile with a materialized capacity trace, or null without emulation. */
export function resolveBrowserNetworkProfile(config) {
  const network = config.network;
  if (!network || network.enabled === false) return null;
  if (!network.capacityGenerator) return structuredClone(network);
  const { capacityGenerator, ...resolved } = structuredClone(network);
  return { ...resolved, capacityTrace: resolveCapacityGenerator(capacityGenerator).trace };
}
