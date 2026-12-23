/**
 * Parity of the browser player with the simulator, derived from the shared parameter definition so
 * that every parameter is covered, including those added later. The simulator decides: for each
 * parameter, a file must mean the same to the browser as to the simulator.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { experimentSessions, runExperiment } from '../scripts/run-experiment.mjs';
import {
  resolveBrowserNetworkProfile,
  resolveBrowserSession,
  toExperimentSpec,
  validateBrowserExperimentConfig
} from '../src/browser/SFVBrowserExperimentConfig.js';
import { PARAMETERS } from '../src/core/SFVParameters.js';
import { validateExperimentSpec } from '../src/experiment/SFVExperimentSpec.js';
import { sessionSettings } from '../src/simulation/SFVSimulationRunner.js';

const base = () => ({
  schemaVersion: 1,
  experimentId: 'parity',
  content: { playlist: ['v1', 'v2', 'v3'] },
  timingDefaults: { maxTimeS: 8 },
  sessions: [{ abr: { name: 'prefetch' }, config: {} }]
});

/** Section that describes the value of a field, if any; rule parameters are the `abr` section. */
const childSection = field =>
  field.section ?? field.items ?? field.values ?? (field.ruleConfig ? 'abr' : null);
const isLeaf = field => !childSection(field);

/**
 * Every place of a section in a one-session file: the path, and whether the browser supports it.
 * Arrays and maps get one entry (`[0]`, `.v1`).
 */
function sectionPlaces() {
  const places = [];
  const visit = (section, keys, browser) => {
    places.push({ section, keys, browser });
    for (const [name, field] of Object.entries(PARAMETERS[section])) {
      const child = childSection(field);
      if (!child) continue;
      const next = [...keys, name, ...(field.items ? [0] : field.values ? ['v1'] : [])];
      visit(child, next, browser && !field.simulatorOnly);
    }
  };
  visit('experiment', [], true);
  return places;
}
const PLACES = sectionPlaces();
const label = keys => keys.map(key => (typeof key === 'number' ? `[${key}]` : `.${key}`)).join('');

const measuredVideo = () => ({
  slotReadyAtS: 0,
  startupDelayS: 0.1,
  recoveryDelayS: 0.1,
  sampleOffsetsS: [0, 0.5]
});
/** A minimal valid object of a section, so that a parameter can be added to it. */
const CONTEXT = {
  capacityGenerator: name =>
    name === 'trace' || name === 'type'
      ? { type: 'sequence', trace: [[0, 5]] }
      : { type: 'seeded', capacityChoicesMbps: [2, 5], holdDurationRangeS: [1, 3], changes: 3 },
  userModel: name =>
    name === 'swipeTimesS' || name === 'type'
      ? { type: 'sequence', swipeTimesS: [2] }
      : name === 'videoDurationsS'
        ? { type: 'jung_2025' }
        : { type: 'seeded', watchDurationRangeS: [1, 2] },
  httpFault: () => ({ pathIncludes: '/media/' }),
  playbackTiming: () => ({
    mode: 'browser-platform-trace',
    videos: Object.fromEntries(['v1', 'v2', 'v3'].map(id => [id, measuredVideo()]))
  })
};
/** Values that only make sense for this experiment. */
const SAMPLES = {
  'content.videos': ['v3', 'v1', 'v2'],
  'content.playlist': ['v2', 'v1'],
  'fault.videoId': 'v2',
  'fault.representationId': '1',
  'abrEntry.name': 'current',
  'browser.manifestUrls': { v1: 'http://localhost:8080/media/v1/manifest-video-only.mpd' },
  'session.sessionEndTimeS': 6,
  'session.swipeTimesS': [2, 4],
  'userModel.swipeTimesS': [2, 4],
  'network.capacityTrace': [
    [0, 4],
    [2, 6]
  ]
};

/** A valid value that differs from the default, or undefined if there is none. */
function sample(section, name, field) {
  const key = `${section}.${name}`;
  if (Object.hasOwn(SAMPLES, key)) return structuredClone(SAMPLES[key]);
  if (field.enum) return field.enum.find(value => value !== field.default);
  switch (field.type) {
    case 'boolean':
      return !(field.default ?? false);
    case 'integer':
    case 'number': {
      const from = Number.isFinite(field.default)
        ? field.default
        : (field.min ?? field.exclusiveMin ?? 0);
      return from + 1 <= (field.max ?? Infinity) ? from + 1 : from - 1;
    }
    case 'string':
      return `parity-${name}`;
    case 'range':
      return [1, 2];
    case 'trace':
      return [
        [0, 4],
        [2, 6]
      ];
    case 'array':
      return field.itemType === 'string' ? ['v1'] : field.itemType === 'number' ? [1, 2] : [];
    default:
      return undefined;
  }
}

