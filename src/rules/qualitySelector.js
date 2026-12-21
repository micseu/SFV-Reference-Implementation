import { PARAMETER_DEFAULTS } from '../core/SFVParameters.js';

/** Parameters controlling rate-based representation selection in `selectAdaptiveRepresentation`. */
export const QUALITY_SELECTOR_PARAMETERS = {
  throughputEstimate: {
    type: 'string',
    enum: ['conservative', 'optimistic'],
    default: 'conservative',
    description:
      'Throughput estimate from the dual-EWMA estimator: `conservative` uses `min(fast, slow)` and `optimistic` uses `max(fast, slow)`.'
  },
  bufferSafetyRange: {
    type: 'range',
    unit: '1',
    description:
      'Optional `[minFactor, maxFactor]` throughput multiplier ramped linearly across `bufferSafetyWindowS`. Without it, `throughput.safetyFactor` applies.'
  },
  bufferSafetyWindowS: {
    type: 'range',
    default: [2, 6],
    unit: 's',
    description:
      'Active playable buffer window `[lowS, highS]` over which `bufferSafetyRange` ramps from its floor to its ceiling.'
  },
  prefetchScale: {
    type: 'number',
    exclusiveMin: 0,
    max: 1,
    default: 0.75,
    description: 'Additional throughput budget multiplier applied to background prefetch requests.'
  },
  firstSegmentLowestRung: {
    type: 'boolean',
    default: false,
    description:
      'Always select the lowest-bitrate representation (subject to plan cap) for segment 0 of a video.'
  },
  coldStartMaxVmaf: {
    type: 'number',
    min: 0,
    max: 100,
    description:
      'Maximum representation VMAF (or synthesized position proxy when the catalogue has no VMAF metadata) before the first throughput sample.'
  },
  activeMaxVmaf: {
    type: 'number',
    min: 0,
    max: 100,
    description:
      'Optional VMAF ceiling for active-video media requests (using a position proxy when the catalogue lacks VMAF metadata).'
  },
  prefetchMaxVmaf: {
    type: 'number',
    min: 0,
    max: 100,
    description:
      'Optional VMAF ceiling for background prefetch requests (using a position proxy when the catalogue lacks VMAF metadata).'
  }
};

/** Validate range bounds of `QUALITY_SELECTOR_PARAMETERS` that `SFVParameters.js` leaves to the rule. */
export function assertQualitySelectorConfig(config) {
  if (config.bufferSafetyRange !== undefined) {
    const [low, high] = config.bufferSafetyRange;
    if (!(low > 0 && high <= 2 && low <= high)) {
      throw new TypeError('bufferSafetyRange must satisfy 0 < minFactor <= maxFactor <= 2');
    }
  }
  if (config.bufferSafetyWindowS !== undefined) {
    const [lowS, highS] = config.bufferSafetyWindowS;
    if (!(lowS >= 0 && highS > lowS)) {
      throw new TypeError('bufferSafetyWindowS must satisfy 0 <= lowS < highS');
    }
  }
}

/**
 * Effective VMAF score of `rep` at sorted ladder index `index` of `ladderLength`.
 * Catalogues without `targetVmaf` or `vmaf` fall back to a monotonic `[50, 90]` position proxy so
 * `coldStartMaxVmaf`, `activeMaxVmaf`, and `prefetchMaxVmaf` still bound ladder selection.
 */
export function representationVmafScore(rep, index, ladderLength) {
  if (Number.isFinite(rep.targetVmaf)) return rep.targetVmaf;
  if (Number.isFinite(rep.vmaf)) return rep.vmaf;
  if (ladderLength <= 1) return 50;
  return 50 + (40 * index) / (ladderLength - 1);
}

/**
 * Select a video representation for active playback or background prefetching under a unified
 * throughput-and-buffer rate-modulation model, L1 plan-rate ceiling, and optional VMAF caps.
 */
export function selectAdaptiveRepresentation({
  video,
  estimator,
  config,
  planCapKbps = Number.NaN,
  activeBufferS = 0,
  isPrefetch = false,
  segmentIndex = null
}) {
  const reps = (video?.representations?.video ?? [])
    .slice()
    .sort((a, b) => a.bitrateKbps - b.bitrateKbps);
  if (!reps.length) return null;

  const vmafById = new Map(
    reps.map((rep, idx) => [rep.id, representationVmafScore(rep, idx, reps.length)])
  );

  // Enforce L1 plan-rate ceiling unconditionally, including on cold start.
  let candidates = reps;
  if (Number.isFinite(planCapKbps)) {
    const underPlan = candidates.filter(rep => rep.bitrateKbps <= planCapKbps);
    candidates = underPlan.length ? underPlan : [reps[0]];
  }

  if (config.firstSegmentLowestRung === true && segmentIndex === 0) {
    return candidates[0];
  }

  const maxVmaf = isPrefetch ? config.prefetchMaxVmaf : config.activeMaxVmaf;
  if (Number.isFinite(maxVmaf)) {
    const underVmaf = candidates.filter(rep => vmafById.get(rep.id) <= maxVmaf + 0.5);
    candidates = underVmaf.length ? underVmaf : [candidates[0]];
  }

  const rawThroughputKbps =
    config.throughputEstimate === 'optimistic'
      ? estimator.getOptimisticKbps()
      : estimator.getAverageKbps();

  if (!Number.isFinite(rawThroughputKbps)) {
    if (Number.isFinite(planCapKbps) && config.usePlanOnColdStart === true) {
      return candidates.at(-1);
    }
    if (Number.isFinite(config.coldStartMaxVmaf)) {
      const underCold = candidates.filter(
        rep => vmafById.get(rep.id) <= config.coldStartMaxVmaf + 0.5
      );
      if (underCold.length) return underCold.at(-1);
    }
    return candidates[0];
  }

  let safetyMultiplier;
  if (Array.isArray(config.bufferSafetyRange)) {
    const [minFactor, maxFactor] = config.bufferSafetyRange;
    const [lowS, highS] = config.bufferSafetyWindowS ?? [2, 6];
    if (activeBufferS <= lowS) safetyMultiplier = minFactor;
    else if (activeBufferS >= highS) safetyMultiplier = maxFactor;
    else {
      safetyMultiplier =
        minFactor + ((maxFactor - minFactor) * (activeBufferS - lowS)) / (highS - lowS);
    }
  } else {
    safetyMultiplier = estimator.config?.safetyFactor ?? PARAMETER_DEFAULTS.throughput.safetyFactor;
  }

  if (isPrefetch && Number.isFinite(config.prefetchScale)) {
    safetyMultiplier *= config.prefetchScale;
  }

  let budgetKbps = rawThroughputKbps * safetyMultiplier;
  if (Number.isFinite(planCapKbps)) {
    budgetKbps = Math.min(budgetKbps, planCapKbps);
  }
  return candidates.filter(rep => rep.bitrateKbps <= budgetKbps).at(-1) ?? candidates[0];
}
