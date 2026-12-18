import { ACTION } from '../core/constants.js';
import { parameterDefaults } from '../core/SFVParameters.js';
import { BaseSFVRule, bufferedIndices, cached, catalogVideo, inFlight } from './helpers.js';

const EPS = 1e-8;

const ARCHETYPE_NAMES = [
  'B0_Legacy',
  'A1_Zapper',
  'A2_Quality',
  'A3_FastStart',
  'A4_Eco',
  'A5_Balanced'
];

const ABR_LAWS = ['goodput_stock', 'goodput_ttfb', 'quality_greedy', 'bola_vmaf', 'hybrid_vmaf'];

/**
 * Calibrated L0 short-form video client archetypes spanning distinct commercial trade-offs
 * (zapping responsiveness, visual sharpness, two-phase startup, data saving, and balanced
 * staircase adaptation). Each entry pairs recommended per-UE request concurrency (`scheduling`)
 * with seconds-normalized `abr` settings for `SFVSecondsPolicyRule`.
 */
export const SFV_ARCHETYPE_PRESETS = Object.freeze({
  B0_Legacy: Object.freeze({
    playerBehavior: 'simple',
    scheduling: Object.freeze({ maxConcurrentRequests: 2, swipeCancellation: true }),
    abr: Object.freeze({
      archetype: 'B0_Legacy',
      activeTargetS: 4.0,
      maxPreloadS: 0.0,
      abrLaw: 'goodput_stock',
      safetyFactor: 0.9,
      sequentialPacing: false
    })
  }),
  A1_Zapper: Object.freeze({
    playerBehavior: 'preload',
    scheduling: Object.freeze({ maxConcurrentRequests: 3, swipeCancellation: true }),
    abr: Object.freeze({
      archetype: 'A1_Zapper',
      activeTargetS: 6.0,
      maxPreloadS: 16.0,
      staircasePreloadS: Object.freeze([4.0, 4.0, 4.0, 2.0, 2.0]),
      breadthFirstPrefetch: true,
      gateActiveBufferS: 0.0,
      preemptActiveBufferS: 0.0,
      maxPrefetchInFlight: 2,
      abrLaw: 'goodput_ttfb',
      safetyFactor: 0.85,
      prefetchScale: 0.8,
      coldStartMaxVmaf: 70,
      prefetchMaxTargetVmaf: 75,
      sequentialPacing: true
    })
  }),
  A2_Quality: Object.freeze({
    playerBehavior: 'preload',
    scheduling: Object.freeze({ maxConcurrentRequests: 2, swipeCancellation: true }),
    abr: Object.freeze({
      archetype: 'A2_Quality',
      activeTargetS: 10.0,
      maxPreloadS: 2.0,
      staircasePreloadS: Object.freeze([2.0]),
      gateActiveBufferS: 6.0,
      preemptActiveBufferS: 2.5,
      abrLaw: 'quality_greedy',
      prefetchScale: 0.85,
      coldStartMaxVmaf: 82,
      sequentialPacing: true
    })
  }),
  A3_FastStart: Object.freeze({
    playerBehavior: 'preload',
    scheduling: Object.freeze({ maxConcurrentRequests: 2, swipeCancellation: true }),
    abr: Object.freeze({
      archetype: 'A3_FastStart',
      activeTargetS: 8.0,
      maxPreloadS: 6.0,
      staircasePreloadS: Object.freeze([2.0, 2.0, 2.0]),
      gateActiveBufferS: 2.0,
      preemptActiveBufferS: 1.5,
      abrLaw: 'hybrid_vmaf',
      firstSegmentLowestRung: true,
      coldStartMaxVmaf: 78,
      sequentialPacing: true
    })
  }),
  A4_Eco: Object.freeze({
    playerBehavior: 'preload',
    scheduling: Object.freeze({ maxConcurrentRequests: 1, swipeCancellation: true }),
    abr: Object.freeze({
      archetype: 'A4_Eco',
      activeTargetS: 6.0,
      maxPreloadS: 2.0,
      staircasePreloadS: Object.freeze([2.0]),
      gateActiveBufferS: 4.0,
      preemptActiveBufferS: 2.0,
      abrLaw: 'hybrid_vmaf',
      activeMaxTargetVmaf: 70,
      prefetchMaxTargetVmaf: 58,
      coldStartMaxVmaf: 60,
      sequentialPacing: true
    })
  }),
  A5_Balanced: Object.freeze({
    playerBehavior: 'preload',
    scheduling: Object.freeze({ maxConcurrentRequests: 2, swipeCancellation: true }),
    abr: Object.freeze({
      archetype: 'A5_Balanced',
      activeTargetS: 8.0,
      maxPreloadS: 14.0,
      staircasePreloadS: Object.freeze([6.0, 4.0, 2.0, 2.0]),
      gateActiveBufferS: 4.0,
      preemptActiveBufferS: 2.0,
      abrLaw: 'hybrid_vmaf',
      coldStartMaxVmaf: 65,
      sequentialPacing: true
    })
  })
});

