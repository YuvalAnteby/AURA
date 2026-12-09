import { readFileSync } from 'node:fs';

/** backend/package.json's version, which release-please bumps on every release. */
export const VERSION: string = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;
