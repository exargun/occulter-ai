/**
 * Genere `public/_headers` a partir de `security/http-headers.ts`.
 * Lance par `npm run headers:gen`. Le test `tests/http-headers.test.ts`
 * echoue si le fichier commite diverge de la constante.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { renderHeadersFile } from './headers-file.ts';

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '..', 'public', '_headers');
writeFileSync(target, renderHeadersFile(), 'utf8');
process.stdout.write(`ecrit: ${target}\n`);
