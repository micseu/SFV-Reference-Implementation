import { PARAMETER_DEFAULTS } from '../core/SFVParameters.js';

/**
 * Deterministic EWMA estimator aligned with dash.js 5.2.x defaults:
 * fast/slow half-lives 3s/8s, weight=0.0015*downloadTimeMs, safety factor 0.9.
 * By default samples use application bytes after first byte (`includeTtfb: false`); setting
 * `includeTtfb: true` measures turnaround from request start (`endTime - startTime`).
 */
export class DashStyleThroughputEstimator {
  constructor(config = {}) {
    this.reset(config);
  }
  reset(config = {}) {
    this.config = { ...PARAMETER_DEFAULTS.throughput, ...config };
    this.state = { fastEstimate: 0, slowEstimate: 0, totalWeight: 0, samples: [] };
  }
  addCompletedRequest(req) {
    if (req.resource?.resourceType !== 'media' || !Number.isFinite(req.endTime)) return;
    const startT = this.config.includeTtfb
      ? Number.isFinite(req.startTime)
        ? req.startTime
        : req.firstByteTime
      : req.firstByteTime;
    if (!Number.isFinite(startT)) return;
    const dtMs = Math.max((req.endTime - startT) * 1000, 1);
    const bytes = req.finalBytesDelivered ?? req.bytesDelivered ?? 0;
    if (bytes <= 0) return;
    const value = Math.round((8 * bytes) / dtMs); // kbit/s
    const weight = this.config.weightFactor * dtMs;
    const fastAlpha = Math.pow(0.5, weight / this.config.fastHalfLifeS);
    const slowAlpha = Math.pow(0.5, weight / this.config.slowHalfLifeS);
    this.state.fastEstimate = (1 - fastAlpha) * value + fastAlpha * this.state.fastEstimate;
    this.state.slowEstimate = (1 - slowAlpha) * value + slowAlpha * this.state.slowEstimate;
    this.state.totalWeight += weight;
    this.state.samples.push({ value, downloadTimeMs: dtMs, bytes });
    if (this.state.samples.length > 20) this.state.samples.shift();
  }
  getAverageKbps() {
    const w = this.state.totalWeight;
    if (w <= 0) return NaN;
    const fast = this.state.fastEstimate / (1 - Math.pow(0.5, w / this.config.fastHalfLifeS));
    const slow = this.state.slowEstimate / (1 - Math.pow(0.5, w / this.config.slowHalfLifeS));
    return Math.min(fast, slow);
  }
  getOptimisticKbps() {
    const w = this.state.totalWeight;
    if (w <= 0) return NaN;
    const fast = this.state.fastEstimate / (1 - Math.pow(0.5, w / this.config.fastHalfLifeS));
    const slow = this.state.slowEstimate / (1 - Math.pow(0.5, w / this.config.slowHalfLifeS));
    return Math.max(fast, slow);
  }
  getSafeKbps() {
    const x = this.getAverageKbps();
    return Number.isFinite(x) ? x * this.config.safetyFactor : NaN;
  }
  getState() {
    return structuredClone({ config: this.config, state: this.state });
  }
  setState(s) {
    this.config = structuredClone(s.config);
    this.state = structuredClone(s.state);
  }
}
