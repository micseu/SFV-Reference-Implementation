# Access and data handling

Apply least-privilege access to repository collaborators.
Grant maintainers and contributors only the permissions they need. Do not commit
passwords, tokens, private keys, `.env` files, unpublished browser-session
exports or external system credentials; use environment variables or local
untracked configuration. Git history must also be reviewed before sharing.

Fixture-media provenance and the licenses of the dash.js patch are documented
in `fixtures/README.md` and `patches/README.md`. Before adding new media,
third-party code or dash.js-derived changes, record their origin and license in
the same way; repository visibility does not establish redistribution rights.
