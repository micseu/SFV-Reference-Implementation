import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runExperiment } from '../scripts/run-experiment.mjs';
import { validateBrowserExperimentConfig } from '../src/browser/SFVBrowserExperimentConfig.js';
import { SFVNetworkStepHarness } from '../src/cosim/SFVNetworkStepHarness.js';
import { DashStyleThroughputEstimator } from '../src/rules/DashStyleThroughputEstimator.js';
import {
  SFVSecondsPolicyRule,
  SFV_ARCHETYPE_PRESETS,
  resolveArchetypeSession
} from '../src/rules/SFVSecondsPolicyRule.js';
import { resolveUserInteractions } from '../src/simulation/generators/SFVGenerators.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDataset = () =>
  JSON.parse(fs.readFileSync(path.join(root, 'fixtures/content/content.json'), 'utf8'));

function vmafDataset() {
  const ds = fixtureDataset();
  const targets = [55, 70, 88];
  for (const video of ds.videos) {
    video.representations.video.forEach((rep, idx) => {
      rep.targetVmaf = targets[idx] ?? 88;
      rep.vmaf = rep.targetVmaf + 1.2;
    });
  }
  return ds;
}

test('DashStyleThroughputEstimator supports TTFB-inclusive turnaround and optimistic estimate', () => {
  const transferOnly = new DashStyleThroughputEstimator({ includeTtfb: false, safetyFactor: 0.85 });
  const withTtfb = new DashStyleThroughputEstimator({ includeTtfb: true, safetyFactor: 0.85 });
  const sampleReq = {
    resource: { resourceType: 'media' },
    startTime: 1.0,
    firstByteTime: 1.25,
    endTime: 1.5,
    bytesDelivered: 125000
  };
  transferOnly.addCompletedRequest(sampleReq);
  withTtfb.addCompletedRequest(sampleReq);

  assert.equal(Math.round(transferOnly.getAverageKbps()), 4000);
  assert.equal(Math.round(withTtfb.getAverageKbps()), 2000);
  assert.ok(withTtfb.getOptimisticKbps() >= withTtfb.getAverageKbps());
});

test('jung_2025 and hunt_then_watch user models are deterministic and pass browser validation', () => {
  const durations = [10, 12, 14, 16, 12, 10, 15, 18];
  const j1 = resolveUserInteractions(
    { type: 'jung_2025', seed: 42 },
    { maxSwipes: 7, horizonS: 60, videoDurationsS: durations }
  );
  const j2 = resolveUserInteractions(
    { type: 'jung_2025', seed: 42 },
    { maxSwipes: 7, horizonS: 60, videoDurationsS: durations }
  );
  assert.deepEqual(j1, j2);
  assert.ok(j1.length > 0 && j1.every((t, i) => t > 0 && t < 60 && (!i || t > j1[i - 1])));

  const htw = resolveUserInteractions(
    { type: 'hunt_then_watch', seed: 7 },
    { maxSwipes: 7, horizonS: 60, videoDurationsS: durations }
  );
  assert.ok(htw.length >= 3);
  // Opening hunt burst swipes inside [0.85, 1.95] s per clip
  assert.ok(htw[0] >= 0.85 && htw[0] <= 1.95);

  const browserCfg = validateBrowserExperimentConfig({
    schemaVersion: 1,
    experimentId: 'browser-htw',
    abr: { name: 'seconds', config: { archetype: 'A5_Balanced' } },
    playlist: ['v1', 'v2', 'v3'],
    userModel: { type: 'hunt_then_watch', seed: 5, fallbackVideoDurationS: 10 }
  });
  assert.equal(browserCfg.abr.name, 'seconds');
  assert.equal(browserCfg.userModel.type, 'hunt_then_watch');
});

