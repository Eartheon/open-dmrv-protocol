# Developing Open dMRV

Use Node.js 24, npm, pnpm 11.1.2, Python 3.12 and uv. The root workspace builds the implementer tools and the Node SDK. `example-app/` has an independent lockfile and a local file dependency on that SDK. The Python project uses `sdks/python/uv.lock`. No external credentials, map tokens or database servers are needed for the tests.

## Local checks

From the repository root:

```sh
pnpm install --frozen-lockfile
uv sync --locked --python 3.12 --project sdks/python
pnpm typecheck
pnpm test
pnpm test:python
pnpm interop
pnpm federation
pnpm package
pnpm --dir example-app install --frozen-lockfile
pnpm --dir example-app test
pnpm --dir example-app test:integration
pnpm --dir example-app typecheck
pnpm --dir example-app build
```

`pnpm test` checks generated artifacts, envelopes, proofs, receipts, resource links, negative cases and HTTP behaviour. `pnpm test:python` independently validates the schema, OpenAPI and signatures. `pnpm interop` runs a Node/Python registration on ephemeral loopback ports. Its transient in-memory registrar is a transport example. The agricultural integration test uses temporary SQLite directories and ports 14320–14333. It covers manual responses, duplicate delivery, two programmes, all nine profiles, a restart, revision history, resolution and a second monitoring period.

## Contract changes

1. For the current candidate, edit `protocol/v0.1.0/contract.mjs` and the corresponding implementer guide. Keep the five core verbs and their callbacks stable. Explain new domain requirements in a named profile. After release, keep previous version directories intact and introduce a new version for wire changes.
2. Run `pnpm generate` for the JSON Schema, OpenAPI document, error map, SDK schema copies and TypeScript wire types. Commit those outputs together. `pnpm check` reports drift without rewriting files.
3. Extend positive and negative tests in both languages. Only run `pnpm fixtures` when deliberately replacing the example transaction: this generates fresh keys, message IDs and timestamps. It keeps only the public keys. Review changes to all references and digests. Never include private keys, local workspaces or personal data.
4. Reinstall the app's local dependency after SDK changes. Test against a fresh `PILOT_HOME` when experimenting with data migrations. Do not change previously signed bytes.

## Release checks

`pnpm package` builds an npm tarball, Python wheel and SDK-independent ZIP, then installs both packages in temporary environments. Each installation verifies an example from the extracted ZIP. The installed packages also run the mutual TLS federation trial. Edit `protocol/v0.3.0/contract.mjs` and `store.sql` for the optional network binding. Check `dist/0.3.0/SHA256SUMS` before distributing the artifacts. The checksums detect file changes; they need a trusted distribution channel. The [CI workflow](.github/workflows/verify.yml) uploads these files after the checks succeed and never publishes to a package registry.

The 0.1.0 milestone is a testable contract. Field evidence and monitoring lifecycle work belong to v0.2, participant autonomy and trust management to v0.3, and external conformance trials to v0.4. Treat scientific validation, institutional approval and production deployment as separate decisions.
