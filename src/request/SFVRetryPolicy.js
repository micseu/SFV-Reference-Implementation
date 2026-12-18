import { PARAMETERS, PARAMETER_DEFAULTS } from '../core/SFVParameters.js';

/**
 * Retry transport failures only. Cache rejection and playback errors are NOT network failures.
 * The configuration is in seconds; real-time callers get the delay in milliseconds.
 */
export function normalizeRetryPolicy(config = {}, unit = 'ms') {
  const defaults = PARAMETER_DEFAULTS.requestRetry;
  const maxRetries = config.maxRetries ?? defaults.maxRetries;
  const delay =
    unit === 'ms'
      ? (config.delayMs ?? (config.delayS ?? defaults.delayS) * 1000)
      : (config.delayS ?? defaults.delayS);
  const factor = unit === 'ms' ? 1000 : 1;
  const backoff = {
    initial: (config.failureBackoffS ?? defaults.failureBackoffS) * factor,
    max: (config.failureBackoffMaxS ?? defaults.failureBackoffMaxS) * factor
  };
  if (
    !Number.isSafeInteger(maxRetries) ||
    maxRetries < 0 ||
    maxRetries > PARAMETERS.requestRetry.maxRetries.max ||
    [delay, backoff.initial, backoff.max].some(value => !Number.isFinite(value) || value < 0)
  ) {
    throw new TypeError('Invalid retry maxRetries, delay or failure backoff');
  }
  return { maxRetries, delay, backoff };
}
export function isRetryableHttpError(error) {
  const message = String(error?.message ?? error);
  const match = /\bHTTP\s+(\d{3})\b/.exec(message);
  if (match) return [408, 429].includes(Number(match[1])) || Number(match[1]) >= 500;
  return !/AbortError|aborted|INVALID|parse|manifest profile|representation/i.test(message);
}
