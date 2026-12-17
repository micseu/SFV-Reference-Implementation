# SFV Reference Implementation — v0.7.0

SFV (Short-Form Video) Reference Implementation: an independent short-form-video
browser player based on a separately installed, pinned dash.js checkout, with a
discrete-event Node.js simulator. Both runtimes execute the **same JavaScript
B1/B2 adaptation rules**. The optional `causal-simple` timing mode uses
configurable, deterministic processing and observation steps; it is not fitted
to one browser's delay distribution.

## Quick start

### Simulator and tests

Requirements: Git, Node.js 20+ and npm. The simulator and automated tests do
not need a browser or a locally built dash.js bundle.

```sh
npm ci
npm run verify
npm run simulate:causal
```

Generated outputs are written to ignored `out/`. The code uses relative or
configurable paths; no dataset outside the included small example fixtures is
required for the default simulations.

### Browser player with Docker

The Docker image fetches the pinned dash.js commit, applies the SFV patch,
builds the bundle and serves the player, so no manual dash.js setup is needed:

```sh
docker build -t sfv-browser .
docker run --rm -p 127.0.0.1:8080:8080 sfv-browser
```

Open http://127.0.0.1:8080/, paste `web/public/experiment-example.json` into
**Enter Configuration** and start an experiment. To run the player without
Docker, or the simulator inside a container, see
[Getting started](docs/GETTING_STARTED.md).

## Documentation

- [Getting started](docs/GETTING_STARTED.md): install the pinned dash.js patch, run the player and simulator, Docker.
- [Architecture](docs/reference/sfv_reference_architecture_summary.md): implementation boundaries and shared execution rules.
- [Technical plan](docs/reference/sfv_technical_implementation_plan.md): implemented functionality and current work items.
- [Validation](docs/VALIDATION.md): repeatable scenarios, distinct replay and independent-prediction claims, and cache tests.
- [Co-simulation](docs/CO_SIMULATION.md): run SFV sessions against an external network simulator over JSON lines.

## License

- Source code, documentation and scenarios: [BSD 3-Clause](LICENSE).
- Media fixtures: synthetic FFmpeg test signals created for this repository,
  also BSD 3-Clause; see [fixtures/README.md](fixtures/README.md).
- dash.js patch: dash.js is BSD 3-Clause (Dash Industry Forum); the patch is
  distributed under the same terms, see [patches/README.md](patches/README.md).

Raw browser recordings, generated results and credentials must not be
committed. See [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md) for
repository rules.
