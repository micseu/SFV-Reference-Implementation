import {
  assertKnownParameters,
  assertParameter,
  PARAMETER_DEFAULTS,
  parameterDefaults,
  PARAMETERS
} from '../core/SFVParameters.js';
import {
  assertHttpFaults,
  assertManifestUrl,
  validateExperimentSpec
} from '../experiment/SFVExperimentSpec.js';
import { assertRuleConfig, ruleNames, ruleParameters } from '../rules/registry.js';
import {
  resolveCapacityGenerator,
  resolveUserInteractions
} from '../simulation/generators/SFVGenerators.js';
import { resolveSessionTiming } from '../simulation/SFVSessionTiming.js';

export const BROWSER_EXPERIMENT_SCHEMA_VERSION = 1;

// The player works with a flat configuration: the parameters of the only session stand at the top
// level. Files in this form, the earlier browser format, are still accepted.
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
const USER_MODEL = ['type', 'seed', 'swipeTimesS', 'watchDurationRangeS', 'videoDurationsS'];

// Sections of PARAMETERS behind the names used for errors of a flat configuration.
const SECTION_OF = { experiment: 'session', network: 'network', userModel: 'userModel' };
/** Why the browser player rejects a simulator parameter (`simulatorOnly` in PARAMETERS), or null. */
function simulatorOnly(name, key) {
  const fields = PARAMETERS[SECTION_OF[name] ?? name];
  return fields && Object.hasOwn(fields, key) ? (fields[key].simulatorOnly ?? null) : null;
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function object(value, name) {
  if (!isObject(value)) throw new TypeError(`${name} must be an object`);
  return value;
}
function keys(value, allowed, name) {
  for (const key of Object.keys(value)) {
    if (allowed.includes(key)) continue;
    const hint = simulatorOnly(name, key);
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

const EXPERIMENT_KEYS = ['sessions', 'content', 'timingDefaults', 'browser'];
const FLAT_KEYS = ['abr', 'playlist'];
/** Whether a configuration has the earlier, flat browser format. */
function isFlat(input) {
  const used = keys => keys.filter(key => input[key] !== undefined);
  const flat = used(FLAT_KEYS);
  const current = used(EXPERIMENT_KEYS);
  if (flat.length && current.length)
    throw new TypeError(
      `${flat.join(', ')} (earlier browser format) cannot be combined with ${current.join(', ')}`
    );
  return flat.length > 0;
}

/** Flat configuration of an experiment file, which must describe exactly one session. */
function flattenExperiment(value) {
  const spec = validateExperimentSpec(value);
  if (spec.sessions.length !== 1)
    throw new TypeError(
      `The browser player runs one session, but sessions has ${spec.sessions.length} entries; keep the one to play`
    );
  const reject = (key, hint) => {
    throw new TypeError(`${key} is not supported by the browser player; ${hint}`);
  };
  const { content = {}, network, timingDefaults, browser = {} } = spec;
  const [{ abr, config }] = spec.sessions;
  for (const key of Object.keys(content)) {
    const hint = simulatorOnly('content', key);
    if (hint) reject(`content.${key}`, hint);
  }
  for (const [path, parameters] of [
    ['timingDefaults', timingDefaults],
    ['sessions[0].config', config]
  ])
    for (const key of Object.keys(parameters ?? {})) {
      const hint = simulatorOnly('session', key);
      if (hint) reject(`${path}.${key}`, hint);
    }
  const playlist = content.playlist ?? content.videos;
  if (!playlist)
    throw new TypeError('content.playlist is required by the browser player, which has no dataset');
  for (const videoId of playlist)
    if (content.videos && !content.videos.includes(videoId))
      throw new TypeError(`Playlist entry ${videoId} is not in content.videos`);

  const flat = {
    schemaVersion: spec.schemaVersion,
    experimentId: spec.experimentId,
    ...timingDefaults,
    ...config,
    abr,
    playlist: playlist.map(videoId => {
      const manifestUrl = browser.manifestUrls?.[videoId];
      return manifestUrl === undefined ? { videoId } : { videoId, manifestUrl };
    })
  };
  if (browser.timeLimit === false) flat.maxTimeS = null;
  if (browser.networkEmulation === false)
    flat.network = network ? { ...network, enabled: false } : null;
  else if (network || browser.httpFaults) flat.network = { ...network };
  if (browser.httpFaults) flat.network = { ...flat.network, httpFaults: browser.httpFaults };
  // Added by run-experiment as information; the traces themselves are in the file.
  if (flat.network) delete flat.network.resolvedCapacityTracePath;
  if (flat.userModel) delete flat.userModel.resolvedTracePath;
  return flat;
}

/**
 * Experiment file of a validated flat configuration. It runs in the simulator and, with the same
 * settings, in the browser player.
 */
export function toExperimentSpec(config) {
  const { schemaVersion, experimentId, abr, playlist, network, maxTimeS, userModel, ...session } =
    structuredClone(config);
  const { enabled = true, httpFaults, ...sharedNetwork } = network ?? { enabled: false };
  const manifestUrls = Object.fromEntries(
    playlist
      .filter(item => item.manifestUrl !== undefined)
      .map(item => [item.videoId, item.manifestUrl])
  );
  const browser = {
    ...(enabled ? {} : { networkEmulation: false }),
    ...(maxTimeS === null ? { timeLimit: false } : {}),
    ...(httpFaults?.length ? { httpFaults } : {}),
    ...(Object.keys(manifestUrls).length ? { manifestUrls } : {})
  };
  return validateExperimentSpec({
    schemaVersion,
    experimentId,
    content: { playlist: playlist.map(item => item.videoId) },
    ...(network ? { network: sharedNetwork } : {}),
    sessions: [
      {
        abr,
        config: {
          ...session,
          ...(maxTimeS === null ? {} : { maxTimeS }),
          ...(userModel ? { userModel } : {})
        }
      }
    ],
    ...(Object.keys(browser).length ? { browser } : {})
  });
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
    if (item.manifestUrl !== undefined)
      assertManifestUrl(item.manifestUrl, `playlist[${index}].manifestUrl`);
    return { ...item };
  });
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
  if (n.httpFaults !== undefined) assertHttpFaults(n.httpFaults, 'network.httpFaults');
  if (n.capacityGenerator !== undefined) {
    object(n.capacityGenerator, 'network.capacityGenerator');
    assertKnownParameters(n.capacityGenerator, 'capacityGenerator', 'network.capacityGenerator');
    validatedCapacityTrace(resolveCapacityGenerator(n.capacityGenerator).trace);
  }
  const network = { ...structuredClone(n), latencyMs: n.latencyMs ?? DEFAULT_NETWORK.latencyMs };
  if (network.enabled) delete network.enabled;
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
  if (!PARAMETERS.userModel.type.enum.includes(model.type))
    throw new TypeError(
      `userModel.type must be one of ${PARAMETERS.userModel.type.enum.map(v => `"${v}"`).join(', ')}`
    );
  if (model.seed !== undefined) finiteNumber(model.seed, 'userModel.seed', { integer: true });
  if (model.videoDurationsS !== undefined) {
    if (
      !Array.isArray(model.videoDurationsS) ||
      !model.videoDurationsS.length ||
      model.videoDurationsS.some(
        dur => typeof dur !== 'number' || !Number.isFinite(dur) || dur < 0.001
      )
    ) {
      throw new TypeError(
        'userModel.videoDurationsS must be a non-empty array of numbers >= 0.001'
      );
    }
  } else if (model.type === 'jung_2025' || model.type === 'hunt_then_watch') {
    throw new TypeError(
      `userModel.videoDurationsS is required by the browser player for userModel.type "${model.type}"`
    );
  }
  return structuredClone(model);
}

/**
 * Validate a browser experiment BEFORE changing an existing session or network profile.
 *
 * Accepts an experiment file with one session, as the simulator reads it, or a flat configuration.
 * Returns the flat configuration that the player works with. It states every default explicitly
 * and passes validation again unchanged. Names of earlier browser configurations are translated;
 * `onWarning` receives one message for each.
 */
export function validateBrowserExperimentConfig(
  value,
  { onWarning = message => console.warn(message) } = {}
) {
  object(value, 'experiment');
  const input = isFlat(value) ? translateDeprecated(value, onWarning) : flattenExperiment(value);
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
  // The user model above stands for the swipe times; label them as the simulator does.
  if (input.swipeTimesS !== undefined) config.swipeProfile = 'scripted';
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

/** Validate the text of an experiment file. */
export function parseBrowserExperimentConfig(json, options) {
  let value;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw new SyntaxError(`Invalid experiment JSON: ${error.message}`);
  }
  const config = validateBrowserExperimentConfig(value, options);
  if (isFlat(value))
    (options?.onWarning ?? console.warn)(
      'This is the earlier browser format. The session export contains the experiment in the ' +
        'current format, under browserExperiment.profile.experiment.'
    );
  return config;
}

/** Network profile with a materialized capacity trace, or null without emulation. */
export function resolveBrowserNetworkProfile(config) {
  const network = config.network;
  if (!network || network.enabled === false) return null;
  if (!network.capacityGenerator) return structuredClone(network);
  const { capacityGenerator, ...resolved } = structuredClone(network);
  return { ...resolved, capacityTrace: resolveCapacityGenerator(capacityGenerator).trace };
}
