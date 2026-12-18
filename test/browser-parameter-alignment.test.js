import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildBrowserReplayInput } from '../scripts/validation/browser-replay.mjs';
import { prepareScenarios } from '../scripts/validation/prepare-scenarios.mjs';
import { SFVBrowserUserAutomation } from '../src/browser/SFVBrowserUserAutomation.js';
import {
  resolveBrowserSession,
  validateBrowserExperimentConfig
} from '../src/browser/SFVBrowserExperimentConfig.js';
import { PARAMETER_DEFAULTS } from '../src/core/SFVParameters.js';
import { SFVBrowserRequestManager } from '../src/dashjs/SFVBrowserRequestManager.js';
import { SFVSegmentStore } from '../src/media/SFVSegmentStore.js';
import { SFVCurrentVideoRule } from '../src/rules/SFVCurrentVideoRule.js';
import { SFVSimulationRunner } from '../src/simulation/SFVSimulationRunner.js';

const dataset = JSON.parse(
  fs.readFileSync(new URL('../fixtures/content/content.json', import.meta.url), 'utf8')
);
const base = {
  schemaVersion: 1,
  experimentId: 'alignment',
  abr: { name: 'current' },
  playlist: ['v1', 'v2', 'v3']
};
function validate(overrides) {
  const warnings = [];
  const config = validateBrowserExperimentConfig(
    { ...base, ...overrides },
    { onWarning: message => warnings.push(message) }
  );
  return { config, warnings };
}

test('earlier browser names are translated with a warning and give the same configuration', () => {
  const httpFault = { pathIncludes: 'chunk-0-', status: 503 };
  const { config: old, warnings } = validate({
    requestRetry: { maxRetries: 2, delayMs: 100 },
    scheduling: { maxConcurrentRequests: 0 },
    network: { capacityMbps: 5, latencyMs: 0, faults: [httpFault] },
    userModel: {
      type: 'sequence',
      swipeTimesS: [1],
      sessionStartDelayS: 2,
      sessionDurationS: 10
    }
  });
  const { config: current, warnings: none } = validate({
    requestRetry: { maxRetries: 2, delayS: 0.1 },
    scheduling: { maxConcurrentRequests: null },
    network: { capacityMbps: 5, latencyMs: 0, httpFaults: [httpFault] },
    userModel: { type: 'sequence', swipeTimesS: [1] },
    sessionStartTimeS: 2,
    sessionDurationS: 10
  });
  assert.deepEqual(old, current);
  assert.deepEqual(none, []);
  assert.equal(warnings.length, 5);
  assert.ok(warnings.includes('requestRetry.delayMs is deprecated; use requestRetry.delayS'));
  assert.throws(() => validate({ requestRetry: { delayMs: 100, delayS: 0.1 } }), /delayS OR/);
});

test('a validated configuration passes validation again unchanged', () => {
  const { config } = validate({
    network: { faults: [{ videoId: 'v1', attempt: 0 }] },
    maxTimeS: null,
    sessionStartWindowS: [0, 2]
  });
  const exported = JSON.parse(JSON.stringify(config));
  const { config: again, warnings } = validate(exported);
  assert.deepEqual(again, exported);
  assert.deepEqual(warnings, []);
});

