// A media segment fails as a whole: choosing another quality must not bypass the wait.
function failureKey(resource) {
  const { videoId, resourceType, mediaType, representationId, segmentIndex } = resource;
  return JSON.stringify([
    videoId,
    resourceType,
    mediaType,
    resourceType === 'media' ? segmentIndex : representationId
  ]);
}

/**
 * How long a resource must wait after a failure that is not retried: the initial wait, doubled
 * with every further failure up to the maximum. A completed request starts over.
 *
 * The request managers keep the waiting resource and list it like a pending retry. ABR rules thus
 * see it as in flight, do not request it, and decide again when the wait ends.
 */
export class SFVFailureBackoff {
  constructor({ initial, max }) {
    this.initial = initial;
    this.max = max;
    this.failures = new Map();
  }
  /** Register a failure and return the wait, in the unit of the configured values. */
  fail(resource) {
    const key = failureKey(resource);
    const failures = (this.failures.get(key) ?? 0) + 1;
    this.failures.set(key, failures);
    return { failures, wait: Math.min(this.initial * 2 ** (failures - 1), this.max) };
  }
  succeed(resource) {
    this.failures.delete(failureKey(resource));
  }
  /** Start over for all resources of a video. */
  forgetVideo(videoId) {
    for (const key of this.failures.keys())
      if (JSON.parse(key)[0] === videoId) this.failures.delete(key);
  }
}
