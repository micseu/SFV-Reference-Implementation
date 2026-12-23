import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SFVMediaNetworkEmulator } from '../scripts/network/SFVMediaNetworkEmulator.mjs';
import { validateBrowserExperimentConfig } from '../src/browser/SFVBrowserExperimentConfig.js';
import { normalizeSchedulingConfig } from '../src/core/SFVConfig.js';
import { PARAMETER_DEFAULTS, PARAMETERS } from '../src/core/SFVParameters.js';
import { validateExperimentSpec } from '../src/experiment/SFVExperimentSpec.js';
import { SFVSegmentStore } from '../src/media/SFVSegmentStore.js';
import { PARAMETER_DOCS_PATH, parameterReference } from '../scripts/generate-parameter-docs.mjs';
import {
  EXPERIMENT_SCHEMA_PATH,
  experimentSchema
} from '../scripts/generate-experiment-schema.mjs';
import { runExperiment } from '../scripts/run-experiment.mjs';
import { normalizeRetryPolicy } from '../src/request/SFVRetryPolicy.js';

function simulatorSpec({ config = {}, abrConfig = {}, ...rest } = {}) {
  return {
    schemaVersion: 1,
    experimentId: 'parameters',
    sessions: [{ abr: { name: 'prefetch', config: abrConfig }, config }],
    ...rest
  };
}
function browserConfig(overrides = {}) {
  return {
    schemaVersion: 1,
    experimentId: 'parameters',
    abr: { name: 'prefetch' },
    playlist: ['v1'],
    ...overrides
  };
}

test('simulator defaults keep their published values', () => {
  assert.deepEqual(PARAMETER_DEFAULTS.abr, {
    activeBufferTargetSegments: 2,
    max_preload_segments: 6,
    preload_segments_per_video: 2,
    usePlanOnColdStart: false
  });
  assert.deepEqual(PARAMETER_DEFAULTS.throughput, {
    fastHalfLifeS: 3,
    slowHalfLifeS: 8,
    weightFactor: 0.0015,
    safetyFactor: 0.9,
    includeTtfb: false
  });
  assert.deepEqual(PARAMETER_DEFAULTS.network, {
    capacityMbps: 8,
    latencyMs: 50,
    cancelTailBytes: 0,
    cancelTailMs: 0
  });
  assert.deepEqual(PARAMETER_DEFAULTS.scheduling, {
    requestProgress: false,
    swipeCancellation: true,
    maxConcurrentRequests: Infinity
  });
  assert.deepEqual(PARAMETER_DEFAULTS.requestRetry, {
    maxRetries: 0,
    delayS: 0.25,
    failureBackoffS: 0.5,
    failureBackoffMaxS: 8
  });
  assert.equal(PARAMETER_DEFAULTS.session.maxTimeS, 30);
  assert.equal(PARAMETER_DEFAULTS.session.seed, 1);
});

test('simulator rejects unknown parameters at every level', () => {
  const cases = [
    [{ netwrok: {} }, /experiment\.netwrok is not supported/],
    [{ content: { synthetic: {} } }, /content\.synthetic is not supported/],
    [{ network: { latency: 5 } }, /network\.latency is not supported/],
    [
      { network: { capacityGenerator: { type: 'seeded', change: 1 } } },
      /network\.capacityGenerator\.change is not supported/
    ],
    [
      { network: { faults: [{ pathIncludes: '/media/', status: 503 }] } },
      /network\.faults\[0\]\.pathIncludes is not supported; select faults by videoId/
    ],
    [{ timingDefaults: { maxTime: 5 } }, /timingDefaults\.maxTime is not supported/],
    [{ abrConfig: { max_preload: 3 } }, /sessions\[0\]\.abr\.config\.max_preload is not supported/],
    [
      { abrConfig: { throughput: { halfLife: 3 } } },
      /sessions\[0\]\.abr\.config\.throughput\.halfLife is not supported/
    ],
    [{ config: { shedulling: {} } }, /sessions\[0\]\.config\.shedulling is not supported/],
    [
      { config: { requestRetry: { delayMs: 100 } } },
      /sessions\[0\]\.config\.requestRetry\.delayMs is not supported; use delayS \(seconds\)/
    ],
    [
      { config: { userModel: { type: 'sequence', sessionDurationS: 5 } } },
      /userModel\.sessionDurationS is not supported; set sessionDurationS in the session config/
    ],
    // A name inherited from Object.prototype is not a parameter.
    [{ config: { constructor: 1 } }, /sessions\[0\]\.config\.constructor is not supported/]
  ];
  for (const [input, message] of cases)
    assert.throws(() => validateExperimentSpec(simulatorSpec(input)), message);
});

test('simulator accepts every defined parameter name and the paths added by its own export', () => {
  assert.doesNotThrow(() =>
    validateExperimentSpec(
      simulatorSpec({
        abrConfig: {
          maxPreloadSegments: 6,
          preloadSegmentsPerVideo: 2,
          planSafetyFactor: 0.8,
          usePlanOnColdStart: true,
          throughput: { fastHalfLifeS: 2 }
        },
        config: {
          capReport: { bufferDeltaS: 2, minIntervalS: 0 },
          userModel: { type: 'sequence', swipeTimesS: [1], resolvedTracePath: '/tmp/a.json' }
        },
        network: { capacityTrace: [[0, 5]], resolvedCapacityTracePath: '/tmp/b.json' }
      })
    )
  );
});

