const SELECTORS = ['videoId', 'resourceType', 'representationId', 'segmentIndex'];

/**
 * Failure reason of the first configured fault that matches a request, or null. Omitted selectors
 * match everything; `attempt` counts from 0, the request before any retry. The transfer itself is
 * not shortened: a matching request is delivered and then fails.
 */
export function injectedFailure(faults, request) {
  const fault = faults.find(
    f =>
      SELECTORS.every(key => f[key] === undefined || f[key] === request.resource?.[key]) &&
      (f.attempt === undefined || f.attempt === (request.retryAttempt ?? 0))
  );
  return fault ? (fault.reason ?? 'INJECTED_FAILURE') : null;
}
