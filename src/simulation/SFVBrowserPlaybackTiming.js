/**
 * Extract browser *platform timing* for a trace-conditioned replay. The inputs
 * are slot readiness, media-event latency and timeupdate dispatch times, never
 * recorded quality choices, positions, throughput estimates or rule actions.
 * The DES still advances its own playback clock and cannot play before bytes exist.
 */
export function extractBrowserPlaybackTiming(browser, playlist) {
  const events = browser?.events;
  if (!Array.isArray(events))
    throw new TypeError('Full browser events required for playback timing');
  const videos = {};
  const valid = number => typeof number === 'number' && Number.isFinite(number) && number >= 0;
  for (const videoId of playlist) {
    // The user opens the first video by starting the session and every other one by swiping to it.
    // Not VIDEO_ACTIVATED: earlier browser recordings logged it only once the slot was ready.
    const opened = events.find(e =>
      videoId === playlist[0]
        ? e.eventType === 'SESSION_STARTED'
        : e.eventType === 'SWIPE' && e.toVideoId === videoId
    );
    const slot = events.find(e => e.videoId === videoId && e.eventType === 'PLAYBACK_SLOT_READY');
    const append = events.find(
      e => e.videoId === videoId && e.eventType === 'RESOURCE_APPENDED' && e.segmentIndex === 0
    );
    const start = events.find(e => e.videoId === videoId && e.eventType === 'PLAYBACK_STARTED');
    if (!valid(opened?.time))
      throw new TypeError(
        `Incomplete browser playback timing for ${videoId}: the session never reached this video`
      );
    const required = {
      PLAYBACK_SLOT_READY: slot,
      'RESOURCE_APPENDED for segment 0': append,
      PLAYBACK_STARTED: start
    };
    const missing = Object.keys(required).filter(name => !valid(required[name]?.time));
    if (missing.length)
      throw new TypeError(
        `Incomplete browser playback timing for ${videoId}: no ${missing.join(', ')}`
      );
    if (slot.time + 1e-8 < opened.time || start.time + 1e-8 < append.time)
      throw new TypeError(
        `Noncausal browser playback timing for ${videoId}: opened ${opened.time} s, slot ready ${slot.time} s, appended ${append.time} s, started ${start.time} s`
      );
    const samples = events.filter(
      e =>
        e.videoId === videoId &&
        e.eventType === 'PLAYBACK_POSITION_SAMPLE' &&
        valid(e.time) &&
        e.time > start.time + 1e-5
    );
    if (!samples.length)
      throw new TypeError(`No HTMLMediaElement timeupdate samples for ${videoId}`);
    const offsets = [...new Set(samples.map(e => Math.round((e.time - start.time) * 1e6) / 1e6))];
    if (offsets.some((t, i) => !valid(t) || t > 1e5 || (i > 0 && t <= offsets[i - 1]))) {
      throw new TypeError(`Invalid playback sample schedule for ${videoId}`);
    }
    // Start is gated on actual segment availability; a measured post-append
    // latency is a browser platform input, not a forced absolute start time.
    const recoveries = events.filter(
      e => e.videoId === videoId && e.eventType === 'STALL_RECOVERED'
    );
    const recoveryDelays = recoveries.map(e => {
      const preceding = events
        .filter(
          a =>
            a.videoId === videoId && a.eventType === 'RESOURCE_APPENDED' && a.time <= e.time + 1e-8
        )
        .at(-1);
      return preceding ? Math.max(0, e.time - preceding.time) : 0;
    });
    videos[videoId] = {
      slotReadyAtS: slot.time,
      startupDelayS: Math.max(0, start.time - append.time),
      recoveryDelayS: recoveryDelays.length ? recoveryDelays[0] : 0,
      sampleOffsetsS: offsets
    };
  }
  return { mode: 'browser-platform-trace', videos };
}