/** The base file with `value` set at `keys`, creating the sections on the way. */
function fileWith(keys, name, value) {
  const file = base();
  let target = file;
  let section = 'experiment';
  for (const key of keys) {
    // An array index or map key leads to the object; a parameter name may lead to its container.
    const field = PARAMETERS[section][key];
    const container = Boolean(field?.items || field?.values);
    if (field) section = childSection(field);
    target[key] ??= field?.items ? [] : {};
    target = target[key];
    if (!container && CONTEXT[section] && !Object.keys(target).length)
      Object.assign(target, CONTEXT[section](name));
  }
  if (value === undefined) delete target[name];
  else target[name] = value;
  // The base file sets maxTimeS in timingDefaults; a session end must come before it, and a
  // session without time limit has none.
  if (['sessionEndTimeS', 'sessionDurationS', 'timeLimit'].includes(name))
    delete file.timingDefaults.maxTimeS;
  // A session without userModel needs no swipe times, and only one of the two may be given.
  if (name === 'swipeTimesS' && keys.at(-1) === 'config') delete target.userModel;
  return file;
}

/**
 * Normalized settings of the first session as the simulator uses them: aliases under their name,
 * left out parameters with their default, and null for unlimited.
 */
function normalize(section, value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  const result = {};
  for (const [name, field] of Object.entries(PARAMETERS[section])) {
    let entry = value[name];
    if (field.aliasOf) continue;
    const alias = Object.keys(PARAMETERS[section]).find(
      other => PARAMETERS[section][other].aliasOf === name && value[other] !== undefined
    );
    if (entry === undefined && alias) entry = value[alias];
    const child = childSection(field);
    if (entry === undefined && child && field.section !== undefined) {
      const defaults = Object.values(PARAMETERS[child]).some(f => f.default !== undefined);
      if (
        defaults &&
        ['scheduling', 'cache', 'requestRetry', 'diagnostics', 'capReport'].includes(child)
      )
        entry = {};
    }
    if (entry === undefined) entry = field.default;
    if (entry === Infinity) entry = null;
    if (entry === undefined) continue;
    if (field.items) entry = entry.map(item => normalize(field.items, item));
    else if (field.values)
      entry = Object.fromEntries(
        Object.entries(entry).map(([k, v]) => [k, normalize(field.values, v)])
      );
    else if (child) entry = normalize(child, entry);
    result[name] = entry;
  }
  for (const name of Object.keys(value))
    if (!Object.hasOwn(PARAMETERS[section], name)) result[name] = value[name];
  return result;
}
function simulatorView(file) {
  const spec = validateExperimentSpec(file);
  const [{ rule, config }] = experimentSessions(spec);
  const { swipeTimesS, ...settings } = sessionSettings(spec.timingDefaults ?? {}, config, 0);
  // Swipe times without a user model are short for a sequence model, labelled scripted.
  if (swipeTimesS !== undefined) {
    settings.userModel = { type: 'sequence', swipeTimesS };
    settings.swipeProfile ??= 'scripted';
  }
  return {
    rule,
    session: normalize('session', settings),
    browser: normalize('browser', spec.browser ?? {})
  };
}
/** The file as the browser player understands it, in the simulator's format. */
function browserFile(file) {
  const config = validateBrowserExperimentConfig(structuredClone(file), { onWarning() {} });
  resolveBrowserSession(config);
  resolveBrowserNetworkProfile(config);
  return toExperimentSpec(config);
}
/** Remove the rule's copy of its parameters, which repeats the input; the settings are compared. */
function withoutRuleConfig(value, parent = '') {
  if (Array.isArray(value)) return value.map(item => withoutRuleConfig(item));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !(key === 'config' && /^(ruleState|state[A-Z])/.test(parent)))
      .map(([key, entry]) => [key, withoutRuleConfig(entry, key)])
  );
}
/** What a run of the file produces, without the files that only repeat its input. */
function simulate(file, output) {
  runExperiment(file, output);
  const read = name => JSON.parse(fs.readFileSync(path.join(output, name), 'utf8'));
  const session = read('ue-0-result.json');
  return withoutRuleConfig({
    session,
    network: read('shared-network.json'),
    events: read('resolved-user-events.json')
  });
}