test('browser accepts the rule and session parameters of the simulator', () => {
  const { config } = validate({
    abr: {
      name: 'prefetch',
      config: {
        maxPreloadSegments: 3,
        planSafetyFactor: 0.8,
        usePlanOnColdStart: true,
        throughput: { safetyFactor: 0.7 }
      }
    },
    sessionId: 'ue-7',
    ueId: 7,
    runId: 'run-a',
    signalingLevel: 'L1',
    capReport: { bufferDeltaS: 2 },
    swipeTimesS: [2, 4]
  });
  // An alias must not be hidden by the default of the main spelling.
  assert.equal(config.abr.config.max_preload_segments, 3);
  assert.equal(config.abr.config.maxPreloadSegments, undefined);
  assert.equal(config.abr.config.planSafetyFactor, 0.8);
  assert.deepEqual(config.abr.config.throughput, { safetyFactor: 0.7 });
  assert.deepEqual(config.userModel, { type: 'sequence', swipeTimesS: [2, 4] });
  assert.deepEqual(config.capReport, { bufferDeltaS: 2, minIntervalS: 1 });
  assert.equal(config.runId, 'run-a');
  for (const [input, message] of [
    [{ playbackTiming: {} }, /playbackTiming is not supported by the browser player/],
    [{ network: { cancelTailMs: 5 } }, /cancelTailMs is not supported by the browser player/],
    [{ userModel: { type: 'sequence', tracePath: 'a' } }, /use swipeTimesS/],
    [{ abr: { name: 'current', config: { throughput: { half: 1 } } } }, /throughput\.half is not/],
    [{ network: { faults: [{ resource: 'v1' }] } }, /faults\[0\]\.resource is not supported/]
  ])
    assert.throws(() => validate(input), message);
});

test('omitted network means the simulator network, null means no emulation', () => {
  assert.deepEqual(validate({}).config.network, { capacityMbps: 8, latencyMs: 50 });
  assert.equal(validate({ network: null }).config.network, null);
  assert.deepEqual(validate({ network: { capacityTrace: [[0, 3]] } }).config.network, {
    capacityTrace: [[0, 3]],
    latencyMs: 50
  });
});

test('browser draws the same session start, end and swipes as the simulator', () => {
  const session = {
    seed: 11,
    maxTimeS: 20,
    sessionStartWindowS: [1, 4],
    sessionDurationRangeS: [6, 9],
    userModel: { type: 'seeded', watchDurationRangeS: [1, 2] }
  };
  const runner = new SFVSimulationRunner({
    dataset,
    sessions: [{ ruleFactory: () => new SFVCurrentVideoRule(), config: session }]
  });
  const { session_timing: timing, resolved_swipe_times_s: swipes } = runner.run()[0].sessionRecord;
  const browser = resolveBrowserSession(
    validate({ ...session, playlist: dataset.videos.map(video => video.videoId) }).config
  );
  assert.equal(browser.startTimeS, timing.scheduled_start_at_s);
  assert.equal(browser.sessionEndTimeS, timing.scheduled_end_at_s);
  assert.deepEqual(browser.swipeTimesS, swipes);
  assert.equal(browser.terminationReason, 'session_end');
});

test('maxTimeS cuts the browser session off on the experiment clock', async () => {
  const cut = validate({ sessionStartTimeS: 5, sessionDurationS: 40 });
  assert.deepEqual(
    { ...resolveBrowserSession(cut.config), swipeTimesS: undefined },
    {
      startTimeS: 5,
      sessionEndTimeS: 45,
      durationS: 25,
      terminationReason: 'simulation_cutoff',
      swipeTimesS: undefined
    }
  );
  assert.match(cut.warnings[0], /default maxTimeS of 30 s/);
  assert.equal(resolveBrowserSession(validate({ maxTimeS: null }).config).durationS, null);
  assert.throws(() => validate({ sessionStartTimeS: 30 }), /after the experiment ends/);

  const reason = await new Promise(resolve =>
    new SFVBrowserUserAutomation({
      playlistLength: 1,
      sessionDurationS: 0.01,
      terminationReason: 'simulation_cutoff',
      onSwipe: () => {},
      onEnd: resolve
    }).start()
  );
  assert.equal(reason, 'simulation_cutoff');
});

