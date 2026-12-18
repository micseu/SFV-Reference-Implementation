import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runExperiment } from '../scripts/run-experiment.mjs';
import { prepareScenarios } from '../scripts/validation/prepare-scenarios.mjs';
import {
  parseBrowserExperimentConfig,
  resolveBrowserNetworkProfile,
  resolveBrowserSession,
  toExperimentSpec,
  validateBrowserExperimentConfig
} from '../src/browser/SFVBrowserExperimentConfig.js';
import { validateExperimentSpec } from '../src/experiment/SFVExperimentSpec.js';

const readJson = name => JSON.parse(fs.readFileSync(new URL(name, import.meta.url), 'utf8'));
const example = readJson('../web/public/experiment-example.json');

const spec = ({ config = {}, ...rest } = {}) => ({
  schemaVersion: 1,
  experimentId: 'format',
  content: { playlist: ['v1', 'v2', 'v3'] },
  sessions: [{ abr: { name: 'prefetch' }, config }],
  ...rest
});
function flatten(value) {
  const warnings = [];
  const config = validateBrowserExperimentConfig(value, {
    onWarning: message => warnings.push(message)
  });
  return { config, warnings };
}
/** Run the file in the simulator. */
function simulate(t, value) {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-format-'));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));
  const report = runExperiment(value, output);
  const read = name => JSON.parse(fs.readFileSync(path.join(output, name), 'utf8'));
  return { report, result: read('ue-0-result.json'), input: read('experiment-config.input.json') };
}

test('simulator and browser read the same settings from the same file', t => {
  const drawn = spec({
    network: {
      capacityGenerator: {
        type: 'seeded',
        seed: 3,
        capacityChoicesMbps: [2, 5],
        holdDurationRangeS: [1, 3],
        changes: 4
      }
    },
    timingDefaults: {
      maxTimeS: 20,
      sessionStartWindowS: [1, 4],
      sessionDurationRangeS: [6, 9],
      scheduling: { maxConcurrentRequests: 2 },
      requestRetry: { maxRetries: 3 }
    },
    config: {
      seed: 11,
      sessionId: 'one',
      ueId: 4,
      // Replaces the section of timingDefaults as a whole.
      requestRetry: { delayS: 0.1 },
      userModel: { type: 'seeded', watchDurationRangeS: [1, 2] }
    }
  });
  for (const file of [example, drawn]) {
    const { result, report } = simulate(t, file);
    const record = result.sessionRecord;
    const { config } = flatten(file);
    const session = resolveBrowserSession(config);
    assert.equal(session.startTimeS, record.session_timing.scheduled_start_at_s);
    assert.equal(session.sessionEndTimeS, record.session_timing.scheduled_end_at_s);
    assert.deepEqual(session.swipeTimesS, record.resolved_swipe_times_s);
    assert.equal(config.sessionId, record.session_id);
    assert.equal(config.ueId, record.ue_id);
    assert.deepEqual(
      resolveBrowserNetworkProfile(config).capacityTrace,
      report.resolvedConfig.network.resolvedCapacityTrace
    );
  }
  const { config } = flatten(drawn);
  assert.equal(config.scheduling.maxConcurrentRequests, 2);
  assert.equal(config.requestRetry.maxRetries, 0);
  assert.equal(config.requestRetry.delayS, 0.1);
});

test('an input exported by a simulator run, with its trace files inlined, runs in the browser', t => {
  const traces = fileURLToPath(new URL('../examples/traces/', import.meta.url));
  const withFiles = spec({
    network: { capacityTracePath: path.join(traces, 'network-simple.json') },
    config: {
      userModel: { type: 'sequence', tracePath: path.join(traces, 'user-swipes.json') },
      sessionDurationS: 25
    }
  });
  assert.throws(() => flatten(withFiles), /capacityTracePath .*experiment-config\.input\.json/);
  const { input } = simulate(t, withFiles);
  const { config } = flatten(input);
  assert.ok(config.network.capacityTrace.length > 1);
  assert.ok(config.userModel.swipeTimesS.length > 0);
});

test('a browser run exports a file that gives the same configuration and runs in the simulator', t => {
  const manifestUrl = '/media/v1/manifest-video-only.mpd';
  const flat = {
    schemaVersion: 1,
    experimentId: 'manual',
    abr: { name: 'prefetch', config: { max_preload_segments: 3 } },
    playlist: [{ videoId: 'v1', manifestUrl }, 'v2']
  };
  const cases = [
    [{}, { manifestUrls: { v1: manifestUrl } }],
    [{ network: null }, { networkEmulation: false }],
    [{ network: { enabled: false, capacityMbps: 3 } }, { networkEmulation: false }],
    [{ maxTimeS: null }, { timeLimit: false }],
    [{ network: { httpFaults: [{ pathIncludes: 'init', status: 503 }] } }, 'httpFaults'],
    [{ sessionStartTimeS: 1, sessionDurationS: 4, userModel: null, seed: 5 }, {}],
    [{ swipeTimesS: [1], network: { faults: [{ videoId: 'v2', segmentIndex: 0 }] } }, {}]
  ];
  for (const [overrides, browser] of cases) {
    const { config } = flatten({ ...flat, ...overrides });
    const file = JSON.parse(JSON.stringify(toExperimentSpec(config)));
    if (typeof browser === 'string') assert.ok(file.browser[browser]);
    else assert.deepEqual({ ...file.browser, manifestUrls: 0 }, { ...browser, manifestUrls: 0 });
    const { config: again, warnings } = flatten(file);
    assert.deepEqual(again, config);
    assert.deepEqual(warnings, []);
    assert.equal(simulate(t, file).report.manifest.status, 'completed');
  }
});

