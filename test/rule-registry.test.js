import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runExperiment } from '../scripts/run-experiment.mjs';
import { validateBrowserExperimentConfig } from '../src/browser/SFVBrowserExperimentConfig.js';
import { validateExperimentSpec } from '../src/experiment/SFVExperimentSpec.js';
import { SFVCurrentVideoRule } from '../src/rules/SFVCurrentVideoRule.js';
import { getRule, registerRule, ruleNames } from '../src/rules/registry.js';
import { experimentSchema } from '../scripts/generate-experiment-schema.mjs';
import { parameterReference } from '../scripts/generate-parameter-docs.mjs';

const seen = [];
class LookaheadRule extends SFVCurrentVideoRule {
  static parameters = {
    ...super.parameters,
    lookaheadS: {
      type: 'number',
      min: 0,
      default: 4,
      unit: 's',
      description: 'Playback time the rule looks ahead.'
    },
    mode: { type: 'string', enum: ['safe', 'fast'], default: 'safe' },
    weights: { type: 'array' }
  };

  constructor() {
    super();
    this.name = 'LookaheadRule';
  }

  getSwitchRequest(context) {
    seen.push({ ...this.config });
    return super.getSwitchRequest(context);
  }
}
registerRule('test-lookahead', LookaheadRule);

const simulator = (name, config) => ({
  schemaVersion: 1,
  experimentId: 'rule-parameters',
  sessions: [{ abr: { name, config }, config: { maxTimeS: 2 } }]
});
const browser = (name, config) => ({
  schemaVersion: 1,
  experimentId: 'rule-parameters',
  abr: { name, config },
  playlist: ['v1']
});

test('a registered rule runs in an experiment with its own parameters and defaults', () => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-rule-'));
  try {
    seen.length = 0;
    const { summary } = runExperiment(
      simulator('test-lookahead', { lookaheadS: 7, activeBufferTargetSegments: 1 }),
      output
    );
    assert.equal(summary[0].abr, 'test-lookahead');
    assert.ok(seen.length > 0);
    assert.deepEqual(seen[0], { lookaheadS: 7, mode: 'safe', activeBufferTargetSegments: 1 });
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
});

test('simulator and browser apply the same checks to rule parameters', () => {
  const validators = [
    config => validateExperimentSpec(simulator('test-lookahead', config)),
    config => validateBrowserExperimentConfig(browser('test-lookahead', config))
  ];
  for (const validate of validators) {
    assert.doesNotThrow(() =>
      validate({ lookaheadS: 0, weights: [1, 2], max_preload_segments: 3 })
    );
    assert.throws(() => validate({ lookaheadS: -1 }), /abr\.config\.lookaheadS must be .* >= 0/);
    assert.throws(() => validate({ mode: 'slow' }), /abr\.config\.mode must be one of safe, fast/);
    assert.throws(() => validate({ weights: 1 }), /abr\.config\.weights must be an array/);
    assert.throws(() => validate({ lookahead: 1 }), /abr\.config\.lookahead is not supported/);
  }
  const { config } = validateBrowserExperimentConfig(browser('test-lookahead')).abr;
  assert.equal(config.lookaheadS, 4);
  assert.equal(config.mode, 'safe');
});

test('parameters of one rule are not accepted by another rule', () => {
  assert.throws(
    () => validateExperimentSpec(simulator('current', { lookaheadS: 1 })),
    /sessions\[0\]\.abr\.config\.lookaheadS is not supported/
  );
  assert.throws(
    () => validateBrowserExperimentConfig(browser('current', { lookaheadS: 1 })),
    /abr\.config\.lookaheadS is not supported/
  );
  const viaSession = simulator('current');
  viaSession.sessions[0].config.rule = { lookaheadS: 1 };
  assert.throws(
    () => validateExperimentSpec(viaSession),
    /config\.rule\.lookaheadS is not supported/
  );
});

test('rules used without an experiment file check their own parameters too', () => {
  const rule = new LookaheadRule();
  rule.reset();
  assert.equal(rule.config.lookaheadS, 4);
  assert.throws(() => rule.reset({ lookaheadS: 'long' }), /lookaheadS must be a finite number/);
});

test('registration rejects unusable rules', () => {
  const withParameters = parameters =>
    class extends SFVCurrentVideoRule {
      static parameters = parameters;
    };
  assert.throws(() => registerRule('current', SFVCurrentVideoRule), /already registered/);
  assert.throws(() => registerRule('broken', class {}), /must be a class with a reset\(\) method/);
  assert.throws(
    () => registerRule('broken', withParameters({ max_preload_segments: { type: 'integer' } })),
    /redefines the common parameter max_preload_segments/
  );
  assert.throws(
    () => registerRule('broken', withParameters({ a: { type: 'float' } })),
    /parameter a needs a type/
  );
  assert.throws(
    () => registerRule('broken', withParameters({ a: { type: 'number', minimum: 0 } })),
    /parameter a has unknown property minimum/
  );
  assert.throws(
    () => registerRule('broken', withParameters({ a: { type: 'number', min: 1, default: 0 } })),
    /default of a must be a finite number >= 1/
  );
  assert.ok(!ruleNames().includes('broken'));
  assert.throws(() => getRule('broken'), /Unknown rule broken; available: current, prefetch/);
});

test('the parameter reference lists the parameters of registered rules', async () => {
  const markdown = await parameterReference();
  const section = markdown.slice(markdown.indexOf('### `test-lookahead` (LookaheadRule)'));
  assert.notEqual(section, markdown, 'rule section missing');
  assert.match(
    section,
    /\| `lookaheadS` +\| `number`, ≥ 0, s +\| `4` +\| Playback time the rule looks ahead\. +\|/
  );
  assert.match(section, /\| `mode` +\| `"safe"` or `"fast"` +\|/);
});

test('the experiment schema checks the parameters of registered rules by name', async () => {
  const schema = JSON.parse(await experimentSchema());
  const { allOf } = schema.$defs.abrEntry;
  assert.deepEqual(allOf, [
    {
      if: { properties: { name: { enum: ['current', 'prefetch'] } } },
      then: { properties: { config: { $ref: '#/$defs/abr' } } }
    },
    {
      if: { properties: { name: { const: 'adaptive' } } },
      then: { properties: { config: { $ref: '#/$defs/rule-adaptive' } } }
    },
    {
      if: { properties: { name: { const: 'test-lookahead' } } },
      then: { properties: { config: { $ref: '#/$defs/rule-test-lookahead' } } }
    }
  ]);
  const { properties } = schema.$defs['rule-test-lookahead'];
  assert.deepEqual(Object.keys(properties), [
    ...Object.keys(schema.$defs.abr.properties),
    'lookaheadS',
    'mode',
    'weights'
  ]);
  assert.deepEqual(properties.lookaheadS, {
    type: 'number',
    minimum: 0,
    default: 4,
    description: 'Playback time the rule looks ahead. Unit: s.'
  });
  assert.deepEqual(properties.mode, { enum: ['safe', 'fast'], default: 'safe' });
});
