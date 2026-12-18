import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SFVMediaNetworkEmulator } from '../scripts/network/SFVMediaNetworkEmulator.mjs';
import { validateBrowserExperimentConfig } from '../src/browser/SFVBrowserExperimentConfig.js';
import { normalizeSchedulingConfig } from '../src/core/SFVConfig.js';
import { PARAMETER_DEFAULTS, PARAMETERS } from '../src/core/SFVParameters.js';
import { validateExperimentSpec } from '../src/experiment/SFVExperimentSpec.js';
import { SFVSegmentStore } from '../src/media/SFVSegmentStore.js';
import { PARAMETER_DOCS_PATH, parameterReference } from '../scripts/generate-parameter-docs.mjs';
import { normalizeRetryPolicy } from '../src/request/SFVRetryPolicy.js';

const readJson = name => JSON.parse(fs.readFileSync(new URL(name, import.meta.url), 'utf8'));

function simulatorSpec({ config = {}, abrConfig = {}, ...rest } = {}) {
  return {
    schemaVersion: 1,
    experimentId: 'parameters',
    sessions: [{ abr: { name: 'prefetch', config: abrConfig }, config }],
    ...rest
  };
}
function browserConfig(overrides = {}) {
  return {
    schemaVersion: 1,
    experimentId: 'parameters',
    abr: { name: 'prefetch' },
    playlist: ['v1'],
    ...overrides
  };
}

test('simulator defaults keep their published values', () => {
  assert.deepEqual(PARAMETER_DEFAULTS.abr, {
    activeBufferTargetSegments: 2,
    max_preload_segments: 6,
    preload_segments_per_video: 2,
    usePlanOnColdStart: false
  });
  assert.deepEqual(PARAMETER_DEFAULTS.throughput, {
    fastHalfLifeS: 3,
    slowHalfLifeS: 8,
    weightFactor: 0.0015,
    safetyFactor: 0.9
  });
  assert.deepEqual(PARAMETER_DEFAULTS.network, {
    capacityMbps: 8,
    latencyMs: 50,
    cancelTailBytes: 0,
    cancelTailMs: 0
  });
  assert.deepEqual(PARAMETER_DEFAULTS.scheduling, {
    requestProgress: false,
    swipeCancellation: true,
    maxConcurrentRequests: Infinity
  });
  assert.deepEqual(PARAMETER_DEFAULTS.requestRetry, {
    maxRetries: 0,
    delayS: 0.25,
    failureBackoffS: 0.5,
    failureBackoffMaxS: 8
  });
  assert.equal(PARAMETER_DEFAULTS.session.maxTimeS, 30);
  assert.equal(PARAMETER_DEFAULTS.session.seed, 1);
});

test('simulator rejects unknown parameters at every level', () => {
  const cases = [
    [{ netwrok: {} }, /experiment\.netwrok is not supported/],
    [{ content: { synthetic: {} } }, /content\.synthetic is not supported/],
    [{ network: { latency: 5 } }, /network\.latency is not supported/],
    [
      { network: { capacityGenerator: { type: 'seeded', change: 1 } } },
      /network\.capacityGenerator\.change is not supported/
    ],
    [
      { network: { faults: [{ pathIncludes: '/media/', status: 503 }] } },
      /network\.faults\[0\]\.pathIncludes is not supported; select faults by videoId/
    ],
    [{ timingDefaults: { maxTime: 5 } }, /timingDefaults\.maxTime is not supported/],
    [{ abrConfig: { max_preload: 3 } }, /sessions\[0\]\.abr\.config\.max_preload is not supported/],
    [
      { abrConfig: { throughput: { halfLife: 3 } } },
      /sessions\[0\]\.abr\.config\.throughput\.halfLife is not supported/
    ],
    [{ config: { shedulling: {} } }, /sessions\[0\]\.config\.shedulling is not supported/],
    [
      { config: { requestRetry: { delayMs: 100 } } },
      /sessions\[0\]\.config\.requestRetry\.delayMs is not supported; use delayS \(seconds\)/
    ],
    [
      { config: { userModel: { type: 'sequence', sessionDurationS: 5 } } },
      /userModel\.sessionDurationS is not supported; set sessionDurationS in the session config/
    ],
    // A name inherited from Object.prototype is not a parameter.
    [{ config: { constructor: 1 } }, /sessions\[0\]\.config\.constructor is not supported/]
  ];
  for (const [input, message] of cases)
    assert.throws(() => validateExperimentSpec(simulatorSpec(input)), message);
});

test('simulator accepts every defined parameter name and the paths added by its own export', () => {
  assert.doesNotThrow(() =>
    validateExperimentSpec(
      simulatorSpec({
        abrConfig: {
          maxPreloadSegments: 6,
          preloadSegmentsPerVideo: 2,
          planSafetyFactor: 0.8,
          usePlanOnColdStart: true,
          throughput: { fastHalfLifeS: 2 }
        },
        config: {
          capReport: { bufferDeltaS: 2, minIntervalS: 0 },
          userModel: { type: 'sequence', swipeTimesS: [1], resolvedTracePath: '/tmp/a.json' }
        },
        network: { capacityTrace: [[0, 5]], resolvedCapacityTracePath: '/tmp/b.json' }
      })
    )
  );
});