test('the browser rejects what it cannot play instead of ignoring it', () => {
  const two = spec();
  two.sessions.push(structuredClone(two.sessions[0]));
  for (const [file, message] of [
    [two, /runs one session, but sessions has 2 entries/],
    [spec({ content: { datasetPath: 'a.json', playlist: ['v1'] } }), /content\.datasetPath is not/],
    [spec({ content: {} }), /content\.playlist is required by the browser player/],
    [spec({ content: { videos: ['v1'], playlist: ['v2'] } }), /v2 is not in content\.videos/],
    [
      spec({ config: { transport: { latencyMs: 5 } } }),
      /^TypeError: sessions\[0\]\.config\.transport is not supported .*; use network/
    ],
    [
      spec({ timingDefaults: { playbackTiming: {} } }),
      /timingDefaults\.playbackTiming is not supported by the browser player/
    ],
    [spec({ network: { cancelTailMs: 5 } }), /cancelTailMs is not supported by the browser/],
    [spec({ abr: { name: 'current' } }), /abr \(earlier browser format\) cannot be combined/]
  ])
    assert.throws(() => flatten(file), message);
});

test('the simulator checks the browser settings, names them and does not use them', t => {
  const file = spec({ config: { sessionDurationS: 6 } });
  const browser = {
    networkEmulation: true,
    timeLimit: false,
    httpFaults: [{ pathIncludes: 'v1', status: 503 }],
    manifestUrls: { v1: 'https://example.org/v1.mpd' }
  };
  const plain = simulate(t, file);
  const withBrowser = simulate(t, { ...file, browser });
  assert.deepEqual(withBrowser.result, plain.result);
  assert.deepEqual(plain.report.browserOnlySettings, []);
  assert.deepEqual(
    withBrowser.report.browserOnlySettings.map(message => message.match(/^browser\.(\w+)/)[1]),
    ['timeLimit', 'httpFaults', 'manifestUrls']
  );
  for (const [settings, message, config = {}] of [
    [{ timeout: 1 }, /browser\.timeout is not supported/],
    [{ timeLimit: 'no' }, /browser\.timeLimit must be boolean/],
    [{ timeLimit: false }, /maxTimeS OR browser\.timeLimit/, { maxTimeS: 5 }],
    [{ httpFaults: [{ status: 503 }] }, /httpFaults\[0\]\.pathIncludes is required/],
    [{ httpFaults: [{ pathIncludes: 'a', status: 200 }] }, /status must be .* >= 400/],
    [{ httpFaults: [{ pathIncludes: 'a' }], networkEmulation: false }, /need browser\.network/],
    [{ manifestUrls: { v9: '/a.mpd' } }, /v9 is not in the playlist/],
    [{ manifestUrls: { v1: 'file:///a.mpd' } }, /v1 must use HTTP\(S\)/]
  ])
    assert.throws(
      () => validateExperimentSpec({ ...spec({ config }), browser: settings }),
      message
    );
});

test('files in the earlier browser format keep working in the browser, with a note', () => {
  const earlier = {
    schemaVersion: 1,
    experimentId: 'browser-b2-example',
    seed: 42,
    abr: example.sessions[0].abr,
    playlist: ['v1', 'v2', 'v3'],
    userModel: { type: 'sequence', swipeTimesS: [3, 6] },
    sessionDurationS: 10,
    network: example.network,
    cache: { maxBytes: null },
    scheduling: { maxConcurrentRequests: 4, swipeCancellation: true },
    requestRetry: { maxRetries: 0, delayS: 0.25 }
  };
  const notes = [];
  const onWarning = message => notes.push(message);
  const config = parseBrowserExperimentConfig(JSON.stringify(earlier), { onWarning });
  assert.deepEqual(notes.length, 1);
  assert.match(notes[0], /earlier browser format/);
  assert.deepEqual(parseBrowserExperimentConfig(JSON.stringify(example), { onWarning }), config);
  assert.equal(notes.length, 1);
  assert.throws(() => validateExperimentSpec(earlier), /earlier browser configuration/);
});

test('validation scenarios give the browser the experiment of the simulator', () => {
  const { browser, one } = prepareScenarios(
    readJson('../scenarios/validation/scenario-b2-v1.json')
  );
  const { dataset, ...content } = one.content;
  assert.ok(dataset);
  assert.deepEqual(browser, { ...one, content, experimentId: browser.experimentId });
});

test('modules that the browser page loads for an experiment need no Node.js', () => {
  const seen = new Set();
  const visit = url => {
    if (seen.has(url.href)) return;
    seen.add(url.href);
    for (const [, name] of fs.readFileSync(url, 'utf8').matchAll(/from\s+'([^']+)'/g)) {
      assert.match(name, /^\.\.?\//, `${url.pathname} imports ${name}`);
      visit(new URL(name, url));
    }
  };
  visit(new URL('../src/browser/SFVBrowserExperimentConfig.js', import.meta.url));
  assert.ok([...seen].some(file => file.endsWith('/SFVExperimentSpec.js')));
});