/**
 * Written by run-experiment into its exported input as information, and not read. The browser drops
 * them; the simulator copies them into its records.
 */
const PROVENANCE = new Set(['network.resolvedCapacityTracePath', 'userModel.resolvedTracePath']);

/** One case per parameter that the browser supports, at every place of its section. */
function supportedCases() {
  const cases = [{ name: 'no parameters', file: base() }];
  for (const { section, keys, browser } of PLACES) {
    if (!browser) continue;
    for (const [name, field] of Object.entries(PARAMETERS[section])) {
      if (!isLeaf(field) || field.simulatorOnly || PROVENANCE.has(`${section}.${name}`)) continue;
      const value = sample(section, name, field);
      if (value === undefined && !(section === 'experiment' && name === 'schemaVersion'))
        throw new Error(`No sample value for ${section}.${name}; add one to SAMPLES`);
      if (value === undefined) continue;
      cases.push({ name: `${label(keys)}.${name}`.slice(1), file: fileWith(keys, name, value) });
    }
  }
  return cases;
}

/** First difference between two values, as a path, or null. */
function difference(a, b, where = '') {
  if (Object.is(a, b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = difference(a[key], b[key], `${where}.${key}`);
      if (found) return found;
    }
    return null;
  }
  return `${where}: browser ${JSON.stringify(a)}, simulator ${JSON.stringify(b)}`;
}

test('every parameter that the browser supports means the same to the browser and the simulator', () => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-parity-'));
  const problems = [];
  try {
    for (const [index, { name, file }] of supportedCases().entries()) {
      try {
        const exported = browserFile(file);
        const settings = difference(simulatorView(exported), simulatorView(file));
        if (settings) problems.push(`${name}: settings differ at ${settings}`);
        const simulated = simulate(file, path.join(output, `${index}-file`));
        const run = difference(
          simulate(exported, path.join(output, `${index}-browser`)),
          simulated
        );
        if (run) problems.push(`${name}: simulation differs at ${run}`);
        // The browser records these sections of its configuration as they are.
        const browser = validateBrowserExperimentConfig(structuredClone(file), { onWarning() {} });
        const record = simulated.session.sessionRecord;
        const recorded = difference(
          {
            userModel: browser.userModel,
            cache: browser.cache,
            requestRetry: browser.requestRetry
          },
          {
            userModel: record.user_model,
            cache: record.cache_settings,
            requestRetry: record.retry_settings
          }
        );
        if (recorded) problems.push(`${name}: session records differ at ${recorded}`);
      } catch (error) {
        problems.push(`${name}: ${error.message}`);
      }
    }
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
  assert.deepEqual(problems, []);
});

/**
 * Why a player rejects the file, or null. A rejection must be a TypeError, as validation errors
 * are; any other error is reported as such. The simulator checks some values only when it builds
 * the run.
 */
function rejection(run) {
  try {
    run();
  } catch (error) {
    return error instanceof TypeError
      ? error.message
      : `fails with ${error.name}: ${error.message}`;
  }
  return null;
}
const simulatorRejects = (file, output) => rejection(() => runExperiment(file, output));
const browserRejects = file => rejection(() => browserFile(file));
const isValidationError = message => message !== null && !message.startsWith('fails with ');

test('both players reject an unknown parameter at every place of an experiment file', () => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-parity-'));
  const problems = [];
  try {
    for (const [index, { section, keys, browser }] of PLACES.entries()) {
      const where = `${label(keys)}.notAParameter`.slice(1);
      const file = fileWith(keys, 'notAParameter', 1);
      const simulator = simulatorRejects(file, path.join(output, String(index)));
      if (!simulator?.includes('notAParameter is not supported'))
        problems.push(`${where} (${section}): simulator ${simulator ?? 'accepts it'}`);
      const message = browserRejects(file);
      // Where the browser rejects the whole section, its message names the section instead.
      if (!isValidationError(message) || (browser && !message.includes('notAParameter')))
        problems.push(`${where} (${section}): browser ${message ?? 'accepts it'}`);
    }
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
  assert.deepEqual(problems, []);
});

