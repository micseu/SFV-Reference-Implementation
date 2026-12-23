import {
  assertKnownParameters,
  assertParameter,
  isValidParameter,
  PARAMETERS
} from '../core/SFVParameters.js';
import { assertRuleConfig, ruleNames } from '../rules/registry.js';

export const SFV_EXPERIMENT_SCHEMA_VERSION = PARAMETERS.experiment.schemaVersion.enum[0];

function assertObject(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError(`${name} must be an object`);
}
function assertStringArray(value, name) {
  if (
    value !== undefined &&
    (!Array.isArray(value) || value.some(v => typeof v !== 'string' || !v))
  )
    throw new TypeError(`${name} must be an array of non-empty strings`);
}

const SCALARS = new Set(['integer', 'number', 'boolean', 'string']);
/**
 * Check every number, boolean and string against its definition. Arrays and ranges are checked
 * where they are used, rule parameters by the rule registry, unknown names by
 * assertKnownParameters.
 */
function assertScalarValues(value, section, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    const field = Object.hasOwn(PARAMETERS[section], key) ? PARAMETERS[section][key] : null;
    if (!field || entry === undefined) continue;
    const nested = section === 'experiment' ? key : `${path}.${key}`;
    if (SCALARS.has(field.type)) assertParameter(entry, section, key, nested);
    else if (field.section) assertScalarValues(entry, field.section, nested);
    else if (field.items && Array.isArray(entry))
      entry.forEach((item, i) => assertScalarValues(item, field.items, `${nested}[${i}]`));
    else if (field.values && entry && typeof entry === 'object')
      for (const [id, item] of Object.entries(entry))
        assertScalarValues(item, field.values, `${nested}.${id}`);
  }
}

/** Check `browser.httpFaults`, which change HTTP responses of the browser player's media server. */
export function assertHttpFaults(faults, path) {
  if (!Array.isArray(faults)) throw new TypeError(`${path} must be an array`);
  for (const [i, fault] of faults.entries()) {
    assertObject(fault, `${path}[${i}]`);
    assertKnownParameters(fault, 'httpFault', `${path}[${i}]`);
    if (fault.pathIncludes === undefined)
      throw new TypeError(`${path}[${i}].pathIncludes is required`);
    for (const [name, value] of Object.entries(fault))
      if (value !== undefined) assertParameter(value, 'httpFault', name, `${path}[${i}].${name}`);
  }
}

