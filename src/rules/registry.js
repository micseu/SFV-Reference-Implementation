import {
  assertKnownParameters,
  assertParameterDefinitions,
  assertParameterValue,
  PARAMETERS
} from '../core/SFVParameters.js';
import { SFVCurrentVideoRule } from './SFVCurrentVideoRule.js';
import { SFVMultiVideoPrefetchRule } from './SFVMultiVideoPrefetchRule.js';
import { SFVAdaptivePrefetchRule } from './SFVAdaptivePrefetchRule.js';

const rules = new Map();

/**
 * Make an ABR rule selectable as `abr.name`.
 *
 * Every rule accepts the common parameters (`PARAMETERS.abr`). A rule declares parameters of its
 * own in `static parameters`, with the field properties described in SFVParameters.js.
 */
export function registerRule(name, Rule) {
  if (typeof name !== 'string' || !name) throw new TypeError('A rule needs a nonempty name');
  if (rules.has(name)) throw new TypeError(`Rule ${name} is already registered`);
  for (const method of ['reset', 'getSwitchRequest'])
    if (typeof Rule?.prototype?.[method] !== 'function')
      throw new TypeError(`Rule ${name} must be a class with a ${method}() method`);
  const own = Rule.parameters ?? {};
  for (const key of Object.keys(own))
    if (Object.hasOwn(PARAMETERS.abr, key))
      throw new TypeError(`Rule ${name} redefines the common parameter ${key}`);
  assertParameterDefinitions(own, `Rule ${name}`);
  rules.set(name, Rule);
}

export function getRule(name) {
  const Rule = rules.get(name);
  if (!Rule) throw new TypeError(`Unknown rule ${name}; available: ${ruleNames().join(', ')}`);
  return Rule;
}

export function ruleNames() {
  return [...rules.keys()];
}

/** Parameters that only this rule has, without the common ones. */
export function ruleParameters(name) {
  return getRule(name).parameters ?? {};
}

/** Reject parameters the rule does not know and invalid values of any of its parameters. */
export function assertRuleConfig(name, config, path) {
  const own = ruleParameters(name);
  const common = {};
  for (const [key, value] of Object.entries(config)) {
    if (Object.hasOwn(own, key)) assertParameterValue(value, own[key], `${path}.${key}`);
    else common[key] = value;
  }
  assertKnownParameters(common, 'abr', path);
  for (const [key, value] of Object.entries(common)) {
    if (value === undefined) continue;
    const field = PARAMETERS.abr[key];
    assertParameterValue(value, field, `${path}.${key}`);
    if (field.section)
      for (const [nested, entry] of Object.entries(value))
        assertParameterValue(entry, PARAMETERS[field.section][nested], `${path}.${key}.${nested}`);
  }
}

registerRule('current', SFVCurrentVideoRule);
registerRule('prefetch', SFVMultiVideoPrefetchRule);
registerRule('adaptive', SFVAdaptivePrefetchRule);
