import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runExperiment } from '../scripts/run-experiment.mjs';
import {
  resolveBrowserSession,
  validateBrowserExperimentConfig
} from '../src/browser/SFVBrowserExperimentConfig.js';
import { ACTION } from '../src/core/constants.js';
import { SFVNetworkStepHarness } from '../src/cosim/SFVNetworkStepHarness.js';
import { DashStyleThroughputEstimator } from '../src/rules/DashStyleThroughputEstimator.js';
import { SFVAdaptivePrefetchRule } from '../src/rules/SFVAdaptivePrefetchRule.js';
import { selectAdaptiveRepresentation } from '../src/rules/qualitySelector.js';
import { resolveUserInteractions } from '../src/simulation/generators/SFVGenerators.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDataset = () =>
  JSON.parse(fs.readFileSync(path.join(root, 'fixtures/content/content.json'), 'utf8'));

function customSegmentDataset(segmentDurationS = 5, clipDurationS = 15, withVmaf = true) {
  const base = fixtureDataset();
  const targets = [55, 70, 88];
  const segCount = Math.round(clipDurationS / segmentDurationS);
  for (const video of base.videos) {
    video.durationS = clipDurationS;
    video.segmentDurationS = segmentDurationS;
    video.representations.video.forEach((rep, idx) => {
      if (withVmaf) {
        rep.targetVmaf = targets[idx] ?? 88;
        rep.vmaf = rep.targetVmaf + 1.2;
      } else {
        delete rep.targetVmaf;
        delete rep.vmaf;
      }
      rep.segments = Array.from({ length: segCount }, (_, sIdx) => ({
        index: sIdx,
        startS: sIdx * segmentDurationS,
        durationS: segmentDurationS,
        url: `/media/${video.videoId}/${rep.id}/seg-${sIdx}.m4s`,
        bytes: Math.round(((rep.bitrateKbps * 1000) / 8) * segmentDurationS)
      }));
    });
  }
  return base;
}

