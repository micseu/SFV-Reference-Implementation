# Contributing

Work on a branch and submit a focused Pull Request. Keep `main` working.
Before committing inspect `git status`, `git diff`, `git diff --check` and run
project tests documented in `README.md`. Use small, meaningful commits.
Keep source/configuration in Git, not caches, `node_modules`, `out/`, virtual
environments, IDE files, secrets or raw experiment outputs. Use project-relative
paths and document nontrivial public contracts and side effects. Record exact
experiment inputs, seeds, runtime versions and source revisions with outputs.

## Linting and formatting

ESLint (`eslint.config.js`) and Prettier (`.prettierrc.json`) check all code.
Run `npm run format` and `npm run lint` before committing; `npm run lint:fix`
fixes what it can automatically. `npm run verify`, which CI runs, fails on lint
errors or unformatted files. Do not mix bulk reformatting with other changes.

ABR rules in `src/rules/` must stay pure and deterministic: ESLint rejects
`fetch`, `window`, `document`, `Date.now()` and `performance.now()` there. Use
`getCurrentTime()` and the other data on the rules context
(`src/core/SFVRulesContext.js`) instead.

### Adding an ABR rule

Extend `BaseSFVRule` (or an existing rule) in `src/rules/` and register the class in
`src/rules/registry.js`. The name given there is the `abr.name` used in simulator and
browser experiments. Every rule accepts the common parameters (`abr` in
`src/core/SFVParameters.js`); declare any others in the rule itself:

```js
export class SFVLookaheadRule extends SFVCurrentVideoRule {
  static parameters = {
    ...super.parameters,
    lookaheadS: {
      type: 'number',
      min: 0,
      default: 4,
      unit: 's',
      description: 'Playback time the rule looks ahead.'
    },
    mode: { type: 'string', enum: ['safe', 'fast'], default: 'safe' }
  };

  constructor() {
    super();
    this.name = 'SFVLookaheadRule';
  }

  getSwitchRequest(context) {
    const { lookaheadS } = this.config; // checked, default filled in
    // ...
  }
}

// src/rules/registry.js
registerRule('lookahead', SFVLookaheadRule);
```

Unknown parameters and invalid values are then rejected, and no validator needs a change.

Give every parameter a `description`, in the rule or in `src/core/SFVParameters.js`.
After changing parameters, run `npm run docs:parameters` to regenerate
[docs/PARAMETERS.md](docs/PARAMETERS.md) and `schemas/experiment-v1.schema.json`; the tests
fail while either is out of date. `test/parameter-parity.test.js` checks every parameter in both
players; a new one only needs an entry in its `SAMPLES` if the test asks for one.

The Prettier reformat is listed in `.git-blame-ignore-revs`. To have local
`git blame` skip it, run once per clone:

    git config blame.ignoreRevsFile .git-blame-ignore-revs

If you commit another bulk reformat, add its full hash to that file.