export function assertManifestUrl(value, path) {
  if (typeof value !== 'string' || !value.trim())
    throw new TypeError(`${path} must be a nonempty URL`);
  let url;
  try {
    url = new URL(value, 'http://localhost/');
  } catch {
    throw new TypeError(`${path} is not a valid URL`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new TypeError(`${path} must use HTTP(S)`);
}

function validateBrowserSettings({ browser, content, timingDefaults, sessions }) {
  if (browser === undefined) return;
  assertObject(browser, 'browser');
  for (const name of ['networkEmulation', 'timeLimit'])
    if (browser[name] !== undefined)
      assertParameter(browser[name], 'browser', name, `browser.${name}`);
  if (browser.httpFaults !== undefined) {
    assertHttpFaults(browser.httpFaults, 'browser.httpFaults');
    if (browser.networkEmulation === false && browser.httpFaults.length)
      throw new TypeError('browser.httpFaults need browser.networkEmulation');
  }
  if (
    browser.timeLimit === false &&
    [timingDefaults, ...sessions.map(session => session.config)].some(
      config => config?.maxTimeS !== undefined
    )
  )
    throw new TypeError('Use maxTimeS OR browser.timeLimit: false');
  if (browser.manifestUrls !== undefined) {
    assertObject(browser.manifestUrls, 'browser.manifestUrls');
    const playlist = content?.playlist ?? content?.videos;
    for (const [videoId, url] of Object.entries(browser.manifestUrls)) {
      if (playlist && !playlist.includes(videoId))
        throw new TypeError(`browser.manifestUrls.${videoId} is not in the playlist`);
      assertManifestUrl(url, `browser.manifestUrls.${videoId}`);
    }
  }
}

/** Check `playbackTiming` (`causal-simple` or `browser-platform-trace`). */
export function assertPlaybackTiming(timing, playlist = [], path = 'playbackTiming') {
  assertObject(timing, path);
  if (timing.mode === 'causal-simple') {
    const fields = [
      'slotPreparationS',
      'appendProcessingS',
      'startupDelayS',
      'recoveryDelayS',
      'observationIntervalS'
    ];
    for (const field of fields) {
      if (!isValidParameter(timing[field], 'playbackTiming', field))
        throw new TypeError(`Invalid playbackTiming.${field}`);
    }
    for (const field of Object.keys(timing)) {
      if (field !== 'mode' && !fields.includes(field))
        throw new TypeError(`Unknown playbackTiming field ${field}`);
    }
    return;
  }
  if (timing.mode !== 'browser-platform-trace')
    throw new TypeError('Unsupported playbackTiming mode');
  assertObject(timing.videos, 'playbackTiming.videos');
  for (const videoId of playlist) {
    if (!Object.hasOwn(timing.videos, videoId))
      throw new TypeError(`Missing playbackTiming for ${videoId}`);
  }
  for (const [videoId, entry] of Object.entries(timing.videos)) {
    assertObject(entry, `playbackTiming.videos.${videoId}`);
    for (const name of ['slotReadyAtS', 'startupDelayS', 'recoveryDelayS']) {
      if (!isValidParameter(entry[name], 'playbackTimingVideo', name))
        throw new TypeError(`Invalid playbackTiming.videos.${videoId}.${name}`);
    }
    if (
      !Array.isArray(entry.sampleOffsetsS) ||
      !entry.sampleOffsetsS.length ||
      entry.sampleOffsetsS.some(
        (time, i) =>
          typeof time !== 'number' ||
          !Number.isFinite(time) ||
          time < 0 ||
          time > 1e5 ||
          (i > 0 && time <= entry.sampleOffsetsS[i - 1])
      )
    ) {
      throw new TypeError(`Invalid playbackTiming.videos.${videoId}.sampleOffsetsS`);
    }
  }
}

/** One message for each `browser` setting that makes a browser run differ from a simulation. */
export function browserOnlySettings({ browser = {} }) {
  return [
    browser.networkEmulation === false &&
      'browser.networkEmulation: false is not simulated; `network` or its defaults apply',
    browser.timeLimit === false &&
      `browser.timeLimit: false is not simulated; the run ends after ${PARAMETERS.session.maxTimeS.default} s at the latest`,
    browser.httpFaults?.length &&
      'browser.httpFaults are not simulated; network.faults work in both players',
    Object.keys(browser.manifestUrls ?? {}).length &&
      'browser.manifestUrls are not simulated; the media come from the dataset'
  ].filter(Boolean);
}

/**
 * Validate an experiment file. The simulator and the browser player both use this function, so it
 * must not need Node.js.
 */
export function validateExperimentSpec(spec) {
  assertObject(spec, 'experiment');
  if (spec.schemaVersion !== SFV_EXPERIMENT_SCHEMA_VERSION)
    throw new TypeError(
      `Unsupported experiment schemaVersion ${spec.schemaVersion}; expected ${SFV_EXPERIMENT_SCHEMA_VERSION}`
    );
  if (typeof spec.experimentId !== 'string' || !spec.experimentId)
    throw new TypeError('experimentId is required');
  assertObject(spec.content ?? {}, 'content');
  assertStringArray(spec.content?.videos, 'content.videos');
  assertStringArray(spec.content?.playlist, 'content.playlist');
  if (spec.content?.dataset !== undefined && spec.content?.datasetPath !== undefined)
    throw new TypeError('Specify content.dataset or content.datasetPath, not both');
  if (spec.sessions === undefined && spec.abr !== undefined)
    throw new TypeError(
      'This is an earlier browser configuration; see "Earlier format" in docs/BROWSER_EXPERIMENTS.md'
    );
  if (!Array.isArray(spec.sessions) || !spec.sessions.length)
    throw new TypeError('sessions must be a non-empty array');
  for (const [index, session] of spec.sessions.entries()) {
    assertObject(session, `sessions[${index}]`);
    assertObject(session.abr, `sessions[${index}].abr`);
    if (!ruleNames().includes(session.abr.name))
      throw new TypeError(`sessions[${index}].abr.name must be one of ${ruleNames().join(', ')}`);
    if (session.abr.config !== undefined)
      assertObject(session.abr.config, `sessions[${index}].abr.config`);
    if (session.config !== undefined) assertObject(session.config, `sessions[${index}].config`);
    const config = `sessions[${index}].config`;
    const cacheLimit = session.config?.cache?.maxBytes;
    if (cacheLimit !== undefined)
      assertParameter(cacheLimit, 'cache', 'maxBytes', `${config}.cache.maxBytes`);
    const retry = session.config?.requestRetry;
    if (retry !== undefined) {
      assertObject(retry, `${config}.requestRetry`);
      for (const name of Object.keys(PARAMETERS.requestRetry))
        if (retry[name] !== undefined)
          assertParameter(retry[name], 'requestRetry', name, `${config}.requestRetry.${name}`);
    }
    const timing = session.config?.playbackTiming;
    if (timing !== undefined) {
      assertPlaybackTiming(
        timing,
        spec.content?.playlist ?? [],
        `sessions[${index}].config.playbackTiming`
      );
    }
    const limit = session.config?.scheduling?.maxConcurrentRequests;
    if (limit !== undefined)
      assertParameter(
        limit,
        'scheduling',
        'maxConcurrentRequests',
        `${config}.scheduling.maxConcurrentRequests`
      );
  }
  if (spec.network !== undefined) {
    assertObject(spec.network, 'network');
    if ('maxConcurrentRequests' in spec.network || 'maxConcurrentRequestsPerUE' in spec.network)
      throw new TypeError(
        'Request concurrency is a per-UE scheduling setting, not a network setting'
      );
    if (spec.network.faults !== undefined) {
      if (!Array.isArray(spec.network.faults))
        throw new TypeError('network.faults must be an array');
      for (const [i, fault] of spec.network.faults.entries()) {
        assertObject(fault, `network.faults[${i}]`);
        // Unknown names are reported by assertKnownParameters below.
        for (const [name, value] of Object.entries(fault))
          if (value !== undefined && Object.hasOwn(PARAMETERS.fault, name))
            assertParameter(value, 'fault', name, `network.faults[${i}].${name}`);
      }
    }
  }
  validateBrowserSettings(spec);
  assertScalarValues(spec, 'experiment', 'experiment');
  // Last, so that the more specific messages above take precedence.
  assertKnownParameters(spec, 'experiment', 'experiment');
  assertKnownParameters(spec.timingDefaults?.rule, 'abr', 'timingDefaults.rule');
  for (const [index, { abr, config }] of spec.sessions.entries()) {
    assertRuleConfig(abr.name, abr.config ?? {}, `sessions[${index}].abr.config`);
    assertRuleConfig(abr.name, config?.rule ?? {}, `sessions[${index}].config.rule`);
  }
  return structuredClone(spec);
}