/** Values that break exactly one property of a parameter's definition. */
function invalidValues(field) {
  const values = [];
  const wrongType = { string: 1, boolean: 'yes', object: 'x', array: 'x', range: 'x', trace: 'x' };
  values.push(['type', wrongType[field.type] ?? 'x']);
  if (field.type === 'integer') values.push(['integer', (field.min ?? 0) + 1.5]);
  if (field.min !== undefined) values.push(['min', field.min - 1]);
  if (field.exclusiveMin !== undefined) values.push(['exclusiveMin', field.exclusiveMin]);
  if (field.max !== undefined) values.push(['max', field.max + 1]);
  if (field.enum) values.push(['enum', typeof field.enum[0] === 'string' ? 'not-a-value' : 99]);
  if (field.nonEmpty) values.push(['nonEmpty', field.type === 'string' ? '' : []]);
  if (field.itemType === 'number' && field.type === 'array') values.push(['itemType', ['1']]);
  if (field.itemType === 'string' && field.type === 'array') values.push(['itemType', ['']]);
  if (field.itemType === 'string' && field.type === 'object') values.push(['itemType', { v1: '' }]);
  if (field.itemMin !== undefined)
    values.push(['itemMin', field.type === 'range' ? [field.itemMin - 1, 1] : [field.itemMin - 1]]);
  if (field.itemMax !== undefined) values.push(['itemMax', [field.itemMax + 1]]);
  return values;
}

test('both players reject an invalid value of every parameter that the browser supports', () => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-parity-'));
  const problems = [];
  let index = 0;
  try {
    for (const { section, keys, browser } of PLACES) {
      if (!browser) continue;
      for (const [name, field] of Object.entries(PARAMETERS[section])) {
        if (!isLeaf(field) || field.simulatorOnly || PROVENANCE.has(`${section}.${name}`)) continue;
        for (const [property, value] of invalidValues(field)) {
          const where = `${label(keys)}.${name}`.slice(1);
          const file = fileWith(keys, name, value);
          const simulator = simulatorRejects(file, path.join(output, String(index++)));
          const browserMessage = browserRejects(file);
          if (!isValidationError(simulator) || !isValidationError(browserMessage))
            problems.push(
              `${where} = ${JSON.stringify(value)} (${property}): ` +
                `simulator ${simulator ?? 'accepts'}; browser ${browserMessage ?? 'accepts'}`
            );
        }
      }
    }
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
  assert.deepEqual(problems, []);
});

test('the same seeds give the same session times, swipes and capacity in both players', () => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'sfv-parity-'));
  const problems = [];
  try {
    for (let seed = 1; seed <= 25; seed++) {
      const file = base();
      file.network = {
        capacityGenerator: {
          type: 'seeded',
          seed: seed * 7,
          capacityChoicesMbps: [1, 3, 6],
          holdDurationRangeS: [0.5, 2],
          changes: 6
        }
      };
      file.timingDefaults = { maxTimeS: 12, sessionStartWindowS: [0, 3] };
      file.sessions[0].config = {
        seed,
        sessionDurationRangeS: [4, 8],
        userModel: { type: 'seeded', watchDurationRangeS: [0.5, 3] }
      };
      const dir = path.join(output, String(seed));
      const report = runExperiment(structuredClone(file), dir);
      const { sessionRecord } = JSON.parse(fs.readFileSync(path.join(dir, 'ue-0-result.json')));
      const config = validateBrowserExperimentConfig(structuredClone(file), { onWarning() {} });
      const session = resolveBrowserSession(config);
      const found = difference(
        {
          startS: session.startTimeS,
          endS: session.sessionEndTimeS,
          swipesS: session.swipeTimesS,
          capacity: resolveBrowserNetworkProfile(config).capacityTrace
        },
        {
          startS: sessionRecord.session_timing.scheduled_start_at_s,
          endS: sessionRecord.session_timing.scheduled_end_at_s,
          swipesS: sessionRecord.resolved_swipe_times_s,
          capacity: report.resolvedConfig.network.resolvedCapacityTrace
        }
      );
      if (found) problems.push(`seed ${seed}: ${found}`);
    }
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
  assert.deepEqual(problems, []);
});
