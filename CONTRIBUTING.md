# Contributing to Meridian

Meridian (`@meridian/*`) is an npm-workspaces monorepo. Repository: <https://github.com/meridian-toolkit/meridian>.

1. Install dependencies: `npm install`
2. Build all packages: `npm run build`
3. Run strict typechecking: `npm run typecheck`
4. Run unit tests: `npm test`
5. Run architecture guard tests: `npm run test:arch`
6. Run chaos convergence suites: `npm run test:chaos`
7. Typecheck transport recipes: `npm install --prefix examples && npm run typecheck:examples`
8. Run live PostgreSQL 16 integration tests:
   ```bash
   docker compose -f docker-compose.test.yaml up -d --wait
   export MERIDIAN_TEST_PG_URL=postgres://meridian:meridian@localhost:55432/meridian_test
   npm run test:integration
   docker compose -f docker-compose.test.yaml down -v
   ```

The test stack publishes PostgreSQL on host port `55432`, so it does not collide with a local PostgreSQL (`5432`). The `MERIDIAN_TEST_PG_URL` variable is optional: the value above is the default.

The libraries support Node.js >= 20.19; CI runs build, typecheck, and unit tests on Node 20, 22, and 24.

Report security issues privately, see [SECURITY.md](SECURITY.md).

## Publishing

Releases are published from CI when a tag matching every package version is pushed. Before the first publish, the npm `@meridian` scope must be owned or claimed by the maintainers (create the `meridian` organization on npm, or otherwise secure the scope) and an automation token with provenance enabled configured for the release workflow. Ownership of the scope has not been verified yet: check it first, because `npm publish --access public` fails for a scope you do not control.
