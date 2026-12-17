import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openRequestDemand } from '../src/core/SFVCapReport.js';
import { SFVBrowserMediaCatalog } from '../src/dashjs/SFVBrowserMediaCatalog.js';
import { SFVBrowserRequestManager } from '../src/dashjs/SFVBrowserRequestManager.js';
import { SFVSegmentStore } from '../src/media/SFVSegmentStore.js';
import { SFVFailureBackoff } from '../src/request/SFVFailureBackoff.js';
import { getRule } from '../src/rules/registry.js';
import { SFVSharedNetworkTransport } from '../src/simulation/SFVSharedNetworkTransport.js';
import { SFVSimulationRunner } from '../src/simulation/SFVSimulationRunner.js';

const dataset = JSON.parse(
  fs.readFileSync(new URL('../fixtures/content/content.json', import.meta.url), 'utf8')
);
function simulate(abr, fault, config = {}) {
  const Rule = getRule(abr);
  const runner = new SFVSimulationRunner({
    dataset,
    network: { faults: fault ? [fault] : [] },
    sessions: [{ ruleFactory: () => new Rule(), config: { maxTimeS: 30, ...config } }]
  });
  return runner.run()[0];
}
const ofState = (result, state) => result.requests.filter(request => request.state === state);
const started = result =>
  result.events.filter(e => e.eventType === 'PLAYBACK_STARTED').map(e => e.videoId);
/** Seconds between the end of each failure and the next request of the same resource. */
function waits(result) {
  const failed = ofState(result, 'FAILED');
  return failed.slice(1).map((request, i) => request.startTime - failed[i].endTime);
}

test('waits double up to the maximum, per segment and not per quality', () => {
  const backoff = new SFVFailureBackoff({ initial: 0.5, max: 8 });
  const segment = representationId => ({
    videoId: 'v1',
    resourceType: 'media',
    mediaType: 'video',
    representationId,
    segmentIndex: 3
  });
  const wait = resource => backoff.fail(resource).wait;
  assert.deepEqual(
    ['0', '1', '0', '2', '0', '0'].map(id => wait(segment(id))),
    [0.5, 1, 2, 4, 8, 8]
  );
  assert.equal(wait({ ...segment('0'), segmentIndex: 4 }), 0.5);
  backoff.succeed(segment('1'));
  assert.equal(wait(segment('0')), 0.5);
  backoff.forgetVideo('v1');
  assert.equal(wait({ ...segment('0'), segmentIndex: 4 }), 0.5);
});

for (const abr of ['current', 'prefetch']) {
  for (const selector of [
    { resourceType: 'media', segmentIndex: 1 },
    // Only one quality fails; the others wait separately.
    { resourceType: 'init', representationId: dataset.videos[0].representations.video[0].id },
    { resourceType: 'manifest' }
  ]) {
    test(`${abr}: a permanently failing ${selector.resourceType} is requested with growing waits`, () => {
      const result = simulate(abr, { videoId: 'v1', ...selector });
      const actual = waits(result);
      const expected = [0.5, 1, 2, 4, 8, 8];
      assert.ok(actual.length > 0 && actual.length <= expected.length, `${actual.length} waits`);
      // A rule that decides later than the wait ends is fine, earlier is not.
      actual.forEach((wait, i) =>
        assert.ok(wait > expected[i] - 1e-6 && wait < expected[i] + 0.3, `wait ${i}: ${wait}`)
      );
    });
  }
}

for (const abr of ['current', 'prefetch']) {
  test(`${abr}: playback starts after one failed init request, even if the quality has changed`, t => {
    // Recovers after the first failure, which `network.faults` cannot express without a retry.
    const start = SFVSharedNetworkTransport.prototype.start;
    t.mock.method(SFVSharedNetworkTransport.prototype, 'start', function (request, ...rest) {
      const result = start.call(this, request, ...rest);
      if (request.resource.resourceType === 'init') this.faults = [];
      return result;
    });
    const result = simulate(abr, { videoId: 'v1', resourceType: 'init' });
    const inits = result.requests.filter(
      ({ resource }) => resource.videoId === 'v1' && resource.resourceType === 'init'
    );
    assert.equal(inits[0].state, 'FAILED');
    assert.notEqual(
      inits[1].resource.representationId,
      inits[0].resource.representationId,
      'the quality must change during the wait'
    );
    assert.deepEqual(started(result), ['v1']);
  });
}