function makeMockContext({
  currentVideoId = 'v1',
  currentVideoIndex = 0,
  playlistIds = ['v1', 'v2', 'v3'],
  videos = customSegmentDataset(2, 12).videos,
  positionS = 0,
  bufferedSegments = [],
  cachedResources = [],
  inFlightRequests = [],
  cspFields = null
} = {}) {
  return {
    getCurrentVideo: () => ({
      videoId: currentVideoId,
      playback: { positionS, bufferedSegments, pendingAppendSegments: [] }
    }),
    getPlaylistState: () => ({
      currentVideoIndex,
      items: playlistIds.map(videoId => ({ videoId }))
    }),
    getMediaCatalog: () => ({
      videos: videos.map(v => ({ ...v, manifestState: v.manifestState ?? 'AVAILABLE' }))
    }),
    getCachedResources: filter =>
      cachedResources.filter(item => !filter?.videoId || item.resource.videoId === filter.videoId),
    getInFlightRequests: () => inFlightRequests,
    getCspFields: () => cspFields
  };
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

test('jung_2025 and hunt_then_watch match between simulator and browser via videoDurationsS', () => {
  const ds = customSegmentDataset(2, 10);
  ds.videos[0].durationS = 8;
  ds.videos[1].durationS = 14;
  ds.videos[2].durationS = 20;

  for (const type of ['jung_2025', 'hunt_then_watch']) {
    // Browser rejects missing videoDurationsS instead of drifting with a silent fallback.
    assert.throws(
      () =>
        validateBrowserExperimentConfig({
          schemaVersion: 1,
          experimentId: `missing-dur-${type}`,
          abr: { name: 'adaptive' },
          playlist: ['v1', 'v2', 'v3'],
          userModel: { type, seed: 17 }
        }),
      /videoDurationsS is required/
    );

    const out = fs.mkdtempSync(path.join(os.tmpdir(), `sfv-um-${type}-`));
    try {
      const report = runExperiment(
        {
          schemaVersion: 1,
          experimentId: `sim-export-${type}`,
          content: { dataset: ds, playlist: ['v1', 'v2', 'v3'] },
          timingDefaults: { maxTimeS: 45 },
          sessions: [{ abr: { name: 'adaptive' }, config: { seed: 17, userModel: { type } } }]
        },
        out
      );
      const exportedInput = JSON.parse(
        fs.readFileSync(path.join(out, 'experiment-config.input.json'), 'utf8')
      );
      delete exportedInput.content.dataset;
      assert.deepEqual(exportedInput.sessions[0].config.userModel.videoDurationsS, [8, 14, 20]);

      const browserCfg = validateBrowserExperimentConfig(exportedInput);
      const browserSession = resolveBrowserSession(browserCfg);
      assert.deepEqual(
        browserSession.swipeTimesS,
        report.resolvedConfig.sessions[0].resolvedSwipeTimesS
      );
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  }

  const htw = resolveUserInteractions(
    { type: 'hunt_then_watch', seed: 7, videoDurationsS: [10, 12, 14, 16, 12, 10, 15, 18] },
    { maxSwipes: 7, horizonS: 60 }
  );
  assert.ok(htw.length >= 3);
  assert.ok(htw[0] >= 0.85 && htw[0] <= 1.95);
});

test('qualitySelector enforces L1 plan cap on cold start and caps rungs even without VMAF metadata', () => {
  const noVmafDs = customSegmentDataset(2, 12, false);
  const video = noVmafDs.videos[0]; // bitrates: [400, 800, 1500] kbps in fixture
  const coldEstimator = new DashStyleThroughputEstimator({ safetyFactor: 0.9 });

  // L1 plan of 0.3 Mbps (cap = 270 kbps < 350 kbps second rung) must NOT pick 350 kbps on cold
  // start even if coldStartMaxVmaf=82.
  const l1Cold = selectAdaptiveRepresentation({
    video,
    estimator: coldEstimator,
    config: { coldStartMaxVmaf: 82 },
    planCapKbps: 270,
    activeBufferS: 0
  });
  assert.equal(l1Cold.bitrateKbps, video.representations.video[0].bitrateKbps);

  // Without VMAF metadata in the catalogue, activeMaxVmaf=70 and prefetchMaxVmaf=58 still cap rungs
  // via the [50, 70, 90] position proxy instead of jumping to 1500 kbps under 20 Mbps.
  const fastEstimator = new DashStyleThroughputEstimator({ safetyFactor: 0.9 });
  fastEstimator.addCompletedRequest({
    resource: { resourceType: 'media' },
    firstByteTime: 0,
    endTime: 0.5,
    bytesDelivered: 1250000 // 20 Mbps
  });
  const ecoActive = selectAdaptiveRepresentation({
    video,
    estimator: fastEstimator,
    config: { activeMaxVmaf: 70, prefetchMaxVmaf: 58, bufferSafetyRange: [0.55, 0.9] },
    activeBufferS: 6,
    isPrefetch: false
  });
  const ecoPrefetch = selectAdaptiveRepresentation({
    video,
    estimator: fastEstimator,
    config: { activeMaxVmaf: 70, prefetchMaxVmaf: 58, bufferSafetyRange: [0.55, 0.9] },
    activeBufferS: 6,
    isPrefetch: true
  });
  assert.equal(ecoActive.id, video.representations.video[1].id);
  assert.equal(ecoPrefetch.id, video.representations.video[0].id);
});

test('SFVAdaptivePrefetchRule scheduling invariants: 5 s caps, end-of-clip preemption, repeated videoId, and maxPrefetchInFlight', () => {
  const videos5s = customSegmentDataset(5, 15).videos;

  // 1. Breadth-first with 5 s segments and per-video cap 4 s (`maxPreloadS: 16`) schedules at most
  // 1 segment (5 s) on v2 rather than 10 s within one decision.
  const zapper = new SFVAdaptivePrefetchRule();
  zapper.reset({
    activeBufferTargetS: 6,
    maxPreloadS: 16,
    preloadHorizonS: [4, 4],
    prefetchOrder: 'breadth_first',
    gateActiveBufferS: 0,
    preemptActiveBufferS: 0,
    sequentialPacing: false
  });
  const bfDecision = zapper.getSwitchRequest(
    makeMockContext({
      videos: videos5s,
      playlistIds: ['v1', 'v2', 'v3'],
      bufferedSegments: [0, 1]
    })
  );
  const v2Media = bfDecision.actions.filter(
    a => a.actionType === ACTION.FETCH_MEDIA && a.videoId === 'v2'
  );
  assert.equal(v2Media.length, 1);

  // 2. With 5 s segments and `maxPreloadS: 2`, zero prefetch segments are scheduled (5 s > 2 s).
  const tightCap = new SFVAdaptivePrefetchRule();
  tightCap.reset({
    activeBufferTargetS: 6,
    maxPreloadS: 2,
    preloadHorizonS: [2],
    gateActiveBufferS: 0,
    preemptActiveBufferS: 0
  });
  const tightDecision = tightCap.getSwitchRequest(
    makeMockContext({
      videos: videos5s,
      playlistIds: ['v1', 'v2'],
      bufferedSegments: [0, 1]
    })
  );
  assert.equal(
    tightDecision.actions.filter(a => a.actionType === ACTION.FETCH_MEDIA && a.videoId === 'v2')
      .length,
    0
  );

  // 3. Near active clip end (`positionS: 14.2` of 15 s, remaining 0.8 s < `preemptActiveBufferS: 2.5`),
  // in-flight prefetches for v2 are NOT aborted.
  const endRule = new SFVAdaptivePrefetchRule();
  endRule.reset({
    activeBufferTargetS: 8,
    maxPreloadS: 6,
    preloadHorizonS: [4],
    gateActiveBufferS: 4,
    preemptActiveBufferS: 2.5
  });
  const endDecision = endRule.getSwitchRequest(
    makeMockContext({
      videos: videos5s,
      playlistIds: ['v1', 'v2'],
      positionS: 14.2,
      bufferedSegments: [0, 1, 2],
      inFlightRequests: [
        {
          requestId: 'pref-v2',
          state: 'ACTIVE',
          resource: { videoId: 'v2', resourceType: 'media', segmentIndex: 0 }
        }
      ]
    })
  );
  assert.equal(endDecision.actions.filter(a => a.actionType === ACTION.ABORT).length, 0);

  // 4. Repeated playlist entry `['v1', 'v2', 'v1']` never aborts active `v1` media downloads.
  const repeatRule = new SFVAdaptivePrefetchRule();
  repeatRule.reset({
    activeBufferTargetS: 8,
    maxPreloadS: 6,
    preloadHorizonS: [4, 4],
    preemptActiveBufferS: 4
  });
  const repeatDecision = repeatRule.getSwitchRequest(
    makeMockContext({
      videos: videos5s,
      playlistIds: ['v1', 'v2', 'v1'],
      positionS: 0,
      bufferedSegments: [],
      inFlightRequests: [
        {
          requestId: 'active-v1',
          state: 'ACTIVE',
          resource: { videoId: 'v1', resourceType: 'media', segmentIndex: 0 }
        },
        {
          requestId: 'future-v2',
          state: 'ACTIVE',
          resource: { videoId: 'v2', resourceType: 'media', segmentIndex: 0 }
        }
      ]
    })
  );
  const aborts = repeatDecision.actions.filter(a => a.actionType === ACTION.ABORT);
  assert.deepEqual(
    aborts.map(a => a.requestId),
    ['future-v2']
  );

  // 5. Depth-first honors `maxPrefetchInFlight: 2` when `sequentialPacing: true`.
  const videos2s = customSegmentDataset(2, 12).videos;
  const dfMulti = new SFVAdaptivePrefetchRule();
  dfMulti.reset({
    activeBufferTargetS: 6,
    maxPreloadS: 8,
    preloadHorizonS: [6],
    prefetchOrder: 'depth_first',
    gateActiveBufferS: 0,
    preemptActiveBufferS: 0,
    sequentialPacing: true,
    maxPrefetchInFlight: 2
  });
  const dfDecision = dfMulti.getSwitchRequest(
    makeMockContext({
      videos: videos2s,
      playlistIds: ['v1', 'v2'],
      bufferedSegments: [0, 1, 2]
    })
  );
  assert.equal(
    dfDecision.actions.filter(a => a.actionType === ACTION.FETCH_MEDIA && a.videoId === 'v2')
      .length,
    2
  );
});

test('SFVNetworkStepHarness requires explicit abr.name for adaptive rule and validates playbackTiming', () => {
  const ds = customSegmentDataset(2, 12);

  // Rejects adaptive-only parameters when `abr.name` is omitted (instead of guessing the rule).
  assert.throws(
    () =>
      new SFVNetworkStepHarness({
        dataset: ds,
        duration_s: 2,
        network_backend: 'constant_rate',
        sessions: [
          {
            ue_id: 0,
            player_behavior: 'preload',
            rule_config: { activeBufferTargetS: 6 }
          }
        ]
      }),
    /activeBufferTargetS is not supported/
  );

  // Rejects unknown playbackTiming fields such as legacy `appendDurationS`.
  assert.throws(
    () =>
      new SFVNetworkStepHarness({
        dataset: ds,
        duration_s: 2,
        network_backend: 'constant_rate',
        sessions: [
          {
            ue_id: 0,
            abr: { name: 'adaptive' },
            config: {
              playbackTiming: {
                mode: 'causal-simple',
                slotPreparationS: 0.02,
                appendDurationS: 0.005,
                startupDelayS: 0.015,
                recoveryDelayS: 0,
                observationIntervalS: 0.25
              }
            }
          }
        ]
      }),
    /Invalid playbackTiming\.appendProcessingS|Unknown playbackTiming field appendDurationS/
  );

  // Runs cleanly with explicit `abr: { name: 'adaptive', config: ... }` and valid `playbackTiming`.
  const harness = new SFVNetworkStepHarness({
    dataset: ds,
    duration_s: 2,
    network_backend: 'constant_rate',
    sessions: [
      {
        ue_id: 0,
        player_behavior: 'preload',
        abr: {
          name: 'adaptive',
          config: {
            activeBufferTargetS: 8,
            maxPreloadS: 14,
            preloadHorizonS: [6, 4, 2, 2],
            bufferSafetyRange: [0.55, 0.9]
          }
        },
        config: {
          playbackTiming: {
            mode: 'causal-simple',
            slotPreparationS: 0.02,
            appendProcessingS: 0.005,
            startupDelayS: 0.015,
            recoveryDelayS: 0,
            observationIntervalS: 0.25
          }
        }
      }
    ]
  });
  const first = harness.onStep({ time_s: 0, events: [], is_final: false });
  assert.equal(first.type, 'player_actions');
  assert.ok(first.actions.length > 0);
  const done = harness.onStep({ time_s: 2, events: [], is_final: true });
  assert.equal(done.type, 'player_step_result');
});
