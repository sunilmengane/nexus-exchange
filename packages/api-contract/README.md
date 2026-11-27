# packages/api-contract

The OpenAPI 3.1 contract of the Nexus API (11), **generated** from the zod-openapi route definitions
in `apps/api`. Never edit `openapi.json` by hand.

- `pnpm api:generate` regenerates `openapi.json` after any route change.
- CI job `api-contract` regenerates it and fails if the committed copy differs (P19-02, 34 G-1).
- The typed client generated from it arrives with the first app that calls the API over HTTP.
