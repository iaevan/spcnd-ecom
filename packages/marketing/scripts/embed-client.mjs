// The scripts for the browser are served by the shop itself. A Worker has no disk to read
// them from, so they become a module. Runs before every build; never edit its output.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
function read(name) {
  const code = readFileSync(join(here, '../dist/client', name), 'utf8')
    .replace(/^\/\/# sourceMappingURL.*$/gm, '')
    .replace(/^\s+/gm, '')
    .trim();
  if (/^import\b(?!\()/m.test(code)) throw new Error(`${name} has to stand alone.`);
  return code;
}

// A plain script, for a <script> without type="module".
const all = read('index.js').replace(/^export (?=async function|function|const)/gm, '');
const run = '[start(),show()].map((it)=>it.catch(()=>{}))';
const module = `// Made by scripts/embed-client.mjs.
export const script = ${JSON.stringify(`(()=>{${all}\n${run}})()`)};
export const over = ${JSON.stringify(read('over.js'))};
`;
const file = join(here, '../src/script.generated.ts');
if (!existsSync(file) || readFileSync(file, 'utf8') !== module) writeFileSync(file, module);