test('configured retries come first and the wait follows the last one', () => {
  const result = simulate(
    'current',
    { videoId: 'v1', resourceType: 'media', segmentIndex: 0 },
    { requestRetry: { maxRetries: 1, delayS: 0.1 } }
  );
  const actual = waits(result).slice(0, 4);
  [0.1, 0.5, 0.1, 1].forEach((expected, i) => assert.ok(Math.abs(actual[i] - expected) < 1e-6));
});

test('a failed prefetch does not delay the video after the swipe', () => {
  const swipeS = 5;
  const result = simulate(
    'prefetch',
    { videoId: 'v2', resourceType: 'media', segmentIndex: 0 },
    { swipeTimesS: [swipeS] }
  );
  // Waiting since about 4 s, with the next request due at about 8 s.
  const next = ofState(result, 'FAILED').find(request => request.startTime >= swipeS - 1e-9);
  assert.ok(Math.abs(next.startTime - swipeS) < 1e-6);
  const following = ofState(result, 'FAILED').find(request => request.startTime > next.startTime);
  assert.ok(Math.abs(following.startTime - next.endTime - 0.5) < 1e-6);
});

test('failureBackoffS: 0 requests again at once, as before the wait existed', () => {
  const fault = { videoId: 'v1', resourceType: 'media', segmentIndex: 1 };
  const result = simulate('current', fault, { requestRetry: { failureBackoffS: 0 } });
  assert.ok(ofState(result, 'FAILED').length > 100);
});

test('a waiting resource is not reported as open demand', () => {
  const waiting = { state: 'QUEUED', failureBackoff: true, resource: { bytesTotal: 100 } };
  assert.equal(openRequestDemand([waiting]).openRequestCount, 0);
});

function browserManager({ start, retry }) {
  const events = [];
  const catalog = new SFVBrowserMediaCatalog([{ videoId: 'v1', manifestUrl: '/v1.mpd' }]);
  const manager = new SFVBrowserRequestManager({
    catalog,
    store: new SFVSegmentStore(),
    transport: { start, abort() {}, reset() {} },
    onEvent: event => events.push(event),
    retry
  });
  return { manager, catalog, events };
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const fetchManifest = { actionType: 'FETCH_MANIFEST', videoId: 'v1' };

test('browser: a failed manifest waits, then may be requested again', async () => {
  const { manager, catalog, events } = browserManager({
    start: async () => {
      throw new Error('HTTP 404');
    },
    retry: { failureBackoffS: 0.04 }
  });
  manager.dispatch(fetchManifest);
  await pause(10);
  assert.equal(catalog.getManifestState('v1'), 'FAILED');
  assert.deepEqual(
    manager.list().map(request => [request.state, request.failureBackoff]),
    [
      ['FAILED', undefined],
      ['QUEUED', true]
    ]
  );
  assert.throws(() => manager.dispatch(fetchManifest), /in flight/);
  await pause(60);
  assert.equal(catalog.getManifestState('v1'), 'UNKNOWN');
  assert.equal(manager.list().length, 1);
  assert.equal(events.at(-1).eventType, 'RETRY_BACKOFF_ENDED');
  assert.equal(events.at(-1).triggerDecision, true);

  manager.dispatch(fetchManifest);
  await pause(10);
  const second = events.findLast(event => event.eventType === 'RETRY_BACKOFF_STARTED');
  assert.equal(second.delayMs, 80);
  manager.clearFailureBackoff('v1');
  assert.equal(catalog.getManifestState('v1'), 'UNKNOWN');
  manager.reset();
});

test('browser: waits do not hold up the end of a session', async () => {
  const { manager } = browserManager({
    start: async () => {
      throw new Error('HTTP 503');
    }
  });
  manager.dispatch(fetchManifest);
  await pause(10);
  manager.cancelAll();
  assert.equal(await manager.waitForTerminal({ timeoutMs: 50 }), true);
  manager.reset();
});
