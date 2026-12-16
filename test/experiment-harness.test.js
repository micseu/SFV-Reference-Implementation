import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runExperiment } from '../scripts/run-experiment.mjs';
import { normalizeSchedulingConfig } from '../src/core/SFVConfig.js';
import { validateExperimentSpec } from '../src/experiment/SFVExperimentSpec.js';

const baseSpec = {
  schemaVersion: 1,
  experimentId: 'test-exp',
  content: { playlist: ['v2', 'v1'] },
  network: { capacityMbps: 8, latencyMs: 0 },
  timingDefaults: { maxTimeS: 5 },
  sessions: [
    {
      abr: { name: 'current', config: { activeBufferTargetSegments: 1 } },
      config: {
        sessionId: 'u0',
        ueId: 0,
        sessionStartTimeS: 0,
        sessionDurationS: 3,
        scheduling: { maxConcurrentRequests: 1 },
        userModel: { type: 'sequence', swipeTimesS: [1] }
      }
    }
  ]
};

test('versioned experiment config controls playlist, ABR and per-UE request limit and exports resolved artifacts', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-exp-'));
  const result = runExperiment(baseSpec, tmp);
  assert.equal(result.summary[0].abr, 'current');
  const resolved = JSON.parse(fs.readFileSync(path.join(tmp, 'experiment-config.resolved.json')));
  assert.deepEqual(resolved.content.playlist, ['v2', 'v1']);
  assert.equal(resolved.sessions[0].scheduling.maxConcurrentRequests, 1);
  assert.ok(fs.existsSync(path.join(tmp, 'resolved-network-trace.json')));
  assert.ok(fs.existsSync(path.join(tmp, 'resolved-user-events.json')));
  const session = JSON.parse(fs.readFileSync(path.join(tmp, 'ue-0-session.json')));
  assert.equal(session.videos[0].video_id, 'v2');
});

test('maxConcurrentRequests null means unlimited and exports as null', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-exp-'));
  const spec = structuredClone(baseSpec);
  spec.sessions[0].config.scheduling.maxConcurrentRequests = null;
  runExperiment(spec, tmp);
  const read = name => JSON.parse(fs.readFileSync(path.join(tmp, name)));
  assert.equal(read('shared-network.json').concurrency.sessions[0].maxConcurrentRequests, null);
  assert.equal(
    read('experiment-config.resolved.json').sessions[0].scheduling.maxConcurrentRequests,
    null
  );
  // Same behavior as leaving the limit out.
  const unlimited = structuredClone(spec);
  delete unlimited.sessions[0].config.scheduling.maxConcurrentRequests;
  const tmpUnlimited = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-exp-'));
  runExperiment(unlimited, tmpUnlimited);
  assert.deepEqual(
    read('ue-0-result.json').requests,
    JSON.parse(fs.readFileSync(path.join(tmpUnlimited, 'ue-0-result.json'))).requests
  );
});

test('scheduling defaults still reject invalid request limits', () => {
  assert.equal(
    normalizeSchedulingConfig({ maxConcurrentRequests: null }).maxConcurrentRequests,
    Infinity
  );
  assert.equal(normalizeSchedulingConfig().maxConcurrentRequests, Infinity);
  for (const maxConcurrentRequests of [0, -1, 1.5, '2', NaN])
    assert.throws(() => normalizeSchedulingConfig({ maxConcurrentRequests }), /positive integer/);
});

test('experiment schema rejects network-level concurrency', () => {
  assert.throws(
    () =>
      validateExperimentSpec({
        ...baseSpec,
        network: { capacityMbps: 8, maxConcurrentRequests: 2 }
      }),
    /per-UE/
  );
});
