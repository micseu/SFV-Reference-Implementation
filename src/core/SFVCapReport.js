/**
 * VQEG CAP telemetry report (pilot ``CapReport`` / ``cap_reports`` IPC).
 * Reports are event-driven: ``SFVCapReportEmitter`` emits on stall edges, video switches,
 * buffer threshold crossings and when the UE starts or stops waiting for data, at most once per
 * ``minIntervalS`` of session time per UE.
 *
 * ``is_stalled`` is true whenever playback waits for data, also before the first frame of a video.
 * ``is_starting_up`` tells the two apart: it is true only while the current video has not started.
 *
 * Besides the playback state, a report says how much data the UE still waits for
 * (``open_request_count``, ``outstanding_request_bytes``) and how much of the next videos is
 * already cached (``prefetched_next_videos_s``). An L3 network controller needs these to tell a
 * UE that is about to need data from one that has a low buffer but nothing left to fetch.
 */

import { PARAMETER_DEFAULTS } from './SFVParameters.js';

const EPS = 1e-8;

export const DEFAULT_CAP_BUFFER_DELTA_S = PARAMETER_DEFAULTS.capReport.bufferDeltaS;
export const DEFAULT_CAP_MIN_INTERVAL_S = PARAMETER_DEFAULTS.capReport.minIntervalS;

export function countSwipesInWindow(userEvents, timeS, windowS = 1, eps = EPS) {
  if (!Array.isArray(userEvents)) return 0;
  return userEvents.filter(
    event =>
      event?.eventType === 'SWIPE' &&
      Number.isFinite(event.time) &&
      event.time > timeS - windowS &&
      event.time <= timeS + eps
  ).length;
}

// Requests that still wait for bytes. CANCELLING requests no longer count as demand.
const OPEN_REQUEST_STATES = new Set(['CREATED', 'QUEUED', 'ACTIVE']);

/**
 * Number of open requests and the bytes they still need. Unknown sizes count as 0 bytes.
 * @param {object[]} requests request records as returned by the request manager's ``list()``
 */
export function openRequestDemand(requests) {
  let openRequestCount = 0;
  let outstandingRequestBytes = 0;
  for (const request of requests ?? []) {
    // A failed resource that waits before its next request needs no capacity yet.
    if (!OPEN_REQUEST_STATES.has(request?.state) || request.failureBackoff) continue;
    openRequestCount += 1;
    const total = request.bytesTotal ?? request.resource?.bytesTotal;
    if (Number.isFinite(total)) {
      outstandingRequestBytes += Math.max(0, total - (request.bytesDelivered ?? 0));
    }
  }
  return { openRequestCount, outstandingRequestBytes };
}

/**
 * Seconds of media cached for the videos after the current one in the playlist. A segment that is
 * cached in several representations counts once.
 * @param {{ cachedResources: object[], playlist: object[], currentVideoIndex: number }} args
 */
export function prefetchedNextVideosSeconds({ cachedResources, playlist, currentVideoIndex }) {
  const upcomingVideoIds = new Set(
    (playlist ?? []).slice((currentVideoIndex ?? 0) + 1).map(item => item.videoId)
  );
  const counted = new Set();
  let seconds = 0;
  for (const item of cachedResources ?? []) {
    const resource = item?.resource ?? item;
    if (resource?.resourceType !== 'media' || !upcomingVideoIds.has(resource.videoId)) continue;
    if ((resource.mediaType ?? 'video') !== 'video') continue;
    const key = `${resource.videoId}/${resource.segmentIndex}`;
    if (counted.has(key) || !Number.isFinite(resource.durationS)) continue;
    counted.add(key);
    seconds += resource.durationS;
  }
  return seconds;
}

function playableBufferSeconds(playback) {
  const positionS = playback.positionS ?? 0;
  if (typeof playback.bufferEnd === 'function') {
    return Math.max(0, playback.bufferEnd() - positionS);
  }
  const snap = typeof playback.snapshot === 'function' ? playback.snapshot() : playback;
  const ranges = snap.bufferRanges ?? [];
  const bufferEnd = ranges.length
    ? Math.max(...ranges.map(range => range.endS ?? range.end ?? 0))
    : 0;
  return Math.max(0, bufferEnd - (snap.positionS ?? positionS));
}

function stallFlag(playback) {
  if (typeof playback.stalled === 'boolean') return playback.stalled;
  if (typeof playback.snapshot === 'function') return !!playback.snapshot().stalled;
  return false;
}

