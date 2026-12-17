# dash.js integration patch

Use **only** `dashjs-b1bde9f-CONSOLIDATED.patch` on upstream dash.js commit
`b1bde9f45f35e4565eaeb1ea4dfd6a5f8fd44bdb`.

Run `node scripts/prepare-dashjs.mjs ../dash.js --check`, then `--apply` **once**,
then `--verify-installed`. The installer also updates two upstream public-API
surface test entries. Do not apply older, incremental patches or repeat `--apply`
on an already patched checkout. See `docs/GETTING_STARTED.md`.

## License

The patch modifies dash.js, which the Dash Industry Forum publishes under the
BSD 3-Clause License; that license, with its copyright notice, is in
[`LICENSE-dash.js.txt`](LICENSE-dash.js.txt). The patch is distributed under
the same terms. The SFV changes it adds are also available under the
repository's [BSD 3-Clause License](../LICENSE). No dash.js source or bundle is
committed to this repository; the patched bundle is built locally or in the
Docker image, and `prepare-dashjs.mjs --install-bundle` copies the dash.js
licenses next to it in `web/vendor/`.