test('a null cache or concurrency limit means unlimited in the simulator', () => {
  const spec = validateExperimentSpec(
    simulatorSpec({
      config: { cache: { maxBytes: null }, scheduling: { maxConcurrentRequests: null } }
    })
  );
  const { cache, scheduling } = spec.sessions[0].config;
  assert.equal(new SFVSegmentStore(cache).maxBytes, Infinity);
  assert.equal(normalizeSchedulingConfig(scheduling).maxConcurrentRequests, Infinity);
  assert.throws(
    () => validateExperimentSpec(simulatorSpec({ config: { cache: { maxBytes: -1 } } })),
    /cache\.maxBytes must be a safe integer >= 0, or null for unlimited/
  );
});

test('both validators apply the same retry limit as the request managers', () => {
  const tooMany = { requestRetry: { maxRetries: 101 } };
  assert.throws(() => normalizeRetryPolicy(tooMany.requestRetry));
  assert.throws(() => validateExperimentSpec(simulatorSpec({ config: tooMany })), /<= 100/);
  assert.throws(() => validateBrowserExperimentConfig(browserConfig(tooMany)), /<= 100/);
});

test('browser defaults equal the simulator defaults', () => {
  const browser = validateBrowserExperimentConfig(browserConfig());
  assert.deepEqual(browser.abr.config, PARAMETER_DEFAULTS.abr);
  // JSON cannot express Infinity, so the browser configuration states null for unlimited.
  assert.deepEqual(browser.scheduling, {
    ...PARAMETER_DEFAULTS.scheduling,
    maxConcurrentRequests: null
  });
  assert.deepEqual(browser.cache, { maxBytes: null });
  assert.deepEqual(browser.requestRetry, PARAMETER_DEFAULTS.requestRetry);
  assert.deepEqual(browser.capReport, PARAMETER_DEFAULTS.capReport);
  assert.deepEqual(browser.diagnostics, PARAMETER_DEFAULTS.diagnostics);
  assert.deepEqual(browser.network, { capacityMbps: 8, latencyMs: 50 });
  assert.equal(browser.seed, PARAMETER_DEFAULTS.session.seed);
  assert.equal(browser.maxTimeS, PARAMETER_DEFAULTS.session.maxTimeS);
  assert.throws(
    () =>
      validateBrowserExperimentConfig(
        browserConfig({
          network: { capacityGenerator: { type: 'sequence', trace: [[0, 5]], chnges: 1 } }
        })
      ),
    /network\.capacityGenerator\.chnges is not supported/
  );
});

test('network emulator uses the shared network defaults', () => {
  const emulator = new SFVMediaNetworkEmulator();
  emulator.configure({});
  const { capacityMbps, latencyMs } = PARAMETER_DEFAULTS.network;
  assert.deepEqual(emulator.profile, { capacityTrace: [[0, capacityMbps]], latencyMs, faults: [] });
  emulator.close();
});

test('the experiment JSON schema is generated from the shared parameters', async () => {
  assert.equal(
    fs.readFileSync(EXPERIMENT_SCHEMA_PATH, 'utf8'),
    await experimentSchema(),
    'schemas/experiment-v1.schema.json is out of date; run npm run docs:parameters'
  );
});

// Each case breaks one constraint that the definition states for the schema and the reference.
const userModel = model => s => (s.sessions[0].config.userModel = model);
const generator = fields => s =>
  (s.network = {
    capacityGenerator: {
      type: 'seeded',
      capacityChoicesMbps: [5],
      holdDurationRangeS: [1, 2],
      changes: 1,
      ...fields
    }
  });
const sampleOffsets = sampleOffsetsS => s =>
  (s.sessions[0].config.playbackTiming = {
    mode: 'browser-platform-trace',
    videos: Object.fromEntries(
      s.content.playlist.map(id => [
        id,
        { slotReadyAtS: 0, startupDelayS: 0, recoveryDelayS: 0, sampleOffsetsS }
      ])
    )
  });