test('all six L0 archetype presets run cleanly in standalone experiment runner', () => {
  const ds = vmafDataset();
  for (const name of Object.keys(SFV_ARCHETYPE_PRESETS)) {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), `sfv-arch-${name}-`));
    try {
      const session = resolveArchetypeSession(name, {
        config: {
          maxTimeS: 12,
          userModel: { type: 'jung_2025', seed: 11 }
        }
      });
      const { summary } = runExperiment(
        {
          schemaVersion: 1,
          experimentId: `arch-${name}`,
          content: { dataset: ds },
          network: { capacityMbps: 3.5, latencyMs: 35 },
          sessions: [session]
        },
        out
      );
      assert.equal(summary.length, 1);
      assert.equal(summary[0].abr, 'seconds');
      assert.ok(summary[0].request_count > 0);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  }
});

test('A4_Eco enforces targetVmaf ceilings and A3_FastStart selects lowest rung on segment 0', () => {
  const ds = vmafDataset();
  const outEco = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-eco-'));
  const outFast = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-fast-'));
  try {
    runExperiment(
      {
        schemaVersion: 1,
        experimentId: 'eco-cap',
        content: { dataset: ds },
        network: { capacityMbps: 20, latencyMs: 10 },
        sessions: [resolveArchetypeSession('A4_Eco', { config: { maxTimeS: 8 } })]
      },
      outEco
    );
    const ecoRes = JSON.parse(fs.readFileSync(path.join(outEco, 'ue-0-result.json'), 'utf8'));
    const topRepId = String(ds.videos[0].representations.video.at(-1).id);
    const mediaReqs = ecoRes.requests.filter(r => r.resource.resourceType === 'media');
    assert.ok(mediaReqs.length > 0);
    // Top representation has targetVmaf = 88 > activeMaxTargetVmaf = 70
    assert.ok(mediaReqs.every(r => String(r.resource.representationId) !== topRepId));

    runExperiment(
      {
        schemaVersion: 1,
        experimentId: 'fast-seg0',
        content: { dataset: ds },
        network: { capacityMbps: 20, latencyMs: 10 },
        sessions: [
          resolveArchetypeSession('A3_FastStart', {
            config: { maxTimeS: 8, swipeTimesS: [3.0] }
          })
        ]
      },
      outFast
    );
    const fastRes = JSON.parse(fs.readFileSync(path.join(outFast, 'ue-0-result.json'), 'utf8'));
    const lowestRepId = String(ds.videos[0].representations.video[0].id);
    const seg0Reqs = fastRes.requests.filter(
      r => r.resource.resourceType === 'media' && r.resource.segmentIndex === 0
    );
    assert.ok(seg0Reqs.length >= 2);
    assert.ok(seg0Reqs.every(r => String(r.resource.representationId) === lowestRepId));
  } finally {
    fs.rmSync(outEco, { recursive: true, force: true });
    fs.rmSync(outFast, { recursive: true, force: true });
  }
});

test('SFVSecondsPolicyRule supports state snapshot/restore and SFVNetworkStepHarness archetype', () => {
  const rule = new SFVSecondsPolicyRule();
  rule.reset({ archetype: 'A1_Zapper' }, 99);
  const snap = rule.getState();
  assert.equal(snap.config.breadthFirstPrefetch, true);
  assert.equal(snap.config.activeTargetS, 6.0);

  const restored = new SFVSecondsPolicyRule();
  restored.setState(snap);
  assert.deepEqual(restored.getState(), snap);

  const harness = new SFVNetworkStepHarness({
    dataset: vmafDataset(),
    duration_s: 2,
    network_backend: 'constant_rate',
    sessions: [
      {
        ue_id: 0,
        player_behavior: 'preload',
        rule_config: { archetype: 'A5_Balanced' }
      }
    ]
  });
  const first = harness.onStep({ time_s: 0, events: [], is_final: false });
  assert.equal(first.type, 'player_actions');
  assert.ok(first.actions.length > 0);
  const done = harness.onStep({ time_s: 2, events: [], is_final: true });
  assert.equal(done.type, 'player_step_result');
});
