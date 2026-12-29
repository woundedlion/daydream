import { readFileSync } from 'node:fs';

export const ENGINE_CATALOG = readFileSync(
  new URL('../../generated/shader/engine_catalog.json', import.meta.url), 'utf8');