/** Return a mutable session fragment (`abr` and `config.scheduling`) for a named archetype. */
export function resolveArchetypeSession(name, overrides = {}) {
  const preset = SFV_ARCHETYPE_PRESETS[name];
  if (!preset) {
    throw new TypeError(
      `Unknown archetype ${name}; available: ${Object.keys(SFV_ARCHETYPE_PRESETS).join(', ')}`
    );
  }
  return {
    abr: {
      name: 'seconds',
      config: { ...structuredClone(preset.abr), ...(overrides.abr ?? {}) }
    },
    config: {
      playerBehavior: preset.playerBehavior,
      scheduling: { ...structuredClone(preset.scheduling), ...(overrides.scheduling ?? {}) },
      ...(overrides.config ?? {})
    }
  };
}

/**
 * Seconds-normalized short-form video ABR and multi-clip prefetch rule (`abr.name: "seconds"`).
 *
 * Expresses active and preload buffer targets in seconds of media rather than segment counts so
 * segment duration sweeps do not implicitly scale client memory, and supports decaying staircase
 * horizons, breadth-first round-robin lookahead, active-buffer gating, preemptive `ABORT` of
 * future-clip media downloads, and optional representation VMAF ceilings.
 */
export class SFVSecondsPolicyRule extends BaseSFVRule {
  static parameters = {
    archetype: {
      type: 'string',
      enum: ARCHETYPE_NAMES,
      description:
        'Named preset in `SFV_ARCHETYPE_PRESETS` providing base defaults; explicit fields in `abr.config` override the preset.'
    },
    activeTargetS: {
      type: 'number',
      exclusiveMin: 0,
      default: 8,
      unit: 's',
      description:
        'Playable media ahead of the playhead kept buffered or requested for the active video (at least one segment is always permitted).'
    },
    maxPreloadS: {
      type: 'number',
      min: 0,
      default: 14,
      unit: 's',
      description:
        'Total media duration across upcoming videos that may be cached or in flight simultaneously. `0` disables cross-video prefetching.'
    },
    preloadPerVideoS: {
      type: 'number',
      exclusiveMin: 0,
      default: 4,
      unit: 's',
      description:
        'Uniform media duration preloaded per upcoming video when `staircasePreloadS` is not set.'
    },
    staircasePreloadS: {
      type: 'array',
      unit: 's',
      description:
        'Per-video preload horizon `[s_1, ..., s_N]` in non-negative seconds for the next `N` videos, overriding `preloadPerVideoS`.'
    },
    breadthFirstPrefetch: {
      type: 'boolean',
      default: false,
      description:
        'Schedule segment 0 across all lookahead videos round-robin before requesting segment 1 of any upcoming video.'
    },
    gateActiveBufferS: {
      type: 'number',
      min: 0,
      default: 4,
      unit: 's',
      description:
        'Minimum playable buffer on the active video (clamped near video end) required before admitting new media prefetches.'
    },
    preemptActiveBufferS: {
      type: 'number',
      min: 0,
      default: 2,
      unit: 's',
      description:
        'Active playable buffer threshold below which queued or active media prefetches for future videos are aborted (`0` disables preemption).'
    },
    sequentialPacing: {
      type: 'boolean',
      default: true,
      description:
        'Limit scheduling to at most one active-video media request in flight and `maxPrefetchInFlight` future-video media requests.'
    },
    maxPrefetchInFlight: {
      type: 'integer',
      min: 1,
      default: 1,
      description:
        'Maximum concurrent media prefetch requests across upcoming videos when `sequentialPacing` is enabled.'
    },
    abrLaw: {
      type: 'string',
      enum: ABR_LAWS,
      default: 'hybrid_vmaf',
      description:
        'Bitrate selection law: `goodput_stock` (transfer-only EWMA), `goodput_ttfb` (TTFB-aware EWMA), `quality_greedy`, `bola_vmaf`, or `hybrid_vmaf`.'
    },
    safetyFactor: {
      type: 'number',
      exclusiveMin: 0,
      max: 2,
      default: 0.85,
      description:
        'Throughput safety multiplier applied by `goodput_stock` and `goodput_ttfb` when `throughput.safetyFactor` is not explicitly set.'
    },
    prefetchScale: {
      type: 'number',
      exclusiveMin: 0,
      max: 1,
      default: 0.75,
      description:
        'Additional throughput budget multiplier applied to background prefetch requests.'
    },
    firstSegmentLowestRung: {
      type: 'boolean',
      default: false,
      description:
        'Always select the lowest-bitrate representation for segment 0 of a video to minimize cold-start and uncached transition latency.'
    },
    coldStartMaxVmaf: {
      type: 'number',
      min: 0,
      max: 100,
      description:
        'Maximum `targetVmaf` (or `vmaf`) allowed before the first media segment completes downloading.'
    },
    activeMaxTargetVmaf: {
      type: 'number',
      min: 0,
      max: 100,
      description:
        'Optional `targetVmaf` ceiling for active-video media requests (e.g. data-saver).'
    },
    prefetchMaxTargetVmaf: {
      type: 'number',
      min: 0,
      max: 100,
      description: 'Optional `targetVmaf` ceiling for background prefetch requests.'
    },
    bolaMinS: {
      type: 'number',
      min: 0,
      default: 2,
      unit: 's',
      description: 'Lower reservoir threshold for `bola_vmaf`.'
    },
    bolaMaxS: {
      type: 'number',
      exclusiveMin: 0,
      default: 8,
      unit: 's',
      description: 'Upper buffer horizon for `bola_vmaf`.'
    },
    hybridLowS: {
      type: 'number',
      min: 0,
      default: 2,
      unit: 's',
      description:
        'Active buffer threshold where `hybrid_vmaf` begins ramping above its 0.55 floor.'
    },
    hybridHighS: {
      type: 'number',
      exclusiveMin: 0,
      default: 6,
      unit: 's',
      description: 'Active buffer threshold where `hybrid_vmaf` reaches its 0.90 ceiling.'
    }
  };

