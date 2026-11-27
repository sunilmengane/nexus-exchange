// story: P19-02 · 11 · 34 G-1 · `pnpm api:generate`: writes the OpenAPI 3.1 document for every
// route into packages/api-contract/openapi.json. CI regenerates it and fails if the committed copy
// differs (job api-contract), so the contract can never drift from the code.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApp, openApiDocument } from '../src/app';

const target = fileURLToPath(
  new URL('../../../packages/api-contract/openapi.json', import.meta.url),
);
const document = openApiDocument(createApp());
writeFileSync(target, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
console.log(`OpenAPI document written to packages/api-contract/openapi.json`);
