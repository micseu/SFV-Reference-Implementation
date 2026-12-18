import { resolveUserInteractions } from '../simulation/generators/SFVGenerators.js';

/**
 * Wall-clock executor for the same session-relative swipe trace used by DES. Without a model it
 * only ends the session. `onEnd` receives the termination reason.
 */
export class SFVBrowserUserAutomation {
  constructor({
    model = null,
    playlistLength,
    sessionDurationS = null,
    terminationReason = 'session_end',
    seed = 1,
    now = () => performance.now() / 1000,
    onSwipe,
    onEnd,
    onObservation = () => {}
  }) {
    if (typeof onSwipe !== 'function' || typeof onEnd !== 'function')
      throw new TypeError('Automation callbacks required');
    if (sessionDurationS !== null && (!Number.isFinite(sessionDurationS) || sessionDurationS < 0))
      throw new TypeError('Invalid session duration');
    this.model = structuredClone(model);
    this.now = now;
    this.onSwipe = onSwipe;
    this.onEnd = onEnd;
    this.onObservation = onObservation;
    this.sessionDurationS = sessionDurationS;
    this.terminationReason = terminationReason;
    this.swipeTimesS = model
      ? resolveUserInteractions(model, {
          seed,
          maxSwipes: Math.max(0, playlistLength - 1),
          horizonS: sessionDurationS ?? Infinity
        })
      : [];
    const endAction = terminationReason === 'session_end' ? 'SESSION_END' : 'EXPERIMENT_CUTOFF';
    this.plannedEvents = [
      ...this.swipeTimesS.map(t => ({ atS: t, action: 'SWIPE_NEXT' })),
      ...(sessionDurationS === null ? [] : [{ atS: sessionDurationS, action: endAction }])
    ].sort((a, b) => a.atS - b.atS);
    this.executedEvents = [];
    this.timers = [];
    this.running = false;
  }
  start() {
    if (this.running) throw new Error('Automation already started');
    this.running = true;
    this.startTimeS = this.now();
    for (const event of this.plannedEvents) {
      const timer = setTimeout(
        () => {
          if (!this.running) return;
          const actualAtS = this.now() - this.startTimeS;
          const result = { ...event, actualAtS, driftS: actualAtS - event.atS };
          this.executedEvents.push(result);
          this.onObservation(result);
          if (event.action === 'SWIPE_NEXT')
            Promise.resolve(this.onSwipe()).catch(error =>
              this.onObservation({
                ...result,
                action: 'AUTOMATION_ERROR',
                error: error.message
              })
            );
          else {
            this.stop();
            this.onEnd(this.terminationReason);
          }
        },
        Math.max(0, (this.startTimeS + event.atS - this.now()) * 1000)
      );
      this.timers.push(timer);
    }
    return this;
  }
  stop() {
    this.running = false;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }
  snapshot() {
    return {
      model: structuredClone(this.model),
      plannedEvents: structuredClone(this.plannedEvents),
      executedEvents: structuredClone(this.executedEvents)
    };
  }
}
