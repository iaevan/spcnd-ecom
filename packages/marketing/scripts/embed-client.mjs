// The script for shops without a framework is served by the shop itself. A Worker has no
// disk to read it from, so it becomes a module. Runs before every build; never edit its output.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const code = readFileSync(join(here, '../dist/client/index.js'), 'utf8')
  .replace(/^export (async )?function/gm, (_, async = '') => `${async}function`)
  .replace(/^\/\/# sourceMappingURL.*$/gm, '')
  .replace(/^\s+/gm, '')
  .trim();
if (/^(import|export)\b/m.test(code)) throw new Error('The client has to be one file.');

const file = join(here, '../src/script.generated.ts');
const module = `// Made by scripts/embed-client.mjs.
export const script = ${JSON.stringify(`(()=>{${code}\nstart()})()`)};
`;
if (!existsSync(file) || readFileSync(file, 'utf8') !== module) writeFileSync(file, module);