  constructor() {
    super('SFVSecondsPolicyRule');
  }

  reset(config = {}, seed = 1) {
    const presetConfig =
      config.archetype && SFV_ARCHETYPE_PRESETS[config.archetype]
        ? structuredClone(SFV_ARCHETYPE_PRESETS[config.archetype].abr)
        : {};
    const merged = {
      ...parameterDefaults(SFVSecondsPolicyRule.parameters),
      ...presetConfig,
      ...structuredClone(config)
    };
    if (
      merged.staircasePreloadS !== undefined &&
      (!Array.isArray(merged.staircasePreloadS) ||
        !merged.staircasePreloadS.length ||
        merged.staircasePreloadS.some(v => typeof v !== 'number' || !Number.isFinite(v) || v < 0))
    ) {
      throw new TypeError('staircasePreloadS must be a non-empty array of non-negative numbers');
    }
    const includeTtfb = merged.abrLaw !== 'goodput_stock';
    const safetyFactor = config.throughput?.safetyFactor ?? merged.safetyFactor ?? 0.85;
    merged.throughput = {
      includeTtfb,
      safetyFactor,
      ...(config.throughput ?? {})
    };
    super.reset(merged, seed);
  }

  #repTargetVmaf(rep) {
    if (Number.isFinite(rep.targetVmaf)) return rep.targetVmaf;
    if (Number.isFinite(rep.vmaf)) return rep.vmaf;
    return Number.NaN;
  }

  #repVmaf(rep) {
    if (Number.isFinite(rep.vmaf)) return rep.vmaf;
    if (Number.isFinite(rep.targetVmaf)) return rep.targetVmaf;
    return Number.NaN;
  }

  /** Contiguous locally available playable seconds ahead of `playheadS` for `video`. */
  computeActivePlayableSeconds(context, video, playheadS) {
    const reps = video.representations?.video ?? [];
    if (!reps.length) return 0;
    const refSegs = reps[0].segments ?? [];
    const buffered = new Set(bufferedIndices(context, video.videoId));
    const cachedMediaIndices = new Set(
      context
        .getCachedResources({ videoId: video.videoId })
        .filter(item => item.resource.resourceType === 'media')
        .map(item => item.resource.segmentIndex)
    );

    let horizonS = playheadS;
    for (const seg of refSegs) {
      if (seg.startS + seg.durationS <= playheadS + EPS) continue;
      if (!buffered.has(seg.index) && !cachedMediaIndices.has(seg.index)) break;
      if (seg.startS <= horizonS + 0.05) {
        horizonS = Math.max(horizonS, seg.startS + seg.durationS);
      } else {
        break;
      }
    }
    return Math.max(0, horizonS - playheadS);
  }

  chooseRepresentation(video, context, qActS, isPrefetch = false, segmentIndex = null) {
    const reps = (video.representations?.video ?? [])
      .slice()
      .sort((a, b) => a.bitrateKbps - b.bitrateKbps);
    if (!reps.length) return null;

    if (this.config.firstSegmentLowestRung === true && segmentIndex === 0) {
      return reps[0];
    }

    const planCapKbps = this.getPlanCapKbps(context);
    const applyPlanCap = kbps =>
      Number.isFinite(planCapKbps) ? Math.min(kbps, planCapKbps) : kbps;

    let candidateReps = reps;
    const capVmaf = isPrefetch
      ? this.config.prefetchMaxTargetVmaf
      : this.config.activeMaxTargetVmaf;
    if (Number.isFinite(capVmaf)) {
      const filtered = reps.filter(r => {
        const tv = this.#repTargetVmaf(r);
        return !Number.isFinite(tv) || tv <= capVmaf + 0.5;
      });
      candidateReps = filtered.length ? filtered : [reps[0]];
    }

    const selectColdStart = defaultMaxVmaf => {
      if (Number.isFinite(planCapKbps) && this.config.usePlanOnColdStart === true) {
        return candidateReps.filter(r => r.bitrateKbps <= planCapKbps).at(-1) ?? candidateReps[0];
      }
      const coldCap = this.config.coldStartMaxVmaf ?? defaultMaxVmaf;
      if (Number.isFinite(coldCap)) {
        const cold = candidateReps.filter(r => {
          const tv = this.#repTargetVmaf(r);
          return Number.isFinite(tv) && tv <= coldCap + 0.5;
        });
        if (cold.length) return cold.at(-1);
      }
      return candidateReps[0];
    };

    const abrLaw = this.config.abrLaw;
    if (abrLaw === 'quality_greedy') {
      const optKbps = this.estimator.getOptimisticKbps();
      if (!Number.isFinite(optKbps)) return selectColdStart(82);
      let factor = qActS < 3.0 ? 0.8 : qActS >= 6.0 ? 1.05 : 0.96;
      if (isPrefetch) factor *= this.config.prefetchScale ?? 0.85;
      const budgetKbps = applyPlanCap(optKbps * factor);
      return candidateReps.filter(r => r.bitrateKbps <= budgetKbps).at(-1) ?? candidateReps[0];
    }

    if (abrLaw === 'bola_vmaf') {
      const bMin = this.config.bolaMinS ?? 2.0;
      const bMax = this.config.bolaMaxS ?? 8.0;
      const qEval = isPrefetch ? Math.min(0.6 * qActS, 4.5) : qActS;
      if (qEval <= bMin + EPS || candidateReps.length === 1) return candidateReps[0];
      const segDur = Math.max(
        0.5,
        video.segmentDurationS ?? candidateReps[0].segments?.[0]?.durationS ?? 2.0
      );
      const utilities = candidateReps.map((r, idx) => {
        const vm = this.#repVmaf(r);
        if (Number.isFinite(vm)) return Math.max(0.05, (vm - 40.0) / 50.0);
        return idx === 0 ? 0.1 : Math.log(r.bitrateKbps / candidateReps[0].bitrateKbps) + 0.1;
      });
      const uMax = utilities[utilities.length - 1];
      const shiftP = (uMax * bMin) / Math.max(0.5, bMax - bMin);
      const vD = Math.max(0.5, bMax - bMin) / (uMax + shiftP);
      let best = candidateReps[0];
      let bestScore = -Infinity;
      for (let i = 0; i < candidateReps.length; i++) {
        const r = candidateReps[i];
        if (Number.isFinite(planCapKbps) && r.bitrateKbps > planCapKbps) continue;
        const score =
          (vD * (utilities[i] + shiftP) - qEval) / Math.max(1.0, r.bitrateKbps * segDur);
        if (score >= bestScore) {
          bestScore = score;
          best = r;
        }
      }
      return best;
    }

    if (abrLaw === 'hybrid_vmaf') {
      const avgKbps = this.estimator.getAverageKbps();
      if (!Number.isFinite(avgKbps)) return selectColdStart(65);
      const lowS = this.config.hybridLowS ?? 2.0;
      const highS = this.config.hybridHighS ?? 6.0;
      let etaHyb;
      if (qActS <= lowS) etaHyb = 0.55;
      else if (qActS >= highS) etaHyb = 0.9;
      else etaHyb = 0.55 + 0.35 * ((qActS - lowS) / Math.max(0.5, highS - lowS));
      if (isPrefetch) etaHyb *= this.config.prefetchScale ?? 0.75;
      const budgetKbps = applyPlanCap(avgKbps * etaHyb);
      return candidateReps.filter(r => r.bitrateKbps <= budgetKbps).at(-1) ?? candidateReps[0];
    }

    // `goodput_stock` or `goodput_ttfb`
    let safeKbps = this.estimator.getSafeKbps();
    if (!Number.isFinite(safeKbps)) return selectColdStart(Number.NaN);
    if (isPrefetch && Number.isFinite(this.config.prefetchScale)) {
      safeKbps *= this.config.prefetchScale;
    }
    safeKbps = applyPlanCap(safeKbps);
    return candidateReps.filter(r => r.bitrateKbps <= safeKbps).at(-1) ?? candidateReps[0];
  }

  getSwitchRequest(context) {
    const current = context.getCurrentVideo();
    const video = catalogVideo(context, current.videoId);
    const actions = [];
    const playlist = context.getPlaylistState();
    const futureItems = playlist.items.slice(playlist.currentVideoIndex + 1);
    const futureVideoIds = new Set(futureItems.map(x => x.videoId));

    if (!video || video.manifestState === 'UNKNOWN') {
      actions.push(this.makeManifest(current.videoId));
      return { rule: this.name, reason: 'load-active-manifest', actions };
    }
    if (video.manifestState !== 'AVAILABLE') {
      return { rule: this.name, reason: 'wait-active-manifest', actions };
    }

    const playheadS = current.playback.positionS ?? 0;
    const qActS = this.computeActivePlayableSeconds(context, video, playheadS);
    const sequential = this.config.sequentialPacing === true;

    // 1. Preemptive ABORT of in-flight future-video media prefetches when active buffer is low
    const preemptThresholdS = this.config.preemptActiveBufferS ?? 0;
    let emittedAbort = false;
    if (preemptThresholdS > 0 && qActS < preemptThresholdS - EPS) {
      const abortablePrefetches = context
        .getInFlightRequests()
        .filter(
          req =>
            (req.state === 'QUEUED' || req.state === 'ACTIVE') &&
            req.resource?.resourceType === 'media' &&
            futureVideoIds.has(req.resource?.videoId)
        );
      for (const req of abortablePrefetches) {
        actions.push({ actionType: ACTION.ABORT, requestId: req.requestId });
        emittedAbort = true;
      }
    }

    // 2. Append next cached segment of the active video
    const selectedRep = this.chooseRepresentation(video, context, qActS, false);
    if (!selectedRep) return { rule: this.name, reason: 'no-video-representation', actions };

    const buffered = new Set(bufferedIndices(context, video.videoId));
    const nextSegment = selectedRep.segments.find(
      seg => seg.startS + seg.durationS > playheadS + EPS && !buffered.has(seg.index)
    );

    if (nextSegment) {
      const mediaCandidates = context
        .getCachedResources({ videoId: video.videoId })
        .filter(
          item =>
            item.resource.resourceType === 'media' &&
            item.resource.segmentIndex === nextSegment.index
        )
        .sort((a, b) =>
          String(a.resource.representationId).localeCompare(String(b.resource.representationId))
        );
      const readyCandidate = mediaCandidates.find(item =>
        cached(context, {
          videoId: video.videoId,
          resourceType: 'init',
          representationId: item.resource.representationId
        })
      );
      if (readyCandidate) {
        actions.push(
          this.makeAppend(
            video.videoId,
            readyCandidate.resource.representationId,
            nextSegment.index
          )
        );
      } else if (mediaCandidates.length > 0) {
        const strandedRepId = mediaCandidates[0].resource.representationId;
        const strandedRep = (video.representations?.video ?? []).find(r => r.id === strandedRepId);
        const initMatch = {
          videoId: video.videoId,
          resourceType: 'init',
          representationId: strandedRepId
        };
        if (strandedRep && !cached(context, initMatch) && !inFlight(context, initMatch)) {
          actions.push(this.makeInit(video.videoId, strandedRep));
        }
      }
    }

    // 3. Active video media scheduling under seconds budget (`activeTargetS`)
    const activeTargetS = Math.max(0.5, this.config.activeTargetS ?? 8.0);
    const activeMediaInFlight = context
      .getInFlightRequests()
      .filter(
        req => req.resource?.videoId === video.videoId && req.resource?.resourceType === 'media'
      );

    let coveredAheadS = 0;
    let scheduledActiveMediaThisTick = 0;
    let candidateCount = 0;
    const pendingActiveMediaActions = [];
    const activeNeededInits = new Map();

    for (const seg of selectedRep.segments) {
      if (seg.startS + seg.durationS <= playheadS + EPS) continue;
      const effectiveDur =
        seg.startS < playheadS
          ? Math.max(0, seg.startS + seg.durationS - playheadS)
          : seg.durationS;
      if (candidateCount > 0 && coveredAheadS >= activeTargetS - EPS) break;
      candidateCount += 1;

      const logicalSeg = {
        videoId: video.videoId,
        resourceType: 'media',
        segmentIndex: seg.index
      };
      if (buffered.has(seg.index) || cached(context, logicalSeg) || inFlight(context, logicalSeg)) {
        coveredAheadS += effectiveDur;
        continue;
      }
      if (sequential && (activeMediaInFlight.length > 0 || scheduledActiveMediaThisTick >= 1)) {
        break;
      }
      const segRep =
        this.chooseRepresentation(video, context, qActS, false, seg.index) ?? selectedRep;
      activeNeededInits.set(segRep.id, segRep);
      pendingActiveMediaActions.push(this.makeMedia(video.videoId, segRep, seg.index));
      coveredAheadS += effectiveDur;
      scheduledActiveMediaThisTick += 1;
    }

    for (const [repId, repObj] of activeNeededInits.entries()) {
      const selectedInit = {
        videoId: video.videoId,
        resourceType: 'init',
        representationId: repId
      };
      if (
        !cached(context, selectedInit) &&
        !inFlight(context, selectedInit) &&
        !actions.some(
          a =>
            a.actionType === ACTION.FETCH_INIT &&
            a.videoId === video.videoId &&
            a.representationId === repId
        )
      ) {
        actions.push(this.makeInit(video.videoId, repObj));
      }
    }
    actions.push(...pendingActiveMediaActions);

    // 4. Multi-video prefetch scheduling under seconds budget (`maxPreloadS`)
    const maxPreloadS = this.config.maxPreloadS ?? 0;
    if (maxPreloadS <= EPS || futureItems.length === 0 || emittedAbort) {
      return { rule: this.name, reason: `active-only qActS=${qActS.toFixed(2)}`, actions };
    }

    const staircase = Array.isArray(this.config.staircasePreloadS)
      ? this.config.staircasePreloadS
      : null;
    const uniformPerVideoS = Math.max(0.5, this.config.preloadPerVideoS ?? 4.0);
    const maxLookaheadVideos = staircase
      ? Math.min(futureItems.length, staircase.length)
      : Math.min(futureItems.length, Math.max(1, Math.ceil(maxPreloadS / uniformPerVideoS)));
    const candidates = futureItems.slice(0, maxLookaheadVideos);

    for (const item of candidates) {
      const fVideo = catalogVideo(context, item.videoId);
      if (
        fVideo?.manifestState === 'UNKNOWN' &&
        !actions.some(a => a.videoId === item.videoId && a.actionType === ACTION.FETCH_MANIFEST)
      ) {
        actions.push(this.makeManifest(item.videoId));
      }
    }

    const gateS = this.config.gateActiveBufferS ?? 0;
    const activeVideoRemainingS = Math.max(0, (video.durationS ?? 0) - playheadS);
    const effectiveGateS = Math.min(gateS, Math.max(0, activeVideoRemainingS - 0.1));
    if (effectiveGateS > EPS && qActS < effectiveGateS - EPS) {
      return {
        rule: this.name,
        reason: `gated qActS=${qActS.toFixed(2)}<${effectiveGateS.toFixed(2)}`,
        actions
      };
    }

    const videoOccupiedSeconds = fVideo => {
      if (!fVideo || fVideo.manifestState !== 'AVAILABLE') return 0;
      const refSegs = fVideo.representations?.video?.[0]?.segments ?? [];
      const durByIdx = new Map(refSegs.map(s => [s.index, s.durationS]));
      const seenIdx = new Set();
      for (const item of context.getCachedResources({ videoId: fVideo.videoId })) {
        if (item.resource.resourceType === 'media') seenIdx.add(item.resource.segmentIndex);
      }
      for (const req of context.getInFlightRequests()) {
        if (req.resource?.videoId === fVideo.videoId && req.resource?.resourceType === 'media') {
          seenIdx.add(req.resource.segmentIndex);
        }
      }
      let sumS = 0;
      for (const idx of seenIdx) sumS += durByIdx.get(idx) ?? fVideo.segmentDurationS ?? 2.0;
      return sumS;
    };

    let totalOccupiedPreloadS = 0;
    let futureMediaInFlightCount = 0;
    for (const item of futureItems) {
      totalOccupiedPreloadS += videoOccupiedSeconds(catalogVideo(context, item.videoId));
      futureMediaInFlightCount += context
        .getInFlightRequests()
        .filter(
          req => req.resource?.videoId === item.videoId && req.resource?.resourceType === 'media'
        ).length;
    }

    let remainingPreloadS = Math.max(0, maxPreloadS - totalOccupiedPreloadS);
    let scheduledPrefetchMediaThisTick = 0;
    const maxPrefetchInFlight = sequential
      ? Math.max(1, this.config.maxPrefetchInFlight ?? 1)
      : Infinity;

    if (this.config.breadthFirstPrefetch === true) {
      for (let roundIdx = 0; roundIdx < 8; roundIdx++) {
        if (remainingPreloadS <= EPS) break;
        if (futureMediaInFlightCount + scheduledPrefetchMediaThisTick >= maxPrefetchInFlight) break;
        let anyScheduledInRound = false;
        for (let k = 0; k < candidates.length; k++) {
          if (remainingPreloadS <= EPS) break;
          if (futureMediaInFlightCount + scheduledPrefetchMediaThisTick >= maxPrefetchInFlight) {
            break;
          }
          const fVideo = catalogVideo(context, candidates[k].videoId);
          if (!fVideo || fVideo.manifestState !== 'AVAILABLE') continue;
          const perVideoCapS = staircase ? staircase[k] : uniformPerVideoS;
          if (perVideoCapS <= EPS) continue;
          const videoPreloadedS = videoOccupiedSeconds(fVideo);
          if (videoPreloadedS >= perVideoCapS - EPS) continue;

          const fRep = this.chooseRepresentation(fVideo, context, qActS, true, roundIdx);
          if (!fRep || roundIdx >= fRep.segments.length) continue;
          const seg = fRep.segments[roundIdx];
          if (roundIdx > 0 && videoPreloadedS + EPS >= perVideoCapS) continue;

          const logicalSeg = {
            videoId: fVideo.videoId,
            resourceType: 'media',
            segmentIndex: seg.index
          };
          const alreadyScheduled = actions.some(
            a =>
              a.videoId === fVideo.videoId &&
              a.actionType === ACTION.FETCH_MEDIA &&
              a.segmentIndex === seg.index
          );
          if (cached(context, logicalSeg) || inFlight(context, logicalSeg) || alreadyScheduled) {
            continue;
          }
          const initMatch = {
            videoId: fVideo.videoId,
            resourceType: 'init',
            representationId: fRep.id
          };
          if (
            !cached(context, initMatch) &&
            !inFlight(context, initMatch) &&
            !actions.some(
              a =>
                a.actionType === ACTION.FETCH_INIT &&
                a.videoId === fVideo.videoId &&
                a.representationId === fRep.id
            )
          ) {
            actions.push(this.makeInit(fVideo.videoId, fRep));
          }
          actions.push(this.makeMedia(fVideo.videoId, fRep, seg.index));
          remainingPreloadS = Math.max(0, remainingPreloadS - seg.durationS);
          scheduledPrefetchMediaThisTick += 1;
          anyScheduledInRound = true;
        }
        if (!anyScheduledInRound && roundIdx > 2) break;
      }
      return {
        rule: this.name,
        reason: `archetype=${this.config.archetype ?? 'custom'} qActS=${qActS.toFixed(2)}`,
        actions
      };
    }

    for (let k = 0; k < candidates.length; k++) {
      if (remainingPreloadS <= EPS) break;
      if (futureMediaInFlightCount + scheduledPrefetchMediaThisTick >= maxPrefetchInFlight) break;
      const fVideo = catalogVideo(context, candidates[k].videoId);
      if (!fVideo || fVideo.manifestState !== 'AVAILABLE') continue;
      const perVideoCapS = staircase ? staircase[k] : uniformPerVideoS;
      if (perVideoCapS <= EPS) continue;
      let videoPreloadedS = videoOccupiedSeconds(fVideo);
      if (videoPreloadedS >= perVideoCapS - EPS) continue;

      const fRep = this.chooseRepresentation(fVideo, context, qActS, true);
      if (!fRep) continue;
      let videoSegCount = 0;
      const pendingPrefetchMedia = [];
      const prefetchNeededInits = new Map();

      for (const seg of fRep.segments) {
        if (remainingPreloadS <= EPS) break;
        if ((videoPreloadedS > EPS || videoSegCount > 0) && videoPreloadedS >= perVideoCapS - EPS) {
          break;
        }
        const logicalSeg = {
          videoId: fVideo.videoId,
          resourceType: 'media',
          segmentIndex: seg.index
        };
        const alreadyScheduled = actions.some(
          a =>
            a.videoId === fVideo.videoId &&
            a.actionType === ACTION.FETCH_MEDIA &&
            a.segmentIndex === seg.index
        );
        if (cached(context, logicalSeg) || inFlight(context, logicalSeg) || alreadyScheduled) {
          videoSegCount += 1;
          continue;
        }
        if (sequential && (futureMediaInFlightCount > 0 || scheduledPrefetchMediaThisTick >= 1)) {
          break;
        }
        const fSegRep = this.chooseRepresentation(fVideo, context, qActS, true, seg.index) ?? fRep;
        prefetchNeededInits.set(fSegRep.id, fSegRep);
        pendingPrefetchMedia.push(this.makeMedia(fVideo.videoId, fSegRep, seg.index));
        videoPreloadedS += seg.durationS;
        remainingPreloadS = Math.max(0, remainingPreloadS - seg.durationS);
        videoSegCount += 1;
        scheduledPrefetchMediaThisTick += 1;
      }

      for (const [repId, repObj] of prefetchNeededInits.entries()) {
        const initMatch = {
          videoId: fVideo.videoId,
          resourceType: 'init',
          representationId: repId
        };
        if (
          !cached(context, initMatch) &&
          !inFlight(context, initMatch) &&
          !actions.some(
            a =>
              a.actionType === ACTION.FETCH_INIT &&
              a.videoId === fVideo.videoId &&
              a.representationId === repId
          )
        ) {
          actions.push(this.makeInit(fVideo.videoId, repObj));
        }
      }
      actions.push(...pendingPrefetchMedia);
    }

    return {
      rule: this.name,
      reason: `archetype=${this.config.archetype ?? 'custom'} qActS=${qActS.toFixed(2)}`,
      actions
    };
  }
}