test('simulator fault selectors fail the browser request after its transfer and allow a retry', async () => {
  const events = [];
  const manager = new SFVBrowserRequestManager({
    catalog: { getResourceDescriptor: action => ({ ...action, url: '/media/a' }) },
    store: new SFVSegmentStore(),
    transport: { start: async () => new ArrayBuffer(10), abort() {}, reset() {} },
    onEvent: event => events.push(event),
    // A reason that looks like a permanent error must still be retried, as in the simulator.
    faults: [{ videoId: 'v1', segmentIndex: 0, attempt: 0, reason: 'INVALID' }],
    retry: { maxRetries: 1, delayS: 0.001 }
  });
  manager.dispatch({
    actionType: 'FETCH_MEDIA',
    videoId: 'v1',
    mediaType: 'video',
    representationId: 'low',
    segmentIndex: 0
  });
  await new Promise(resolve => setTimeout(resolve, 60));
  const failed = events.find(event => event.eventType === 'REQUEST_FAILED');
  assert.equal(failed.error, 'INVALID');
  assert.deepEqual(
    manager.list().map(request => [request.state, request.retryAttempt]),
    [
      ['FAILED', 0],
      ['COMPLETED', 1]
    ]
  );
});

test('replay of a delayed browser session uses the trace from the session start on', () => {
  const scenario = JSON.parse(
    fs.readFileSync(new URL('../scenarios/validation/scenario-b1-v1.json', import.meta.url))
  );
  const browser = validateBrowserExperimentConfig(prepareScenarios(scenario).browser);
  browser.network.capacityTrace = [
    [0, 8],
    [2, 4],
    [5, 6]
  ];
  const manifests = browser.playlist.map(({ videoId }) => ({
    state: 'COMPLETED',
    resource: { videoId, resourceType: 'manifest' },
    bytesDelivered: fs.statSync(
      new URL(`../fixtures/dash/${videoId}/manifest-video-only.mpd`, import.meta.url)
    ).size
  }));
  const recording = resolvedSession => ({
    terminationReason: 'session_end',
    requestTerminationSettled: true,
    requests: manifests,
    events: [
      { eventType: 'SESSION_STARTED', time: 0 },
      { eventType: 'SESSION_ENDED', time: 6 }
    ],
    browserExperiment: {
      profile: { configuration: browser, resolvedNetwork: browser.network, resolvedSession },
      cacheIsolation: { mode: 'http-no-store' },
      serverNetwork: { profile: browser.network }
    }
  });
  const trace = session =>
    buildBrowserReplayInput(recording(session), { useBrowserPlaybackTiming: false }).spec.network
      .capacityTrace;
  assert.deepEqual(trace({ startTimeS: 3 }), [
    [0, 4],
    [2, 6]
  ]);
  // Earlier recordings started the trace together with the session.
  assert.deepEqual(trace(undefined), browser.network.capacityTrace);
});

test('multi-UE runs report the session timing they drew', () => {
  const session = config => ({ ruleFactory: () => new SFVCurrentVideoRule(), config });
  const runner = new SFVSimulationRunner({
    dataset,
    sessions: [session({ maxTimeS: 5 }), session({ maxTimeS: 5, sessionStartTimeS: 0 })]
  });
  const results = runner.run();
  const [first, second] = runner.drawnSessionTimings;
  assert.equal(first.startTimeS, results[0].sessionRecord.session_timing.scheduled_start_at_s);
  assert.deepEqual(first.startWindowS, [0, 1]);
  assert.equal(second.startTimeS, undefined);
  assert.ok(second.durationS > 0);
});

test('manual form starts with the simulator defaults', () => {
  const html = fs.readFileSync(new URL('../web/public/index.html', import.meta.url), 'utf8');
  const field = id => html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))[0];
  const { abr, requestRetry } = PARAMETER_DEFAULTS;
  assert.match(field('mps'), new RegExp(`value="${abr.max_preload_segments}"`));
  assert.match(field('pspv'), new RegExp(`value="${abr.preload_segments_per_video}"`));
  assert.match(field('retries'), new RegExp(`value="${requestRetry.maxRetries}"`));
  for (const id of ['maxrequests', 'cachebytes']) assert.doesNotMatch(field(id), / value=/);
});