test('a null cache or concurrency limit means unlimited in the simulator', () => {
  const spec = validateExperimentSpec(
    simulatorSpec({
      config: { cache: { maxBytes: null }, scheduling: { maxConcurrentRequests: null } }
    })
  );
  const { cache, scheduling } = spec.sessions[0].config;
  assert.equal(new SFVSegmentStore(cache).maxBytes, Infinity);
  assert.equal(normalizeSchedulingConfig(scheduling).maxConcurrentRequests, Infinity);
  assert.throws(
    () => validateExperimentSpec(simulatorSpec({ config: { cache: { maxBytes: -1 } } })),
    /cache\.maxBytes must be a safe integer >= 0, or null for unlimited/
  );
});

test('both validators apply the same retry limit as the request managers', () => {
  const tooMany = { requestRetry: { maxRetries: 101 } };
  assert.throws(() => normalizeRetryPolicy(tooMany.requestRetry));
  assert.throws(() => validateExperimentSpec(simulatorSpec({ config: tooMany })), /<= 100/);
  assert.throws(() => validateBrowserExperimentConfig(browserConfig(tooMany)), /<= 100/);
});

test('browser defaults equal the simulator defaults', () => {
  const browser = validateBrowserExperimentConfig(browserConfig());
  assert.deepEqual(browser.abr.config, PARAMETER_DEFAULTS.abr);
  // JSON cannot express Infinity, so the browser configuration states null for unlimited.
  assert.deepEqual(browser.scheduling, {
    ...PARAMETER_DEFAULTS.scheduling,
    maxConcurrentRequests: null
  });
  assert.deepEqual(browser.cache, { maxBytes: null });
  assert.deepEqual(browser.requestRetry, PARAMETER_DEFAULTS.requestRetry);
  assert.deepEqual(browser.capReport, PARAMETER_DEFAULTS.capReport);
  assert.deepEqual(browser.diagnostics, PARAMETER_DEFAULTS.diagnostics);
  assert.deepEqual(browser.network, { capacityMbps: 8, latencyMs: 50 });
  assert.equal(browser.seed, PARAMETER_DEFAULTS.session.seed);
  assert.equal(browser.maxTimeS, PARAMETER_DEFAULTS.session.maxTimeS);
  assert.throws(
    () =>
      validateBrowserExperimentConfig(
        browserConfig({
          network: { capacityGenerator: { type: 'sequence', trace: [[0, 5]], chnges: 1 } }
        })
      ),
    /network\.capacityGenerator\.chnges is not supported/
  );
});

test('network emulator uses the shared network defaults', () => {
  const emulator = new SFVMediaNetworkEmulator();
  emulator.configure({});
  const { capacityMbps, latencyMs } = PARAMETER_DEFAULTS.network;
  assert.deepEqual(emulator.profile, { capacityTrace: [[0, capacityMbps]], latencyMs, faults: [] });
  emulator.close();
});

test('experiment JSON schema describes exactly the shared parameters', () => {
  const schema = readJson('../schemas/experiment-v1.schema.json');
  const sections = { experiment: schema, ...schema.$defs };
  assert.deepEqual(Object.keys(sections).sort(), Object.keys(PARAMETERS).sort());
  for (const [section, fields] of Object.entries(PARAMETERS)) {
    const { properties, additionalProperties } = sections[section];
    assert.equal(additionalProperties, false, section);
    assert.deepEqual(Object.keys(properties).sort(), Object.keys(fields).sort(), section);
    for (const [name, field] of Object.entries(fields)) {
      const label = `${section}.${name}`;
      const property = properties[name];
      assert.equal(property.minimum, field.min, label);
      assert.equal(property.exclusiveMinimum, field.exclusiveMin, label);
      assert.equal(property.maximum, field.max, label);
      // JSON cannot express Infinity; the schema states null for unlimited.
      assert.equal(property.default, field.default === Infinity ? null : field.default, label);
      // The parameters depend on abr.name, so the schema leaves them open here (see abrEntry).
      if (field.ruleConfig) assert.equal(property.type, 'object', label);
      if (field.section) assert.equal(property.$ref, `#/$defs/${field.section}`, label);
      if (field.items) assert.equal(property.items.$ref, `#/$defs/${field.items}`, label);
      if (field.values)
        assert.equal(property.additionalProperties.$ref, `#/$defs/${field.values}`, label);
      if (['integer', 'number', 'boolean'].includes(field.type) && property.const === undefined)
        assert.deepEqual(property.type, field.nullable ? [field.type, 'null'] : field.type, label);
    }
  }
});

test('every parameter is described and docs/PARAMETERS.md is up to date', async () => {
  for (const [section, fields] of Object.entries(PARAMETERS))
    for (const [name, field] of Object.entries(fields))
      if (!field.aliasOf) assert.ok(field.description, `${section}.${name} has no description`);
  assert.equal(
    fs.readFileSync(PARAMETER_DOCS_PATH, 'utf8'),
    await parameterReference(),
    'docs/PARAMETERS.md is out of date; run npm run docs:parameters'
  );
});
