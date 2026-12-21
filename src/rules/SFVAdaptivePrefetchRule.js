import { ACTION } from '../core/constants.js';
import { BaseSFVRule, bufferedIndices, cached, catalogVideo, inFlight } from './helpers.js';
import {
  assertQualitySelectorConfig,
  QUALITY_SELECTOR_PARAMETERS,
  selectAdaptiveRepresentation
} from './qualitySelector.js';

const EPS = 1e-8;
const DURATION_TOLERANCE_S = 0.05;

/**
 * Seconds-normalized short-form video ABR and multi-clip prefetch rule (`abr.name: "adaptive"`).
 *
 * Expresses active and cross-video preload targets in seconds of media rather than segment counts,
 * supports depth-first or breadth-first lookahead across `preloadHorizonS`, gates and preempts
 * background prefetches by active playable buffer (clamped near clip end), and delegates
 * representation selection to `qualitySelector.js`.
 */
export class SFVAdaptivePrefetchRule extends BaseSFVRule {
  static parameters = {
    activeBufferTargetS: {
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
    preloadHorizonS: {
      type: 'array',
      default: [6, 4, 2, 2],
      unit: 's',
      description:
        'Per-video preload horizon `[s_1, ..., s_N]` in non-negative seconds for the next `N` upcoming videos.'
    },
    prefetchOrder: {
      type: 'string',
      enum: ['depth_first', 'breadth_first'],
      default: 'depth_first',
      description:
        '`depth_first` fills each upcoming video up to its `preloadHorizonS[k]` cap before advancing; `breadth_first` schedules segment `m` across all lookahead videos before segment `m + 1`.'
    },
    gateActiveBufferS: {
      type: 'number',
      min: 0,
      default: 4,
      unit: 's',
      description:
        'Minimum playable buffer on the active video (clamped near clip end) required before admitting new media prefetches.'
    },
    preemptActiveBufferS: {
      type: 'number',
      min: 0,
      default: 2,
      unit: 's',
      description:
        'Active playable buffer threshold (clamped near clip end) below which queued or active media prefetches for future videos are aborted (`0` disables preemption).'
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
    ...QUALITY_SELECTOR_PARAMETERS
  };

  constructor() {
    super('SFVAdaptivePrefetchRule');
  }

  reset(config = {}, seed = 1) {
    super.reset(config, seed);
    const horizon = this.config.preloadHorizonS;
    if (
      !Array.isArray(horizon) ||
      horizon.some(value => typeof value !== 'number' || !Number.isFinite(value) || value < 0) ||
      (this.config.maxPreloadS > 0 && horizon.length === 0)
    ) {
      throw new TypeError(
        'preloadHorizonS must be an array of non-negative numbers (non-empty when maxPreloadS > 0)'
      );
    }
    assertQualitySelectorConfig(this.config);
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
      if (seg.startS <= horizonS + DURATION_TOLERANCE_S) {
        horizonS = Math.max(horizonS, seg.startS + seg.durationS);
      } else {
        break;
      }
    }
    return Math.max(0, horizonS - playheadS);
  }

  chooseRepresentation(video, context, activeBufferS, isPrefetch = false, segmentIndex = null) {
    return selectAdaptiveRepresentation({
      video,
      estimator: this.estimator,
      config: this.config,
      planCapKbps: this.getPlanCapKbps(context),
      activeBufferS,
      isPrefetch,
      segmentIndex
    });
  }

  getSwitchRequest(context) {
    const current = context.getCurrentVideo();
    const video = catalogVideo(context, current.videoId);
    const actions = [];
    const playlist = context.getPlaylistState();
    const futureItems = playlist.items.slice(playlist.currentVideoIndex + 1);
    const futureVideoIds = new Set(futureItems.map(item => item.videoId));
    // Never treat the active video as a future prefetch target when a playlist repeats a videoId.
    futureVideoIds.delete(current.videoId);

    if (!video || video.manifestState === 'UNKNOWN') {
      actions.push(this.makeManifest(current.videoId));
      return { rule: this.name, reason: 'load-active-manifest', actions };
    }
    if (video.manifestState !== 'AVAILABLE') {
      return { rule: this.name, reason: 'wait-active-manifest', actions };
    }

    const playheadS = current.playback.positionS ?? 0;
    const qActS = this.computeActivePlayableSeconds(context, video, playheadS);
    const activeVideoRemainingS = Math.max(0, (video.durationS ?? 0) - playheadS);
    const sequential = this.config.sequentialPacing === true;

    // 1. Preemptive ABORT of in-flight future-video media prefetches when active buffer is low.
    // Clamp near clip end so naturally shrinking remaining duration does not trigger abort loops.
    const preemptThresholdS = this.config.preemptActiveBufferS ?? 0;
    const effectivePreemptS = Math.min(preemptThresholdS, Math.max(0, activeVideoRemainingS - 0.1));
    let emittedAbort = false;
    if (effectivePreemptS > EPS && qActS < effectivePreemptS - EPS) {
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

    // 2. Append next cached segment of the active video.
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

    // 3. Active video media scheduling under seconds budget (`activeBufferTargetS`).
    const activeTargetS = Math.max(0.5, this.config.activeBufferTargetS ?? 8.0);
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

    // 4. Multi-video prefetch scheduling under `maxPreloadS` and `preloadHorizonS`.
    const maxPreloadS = this.config.maxPreloadS ?? 0;
    const horizon = this.config.preloadHorizonS ?? [];
    if (maxPreloadS <= EPS || horizon.length === 0 || futureItems.length === 0 || emittedAbort) {
      return { rule: this.name, reason: `active-only qActS=${qActS.toFixed(2)}`, actions };
    }

    const candidates = futureItems
      .slice(0, horizon.length)
      .map((item, idx) => ({ videoId: item.videoId, capS: horizon[idx] }))
      .filter(entry => entry.videoId !== current.videoId && entry.capS > EPS);

    for (const entry of candidates) {
      const fVideo = catalogVideo(context, entry.videoId);
      if (
        fVideo?.manifestState === 'UNKNOWN' &&
        !actions.some(a => a.videoId === entry.videoId && a.actionType === ACTION.FETCH_MANIFEST)
      ) {
        actions.push(this.makeManifest(entry.videoId));
      }
    }

    const gateS = this.config.gateActiveBufferS ?? 0;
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

    const occupiedByVideo = new Map();
    let totalOccupiedPreloadS = 0;
    let futureMediaInFlightCount = 0;
    for (const futureId of futureVideoIds) {
      const occupiedS = videoOccupiedSeconds(catalogVideo(context, futureId));
      occupiedByVideo.set(futureId, occupiedS);
      totalOccupiedPreloadS += occupiedS;
      futureMediaInFlightCount += context
        .getInFlightRequests()
        .filter(
          req => req.resource?.videoId === futureId && req.resource?.resourceType === 'media'
        ).length;
    }

    let remainingPreloadS = Math.max(0, maxPreloadS - totalOccupiedPreloadS);
    let scheduledPrefetchMediaThisTick = 0;
    const maxPrefetchInFlight = sequential
      ? Math.max(1, this.config.maxPrefetchInFlight ?? 1)
      : Infinity;

    const fitsPrefetchBudgets = (videoPreloadedS, perVideoCapS, segDurationS) => {
      if (segDurationS > remainingPreloadS + DURATION_TOLERANCE_S) return false;
      if (videoPreloadedS <= EPS) return true;
      return videoPreloadedS + segDurationS <= perVideoCapS + DURATION_TOLERANCE_S;
    };

    const ensureInitScheduled = (videoId, repObj) => {
      const initMatch = { videoId, resourceType: 'init', representationId: repObj.id };
      if (
        !cached(context, initMatch) &&
        !inFlight(context, initMatch) &&
        !actions.some(
          a =>
            a.actionType === ACTION.FETCH_INIT &&
            a.videoId === videoId &&
            a.representationId === repObj.id
        )
      ) {
        actions.push(this.makeInit(videoId, repObj));
      }
    };

    if (this.config.prefetchOrder === 'breadth_first') {
      const maxSegments = candidates.reduce((maxLen, entry) => {
        const fVideo = catalogVideo(context, entry.videoId);
        const len = fVideo?.representations?.video?.[0]?.segments?.length ?? 0;
        return Math.max(maxLen, len);
      }, 0);

      for (let roundIdx = 0; roundIdx < maxSegments; roundIdx++) {
        if (remainingPreloadS <= EPS) break;
        if (futureMediaInFlightCount + scheduledPrefetchMediaThisTick >= maxPrefetchInFlight) break;
        for (const entry of candidates) {
          if (remainingPreloadS <= EPS) break;
          if (futureMediaInFlightCount + scheduledPrefetchMediaThisTick >= maxPrefetchInFlight) {
            break;
          }
          const fVideo = catalogVideo(context, entry.videoId);
          if (!fVideo || fVideo.manifestState !== 'AVAILABLE') continue;
          const videoPreloadedS = occupiedByVideo.get(fVideo.videoId) ?? 0;
          if (videoPreloadedS >= entry.capS - EPS) continue;

          const fRep = this.chooseRepresentation(fVideo, context, qActS, true, roundIdx);
          if (!fRep || roundIdx >= fRep.segments.length) continue;
          const seg = fRep.segments[roundIdx];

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
          if (!fitsPrefetchBudgets(videoPreloadedS, entry.capS, seg.durationS)) {
            continue;
          }

          ensureInitScheduled(fVideo.videoId, fRep);
          actions.push(this.makeMedia(fVideo.videoId, fRep, seg.index));
          occupiedByVideo.set(fVideo.videoId, videoPreloadedS + seg.durationS);
          remainingPreloadS = Math.max(0, remainingPreloadS - seg.durationS);
          scheduledPrefetchMediaThisTick += 1;
        }
      }
      return {
        rule: this.name,
        reason: `breadth_first qActS=${qActS.toFixed(2)}`,
        actions
      };
    }

    for (const entry of candidates) {
      if (remainingPreloadS <= EPS) break;
      if (futureMediaInFlightCount + scheduledPrefetchMediaThisTick >= maxPrefetchInFlight) break;
      const fVideo = catalogVideo(context, entry.videoId);
      if (!fVideo || fVideo.manifestState !== 'AVAILABLE') continue;
      let videoPreloadedS = occupiedByVideo.get(fVideo.videoId) ?? 0;
      if (videoPreloadedS >= entry.capS - EPS) continue;

      const fRep = this.chooseRepresentation(fVideo, context, qActS, true);
      if (!fRep) continue;
      const pendingPrefetchMedia = [];
      const prefetchNeededInits = new Map();

      for (const seg of fRep.segments) {
        if (remainingPreloadS <= EPS) break;
        if (videoPreloadedS >= entry.capS - EPS) break;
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
        if (futureMediaInFlightCount + scheduledPrefetchMediaThisTick >= maxPrefetchInFlight) {
          break;
        }
        if (!fitsPrefetchBudgets(videoPreloadedS, entry.capS, seg.durationS)) {
          break;
        }
        const fSegRep = this.chooseRepresentation(fVideo, context, qActS, true, seg.index) ?? fRep;
        prefetchNeededInits.set(fSegRep.id, fSegRep);
        pendingPrefetchMedia.push(this.makeMedia(fVideo.videoId, fSegRep, seg.index));
        videoPreloadedS += seg.durationS;
        occupiedByVideo.set(fVideo.videoId, videoPreloadedS);
        remainingPreloadS = Math.max(0, remainingPreloadS - seg.durationS);
        scheduledPrefetchMediaThisTick += 1;
      }

      for (const repObj of prefetchNeededInits.values()) {
        ensureInitScheduled(fVideo.videoId, repObj);
      }
      actions.push(...pendingPrefetchMedia);
    }

    return {
      rule: this.name,
      reason: `depth_first qActS=${qActS.toFixed(2)}`,
      actions
    };
  }
}
