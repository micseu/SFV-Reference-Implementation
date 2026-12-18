import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';
import { PARAMETERS, SECTIONS } from '../src/core/SFVParameters.js';
import { getRule, ruleNames, ruleParameters } from '../src/rules/registry.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EXPERIMENT_SCHEMA_PATH = path.join(root, 'schemas', 'experiment-v1.schema.json');

const ref = section => ({ $ref: `#/$defs/${section}` });
/** Markdown links of the reference become plain text. */
const plain = text => text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

function itemSchema(type, field) {
  return {
    type,
    minimum: field.itemMin,
    maximum: field.itemMax,
    minLength: type === 'string' ? 1 : undefined
  };
}

function description(field) {
  const parts = [
    field.aliasOf ? `Alias of ${field.aliasOf}.` : field.description,
    field.unit && `Unit: ${field.unit}.`,
    field.nullable && 'null means unlimited.',
    field.simulatorOnly && `Browser player: not supported; ${field.simulatorOnly}.`
  ];
  return parts.filter(Boolean).join(' ') || undefined;
}

/** JSON schema of one parameter; JSON cannot express Infinity, so null stands for unlimited. */
function propertySchema(field) {
  let schema;
  if (field.section) schema = ref(field.section);
  else if (field.enum)
    schema = field.enum.length === 1 ? { const: field.enum[0] } : { enum: [...field.enum] };
  else if (field.type === 'range')
    schema = { type: 'array', items: itemSchema('number', field), minItems: 2, maxItems: 2 };
  else if (field.type === 'trace') {
    const point = {
      type: 'array',
      items: { type: 'number', minimum: 0 },
      minItems: 2,
      maxItems: 2
    };
    schema = { type: 'array', items: point, minItems: 1 };
  } else if (field.type === 'array')
    schema = {
      type: 'array',
      items: field.items ? ref(field.items) : field.itemType && itemSchema(field.itemType, field)
    };
  else if (field.type === 'object')
    schema = {
      type: 'object',
      additionalProperties: field.values
        ? ref(field.values)
        : field.itemType && itemSchema(field.itemType, field)
    };
  else
    schema = {
      type: field.nullable ? [field.type, 'null'] : field.type,
      minimum: field.min,
      exclusiveMinimum: field.exclusiveMin,
      maximum: field.max
    };
  if (field.nonEmpty) {
    if (field.type === 'string') schema.minLength = 1;
    else schema.minItems = 1;
  }
  schema.default = field.default === Infinity ? null : field.default;
  schema.description = description(field);
  return schema;
}

function objectSchema(fields, { title, description: text } = {}) {
  const required = Object.keys(fields).filter(name => fields[name].required);
  return {
    title,
    description: text && plain(text),
    type: 'object',
    required: required.length ? required : undefined,
    additionalProperties: false,
    properties: Object.fromEntries(
      Object.entries(fields).map(([name, field]) => [name, propertySchema(field)])
    )
  };
}

/**
 * The parameters of `abr.config` depend on `abr.name`. Rules without parameters of their own use the
 * common ones (`abr`); each other rule gets a section with its own added.
 */
function ruleSchemas() {
  const sections = {};
  const conditions = [];
  const common = ruleNames().filter(name => !Object.keys(ruleParameters(name)).length);
  if (common.length)
    conditions.push({
      if: { properties: { name: { enum: common } } },
      then: { properties: { config: ref('abr') } }
    });
  for (const name of ruleNames().filter(rule => !common.includes(rule))) {
    const section = `rule-${name}`;
    sections[section] = objectSchema(
      { ...PARAMETERS.abr, ...ruleParameters(name) },
      { title: `Parameters of ${name} (${getRule(name).name})` }
    );
    conditions.push({
      if: { properties: { name: { const: name } } },
      then: { properties: { config: ref(section) } }
    });
  }
  const conditional = conditions.length === 1 ? conditions[0] : { allOf: conditions };
  return { sections, conditional };
}

/** Strip undefined values, which JSON.stringify would drop anyway, to keep the key order stable. */
const clean = value => JSON.parse(JSON.stringify(value));

/** JSON schema of an experiment file, formatted as in the repository. */
export async function experimentSchema() {
  const { sections: rules, conditional } = ruleSchemas();
  const $defs = {};
  for (const [section, fields] of Object.entries(PARAMETERS)) {
    if (section === 'experiment') continue;
    $defs[section] = objectSchema(fields, SECTIONS[section]);
    if (section === 'abrEntry') {
      $defs[section].description =
        'Other registered rules may have parameters of their own, which the validator checks.';
      $defs[section].properties.name.examples = ruleNames();
      Object.assign($defs[section], conditional);
    }
  }
  const schema = clean({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'sfv-experiment-v1',
    ...objectSchema(PARAMETERS.experiment, {
      title: 'SFV Experiment Configuration v1',
      description:
        'Generated by npm run docs:parameters from src/core/SFVParameters.js; do not edit. See docs/PARAMETERS.md.'
    }),
    $defs: { ...$defs, ...rules }
  });
  const options = await prettier.resolveConfig(EXPERIMENT_SCHEMA_PATH);
  return prettier.format(JSON.stringify(schema), { ...options, parser: 'json' });
}
