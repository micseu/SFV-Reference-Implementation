import { PARAMETER_DEFAULTS } from './SFVParameters.js';

/** Apply scheduling defaults. `maxConcurrentRequests: null` means unlimited, as in JSON experiments. */
export function normalizeSchedulingConfig(scheduling = {}) {
  const normalized = {
    ...PARAMETER_DEFAULTS.scheduling,
    ...scheduling
  };
  // JSON cannot express Infinity, so experiment files use null for "no limit".
  normalized.maxConcurrentRequests ??= PARAMETER_DEFAULTS.scheduling.maxConcurrentRequests;
  if (typeof normalized.swipeCancellation !== 'boolean') {
    throw new TypeError('scheduling.swipeCancellation must be true or false');
  }
  if (
    normalized.maxConcurrentRequests !== Infinity &&
    (!Number.isSafeInteger(normalized.maxConcurrentRequests) ||
      normalized.maxConcurrentRequests < 1)
  ) {
    throw new TypeError('scheduling.maxConcurrentRequests must be a positive integer or Infinity');
  }
  return normalized;
}