const CAUSAL_TIMING = {
  slotPreparationS: 0,
  appendProcessingS: 0,
  startupDelayS: 0,
  recoveryDelayS: 0,
  observationIntervalS: 0.1
};
const VIOLATIONS = {
  'experiment.schemaVersion.enum': s => (s.schemaVersion = 2),
  'experiment.schemaVersion.required': s => delete s.schemaVersion,
  'experiment.experimentId.required': s => delete s.experimentId,
  'experiment.experimentId.nonEmpty': s => (s.experimentId = ''),
  'experiment.sessions.required': s => delete s.sessions,
  'experiment.sessions.nonEmpty': s => (s.sessions = []),
  'content.videos.itemType': s => (s.content.videos = ['v1', 2]),
  'content.playlist.itemType': s => (s.content.playlist = ['v1', '']),
  'content.playlist.nonEmpty': s => (s.content.playlist = []),
  'capacityGenerator.type.enum': generator({ type: 'random' }),
  'capacityGenerator.type.required': generator({ type: undefined }),
  'capacityGenerator.capacityChoicesMbps.itemType': generator({ capacityChoicesMbps: ['5'] }),
  'capacityGenerator.capacityChoicesMbps.itemMin': generator({ capacityChoicesMbps: [-1] }),
  'capacityGenerator.capacityChoicesMbps.nonEmpty': generator({ capacityChoicesMbps: [] }),
  'capacityGenerator.holdDurationRangeS.itemMin': generator({ holdDurationRangeS: [-1, 2] }),
  'fault.resourceType.enum': s => (s.network = { faults: [{ resourceType: 'audio' }] }),
  'sessionEntry.abr.required': s => delete s.sessions[0].abr,
  'abrEntry.name.required': s => delete s.sessions[0].abr.name,
  'abrEntry.name.nonEmpty': s => (s.sessions[0].abr.name = ''),
  'browser.manifestUrls.itemType': s => (s.browser = { manifestUrls: { v1: '' } }),
  'httpFault.pathIncludes.required': s => (s.browser = { httpFaults: [{ status: 500 }] }),
  'session.sessionStartWindowS.itemMin': s => (s.sessions[0].config.sessionStartWindowS = [-1, 1]),
  'session.sessionDurationRangeS.itemMin': s =>
    (s.sessions[0].config.sessionDurationRangeS = [-1, 1]),
  'session.swipeTimesS.itemType': s => (s.sessions[0].config.swipeTimesS = ['1']),
  'session.swipeTimesS.itemMin': s => (s.sessions[0].config.swipeTimesS = [-1]),
  'userModel.type.enum': userModel({ type: 'random' }),
  'userModel.type.required': userModel({ swipeTimesS: [1] }),
  'userModel.swipeTimesS.itemType': userModel({ type: 'sequence', swipeTimesS: ['1'] }),
  'userModel.swipeTimesS.itemMin': userModel({ type: 'sequence', swipeTimesS: [-1] }),
  'userModel.watchDurationRangeS.itemMin': userModel({
    type: 'seeded',
    watchDurationRangeS: [-1, 1]
  }),
  'userModel.videoDurationsS.itemType': userModel({
    type: 'jung_2025',
    videoDurationsS: ['6']
  }),
  'userModel.videoDurationsS.itemMin': userModel({
    type: 'jung_2025',
    videoDurationsS: [0]
  }),
  'userModel.videoDurationsS.nonEmpty': userModel({
    type: 'jung_2025',
    videoDurationsS: []
  }),
  'playbackTiming.mode.enum': s =>
    (s.sessions[0].config.playbackTiming = { mode: 'other', ...CAUSAL_TIMING }),
  'playbackTiming.mode.required': s => (s.sessions[0].config.playbackTiming = CAUSAL_TIMING),
  'playbackTimingVideo.sampleOffsetsS.itemType': sampleOffsets(['0']),
  'playbackTimingVideo.sampleOffsetsS.itemMin': sampleOffsets([-1]),
  'playbackTimingVideo.sampleOffsetsS.itemMax': sampleOffsets([100001]),
  'playbackTimingVideo.sampleOffsetsS.nonEmpty': sampleOffsets([])
};

test('the simulator rejects every value that breaks a constraint of the schema', () => {
  const constraints = ['enum', 'required', 'nonEmpty', 'itemType', 'itemMin', 'itemMax'];
  const stated = Object.entries(PARAMETERS).flatMap(([section, fields]) =>
    Object.entries(fields).flatMap(([name, field]) =>
      constraints.filter(key => field[key] !== undefined).map(key => `${section}.${name}.${key}`)
    )
  );
  assert.deepEqual(Object.keys(VIOLATIONS).sort(), stated.sort(), 'one case per constraint');

  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-constraints-'));
  try {
    const valid = () => ({
      schemaVersion: 1,
      experimentId: 'constraints',
      content: { playlist: ['v1', 'v2'] },
      sessions: [{ abr: { name: 'prefetch' }, config: { maxTimeS: 2 } }]
    });
    assert.doesNotThrow(() => runExperiment(valid(), path.join(output, 'valid')));
    for (const [name, violate] of Object.entries(VIOLATIONS)) {
      const spec = valid();
      violate(spec);
      assert.throws(() => runExperiment(spec, path.join(output, name)), TypeError, name);
    }
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
});

test('every parameter is described and docs/PARAMETERS.md is up to date', async () => {
  for (const [section, fields] of Object.entries(PARAMETERS))
    for (const [name, field] of Object.entries(fields))
      if (!field.aliasOf) assert.ok(field.description, `${section}.${name} has no description`);
  assert.equal(
    fs.readFileSync(PARAMETER_DOCS_PATH, 'utf8'),
    await parameterReference(),
    'docs/PARAMETERS.md is out of date; run npm run docs:parameters'
  );
});
