import fs from 'node:fs';
import path from 'node:path';
import {
  assertKnownParameters,
  assertParameter,
  isValidParameter,
  PARAMETERS
} from '../core/SFVParameters.js';
import { assertRuleConfig, ruleNames } from '../rules/registry.js';

export const SFV_EXPERIMENT_SCHEMA_VERSION = 1;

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
      assertObject(timing, `sessions[${index}].config.playbackTiming`);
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
      } else if (timing.mode !== 'browser-platform-trace')
        throw new TypeError('Unsupported playbackTiming mode');
      else {
        assertObject(timing.videos, 'playbackTiming.videos');
        for (const videoId of spec.content?.playlist ?? []) {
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
  }
  // Last, so that the more specific messages above take precedence.
  assertKnownParameters(spec, 'experiment', 'experiment');
  assertKnownParameters(spec.timingDefaults?.rule, 'abr', 'timingDefaults.rule');
  for (const [index, { abr, config }] of spec.sessions.entries()) {
    assertRuleConfig(abr.name, abr.config ?? {}, `sessions[${index}].abr.config`);
    assertRuleConfig(abr.name, config?.rule ?? {}, `sessions[${index}].config.rule`);
  }
  return structuredClone(spec);
}

export function loadAndResolveDataset(
  spec,
  { defaultDatasetPath, baseDirectory = process.cwd() } = {}
) {
  const content = spec.content ?? {};
  let dataset;
  let datasetPath = null;
  if (content.dataset !== undefined) {
    dataset = structuredClone(content.dataset);
  } else {
    const selected = content.datasetPath ?? defaultDatasetPath;
    if (!selected) throw new TypeError('No datasetPath or inline dataset provided');
    datasetPath =
      selected instanceof URL ? selected.pathname : path.resolve(baseDirectory, selected);
    dataset = JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
  }
  if (!dataset || !Array.isArray(dataset.videos) || !dataset.videos.length)
    throw new TypeError('Dataset must contain videos[]');
  const all = new Map(dataset.videos.map(v => [v.videoId, v]));
  const allowed = content.videos ?? [...all.keys()];
  for (const id of allowed) if (!all.has(id)) throw new Error(`Unknown content.videos entry ${id}`);
  const playlist = content.playlist ?? allowed;
  if (!playlist.length) throw new TypeError('Resolved playlist must not be empty');
  for (const id of playlist)
    if (!allowed.includes(id) || !all.has(id))
      throw new Error(`Playlist entry ${id} is not in the selected video set`);
  const resolved = {
    ...structuredClone(dataset),
    videos: playlist.map(id => structuredClone(all.get(id)))
  };
  return {
    dataset: resolved,
    datasetPath,
    selectedVideos: structuredClone(allowed),
    playlist: structuredClone(playlist)
  };
}