// True while the current video waits for its first frame; null if the playback does not say
function startupFlag(playback, playbackStarted) {
  if (typeof playbackStarted === 'boolean') return !playbackStarted;
  if (typeof playback.started === 'boolean') return !playback.started;
  if (typeof playback.snapshot === 'function') {
    const started = playback.snapshot().started;
    if (typeof started === 'boolean') return !started;
  }
  return null;
}

function currentVideoId(playback) {
  if (playback.videoId != null && playback.videoId !== '') return String(playback.videoId);
  if (typeof playback.snapshot === 'function') {
    const id = playback.snapshot().videoId;
    return id == null ? '' : String(id);
  }
  return '';
}

/**
 * ``requests`` and ``cachedResources`` with ``playlist`` and ``currentVideoIndex`` are optional.
 * Without them, the demand and prefetch fields are ``null`` (unknown), never a made-up 0.
 * ``playbackStarted`` overrides ``playback.started`` for players that track it elsewhere.
 * @param {{ timeS: number, playback: object, playbackStarted?: boolean | null,
 *   userEvents?: object[], swipeWindowS?: number, requests?: object[] | null,
 *   cachedResources?: object[] | null, playlist?: object[] | null,
 *   currentVideoIndex?: number | null }} args
 */
export function buildCapReportFromSession({
  timeS,
  playback,
  playbackStarted = null,
  userEvents = [],
  swipeWindowS = 1,
  requests = null,
  cachedResources = null,
  playlist = null,
  currentVideoIndex = null
}) {
  if (!Number.isFinite(timeS) || timeS < 0)
    throw new TypeError('buildCapReportFromSession: invalid timeS');
  if (!playback || typeof playback !== 'object')
    throw new TypeError('buildCapReportFromSession: playback required');
  return Object.freeze({
    time_s: timeS,
    is_stalled: stallFlag(playback),
    is_starting_up: stallFlag(playback) ? startupFlag(playback, playbackStarted) : false,
    playable_buffer_s: playableBufferSeconds(playback),
    current_video_id: currentVideoId(playback),
    swipe_rate_per_s: countSwipesInWindow(userEvents, timeS, swipeWindowS),
    ...demandFields(requests),
    prefetched_next_videos_s:
      cachedResources == null || playlist == null
        ? null
        : prefetchedNextVideosSeconds({ cachedResources, playlist, currentVideoIndex })
  });
}

function demandFields(requests) {
  if (requests == null) return { open_request_count: null, outstanding_request_bytes: null };
  const { openRequestCount, outstandingRequestBytes } = openRequestDemand(requests);
  return {
    open_request_count: openRequestCount,
    outstanding_request_bytes: outstandingRequestBytes
  };
}

/**
 * Per-UE CAP report gate. Changes are compared with the last emitted report, so a transition
 * suppressed by the rate limit is emitted (coalesced) at the first poll after the window reopens.
 */
export class SFVCapReportEmitter {
  constructor({
    bufferDeltaS = DEFAULT_CAP_BUFFER_DELTA_S,
    minIntervalS = DEFAULT_CAP_MIN_INTERVAL_S
  } = {}) {
    if (!Number.isFinite(bufferDeltaS) || bufferDeltaS <= 0) {
      throw new TypeError('SFVCapReportEmitter: bufferDeltaS must be positive');
    }
    if (!Number.isFinite(minIntervalS) || minIntervalS < 0) {
      throw new TypeError('SFVCapReportEmitter: minIntervalS must be non-negative');
    }
    this.bufferDeltaS = bufferDeltaS;
    this.minIntervalS = minIntervalS;
    this.lastReport = null;
  }

  hasTransition(report) {
    const last = this.lastReport;
    if (last == null) return true;
    const hasOpenRequests = (report.open_request_count ?? 0) > 0;
    const hadOpenRequests = (last.open_request_count ?? 0) > 0;
    return (
      report.is_stalled !== last.is_stalled ||
      report.is_starting_up !== last.is_starting_up ||
      report.current_video_id !== last.current_video_id ||
      Math.abs(report.playable_buffer_s - last.playable_buffer_s) >= this.bufferDeltaS - EPS ||
      hasOpenRequests !== hadOpenRequests ||
      Math.abs((report.prefetched_next_videos_s ?? 0) - (last.prefetched_next_videos_s ?? 0)) >=
        this.bufferDeltaS - EPS
    );
  }

  /** Returns the report to emit, or null. ``force`` bypasses the rate limit (final drain). */
  poll(report, { force = false } = {}) {
    if (!this.hasTransition(report)) return null;
    if (
      !force &&
      this.lastReport != null &&
      report.time_s - this.lastReport.time_s < this.minIntervalS - EPS
    )
      return null;
    this.lastReport = report;
    return report;
  }
}
