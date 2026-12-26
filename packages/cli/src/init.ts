import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as p from '@clack/prompts';
import { AUTH_SERVICE, createAuthPlugin, hashPassword } from '@spacendigital/auth';
import { createSpcndCore, randomString } from '@spacendigital/core';
import { type SeedData, migrate, runSeed } from '@spacendigital/db';
import { DEMO_SEED } from './demo-seed.js';
import { type ParsedArgs, dbConfigFor, dialectOf, readEnvFile } from './util.js';

export type EmailChoice = 'console' | 'smtp' | 'resend' | 'sendgrid';

export interface InitAnswers {
  /** Asked FIRST (spec §2): scan node_modules for spcnd-ecom plugins. Default off. */
  autoDiscover: boolean;
  dbUrl: string;
  storeUrl: string;
  email: EmailChoice;
  seed: boolean;
  adminEmail?: string;
  adminPassword?: string;
}

const DEFAULTS: InitAnswers = {
  autoDiscover: false,
  dbUrl: './spcnd.db',
  storeUrl: 'http://localhost:4321',
  email: 'console',
  seed: true,
};

function cancelled<T>(value: T | symbol): value is symbol {
  if (p.isCancel(value)) {
    p.cancel('Setup cancelled.');
    return true;
  }
  return false;
}

/** Interactive TUI (clack). Returns null when the user cancels. */
async function ask(): Promise<InitAnswers | null> {
  p.intro('spcnd-ecom setup');
  const autoDiscover = await p.confirm({
    message:
      'Auto-discover plugins? (scans node_modules for packages marked as spcnd-ecom plugins)',
    initialValue: false,
  });
  if (cancelled(autoDiscover)) return null;

  const dialect = await p.select({
    message: 'Database',
    options: [
      { value: 'sqlite', label: 'SQLite', hint: 'zero-config file, default' },
      { value: 'postgres', label: 'PostgreSQL', hint: 'production' },
      { value: 'mysql', label: 'MySQL' },
    ],
    initialValue: 'sqlite',
  });
  if (cancelled(dialect)) return null;

  const dbUrl = await p.text({
    message: 'Database URL',
    initialValue:
      dialect === 'sqlite'
        ? './spcnd.db'
        : dialect === 'postgres'
          ? 'postgres://user:password@localhost:5432/spcnd'
          : 'mysql://user:password@localhost:3306/spcnd',
    validate: (v) => (v?.trim() ? undefined : 'Required'),
  });
  if (cancelled(dbUrl)) return null;

  const storeUrl = await p.text({
    message: 'Store URL',
    initialValue: DEFAULTS.storeUrl,
    validate: (v) => {
      try {
        new URL(v ?? '');
        return undefined;
      } catch {
        return 'Enter a full URL, e.g. https://shop.example.com';
      }
    },
  });
  if (cancelled(storeUrl)) return null;

  const adminEmail = await p.text({
    message: 'Admin email (leave empty to create one later with `spcnd-ecom admin create`)',
    placeholder: 'you@example.com',
    defaultValue: '',
  });
  if (cancelled(adminEmail)) return null;
  let adminPassword: string | undefined;
  if (adminEmail.trim()) {
    const pw = await p.password({
      message: 'Admin password (min 8 characters, stored only as a hash in the database)',
      validate: (v) => (v && v.length >= 8 ? undefined : 'At least 8 characters'),
    });
    if (cancelled(pw)) return null;
    adminPassword = pw;
  }

  const email = await p.select({
    message: 'Email delivery',
    options: [
      { value: 'console', label: 'Console', hint: 'print emails to the terminal (dev)' },
      { value: 'smtp', label: 'SMTP' },
      { value: 'resend', label: 'Resend' },
      { value: 'sendgrid', label: 'SendGrid' },
    ],
    initialValue: 'console',
  });
  if (cancelled(email)) return null;

  const seed = await p.confirm({ message: 'Add demo products and settings?', initialValue: true });
  if (cancelled(seed)) return null;

  return {
    autoDiscover,
    dbUrl: dbUrl.trim(),
    storeUrl: storeUrl.trim().replace(/\/+$/, ''),
    email: email as EmailChoice,
    seed,
    adminEmail: adminEmail.trim() || undefined,
    adminPassword,
  };
}

/** Non-interactive answers from flags (`--yes`). */
export function answersFromFlags(args: ParsedArgs): InitAnswers {
  const str = (k: string) =>
    typeof args.flags[k] === 'string' ? (args.flags[k] as string) : undefined;
  const email = (str('email') ?? 'console') as EmailChoice;
  if (!['console', 'smtp', 'resend', 'sendgrid'].includes(email)) {
    throw new Error('--email must be console, smtp, resend or sendgrid');
  }
  return {
    autoDiscover: args.flags.discover === true,
    dbUrl: str('db') ?? DEFAULTS.dbUrl,
    storeUrl: (str('store-url') ?? DEFAULTS.storeUrl).replace(/\/+$/, ''),
    email,
    seed: args.flags.seed !== false,
    adminEmail: str('admin-email'),
    adminPassword: process.env.SPCND_ADMIN_PASSWORD,
  };
}

const EMAIL_IMPORT: Record<EmailChoice, { name: string; expr: string; env: string[] }> = {
  console: { name: 'ConsoleTransport', expr: 'new ConsoleTransport()', env: [] },
  smtp: {
    name: 'SmtpTransport',
    expr: "new SmtpTransport({ url: process.env.SMTP_URL ?? 'smtp://localhost:587' })",
    env: ['SMTP_URL=smtp://user:password@localhost:587'],
  },
  resend: {
    name: 'ResendTransport',
    expr: 'new ResendTransport(process.env.RESEND_API_KEY ?? "")',
    env: ['RESEND_API_KEY='],
  },
  sendgrid: {
    name: 'SendGridTransport',
    expr: 'new SendGridTransport(process.env.SENDGRID_API_KEY ?? "")',
    env: ['SENDGRID_API_KEY='],
  },
};

export function renderConfig(answers: InitAnswers): string {
  const dialect = dialectOf(answers.dbUrl);
  const email = EMAIL_IMPORT[answers.email];
  return `// spcnd-ecom configuration — generated by \`spcnd-ecom init\`.
// Plain ESM with JSDoc types so Node runs it without a TypeScript loader.
import { ${dialect}, createSpcndApp, ${email.name} } from 'spcnd-ecom';
import { localMedia } from 'spcnd-ecom/node';

/** @type {import('spcnd-ecom').SpcndAppConfig} */
export const config = {
  db: ${dialect}(process.env.SPCND_DB_URL ?? ${JSON.stringify(answers.dbUrl)}),
  secret: process.env.SPCND_SECRET,
  siteUrl: process.env.SPCND_STORE_URL ?? ${JSON.stringify(answers.storeUrl)},
  email: ${email.expr},
  // Pictures you upload are kept here. Back this folder up with the database.
  mediaAdapter: localMedia(process.env.SPCND_MEDIA_DIR ?? './media'),
  // Opt-in: load packages whose package.json has "spcnd-ecom": { "kind": "plugin" }.
  autoDiscoverPlugins: ${answers.autoDiscover},
  plugins: [],
  // Card / PayPal gateways (credentials stay in the environment):
  // payments: { gateways: [new StripeGateway({ secretKey: process.env.STRIPE_SECRET_KEY })] },
};

/** Build the app once per process. */
export function createApp() {
  return createSpcndApp(config);
}
`;
}

export const SERVER_FILE = `// Minimal Node server for spcnd-ecom — generated by \`spcnd-ecom init\`.
// Serves the REST API (/api/*) and the admin SPA (/spcnd-admin). Mount
// app.api.createHandler() in Astro / Next / Hono / Express for a storefront.
import { createServer } from 'node:http';
import { createAdminHandler } from 'spcnd-ecom/node';
import { createApp } from './spcnd-ecom.config.mjs';

const app = await createApp();
const api = app.api.createHandler();
const admin = createAdminHandler();
const port = Number(process.env.PORT ?? 4321);

// Run due scheduled jobs (session cleanup, queued webhooks, retention) every minute.
setInterval(() => app.runJobs().catch((err) => console.error(err)), 60_000).unref();

createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const url = new URL(req.url ?? '/', \`http://\${req.headers.host ?? 'localhost'}\`);
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) for (const v of value) headers.append(key, v);
      else if (value !== undefined) headers.set(key, value);
    }
    const request = new Request(url, {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
    });
    const response =
      (await admin(request)) ??
      (url.pathname.startsWith('/api/')
        ? await api(request)
        : new Response('spcnd-ecom is running: API at /api, admin at /spcnd-admin', { status: 200 }));
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    const cookies = response.headers.getSetCookie?.() ?? [];
    if (cookies.length) res.setHeader('set-cookie', cookies);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (err) {
    console.error(err);
    res.statusCode = 500;
    res.end('Internal error');
  }
}).listen(port, () => {
  console.log(\`spcnd-ecom on http://localhost:\${port}  (admin: /spcnd-admin)\`);
});
`;

/** Merge keys into .env without overwriting values the user already has. */
export function mergeEnv(path: string, entries: Record<string, string>): string[] {
  const existing = readEnvFile(path);
  const added: string[] = [];
  let text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  for (const [key, value] of Object.entries(entries)) {
    if (key in existing) continue;
    if (text && !text.endsWith('\n')) text += '\n';
    text += `${key}=${value}\n`;
    added.push(key);
  }
  writeFileSync(path, text, { mode: 0o600 });
  return added;
}

function addScripts(cwd: string, log: (m: string) => void): void {
  const pkgPath = resolve(cwd, 'package.json');
  const pkg = existsSync(pkgPath)
    ? (JSON.parse(readFileSync(pkgPath, 'utf8')) as Record<string, unknown>)
    : { name: 'my-spcnd-store', private: true, type: 'module' };
  const scripts = (pkg.scripts as Record<string, string> | undefined) ?? {};
  const wanted: Record<string, string> = {
    dev: 'node --env-file=.env spcnd-server.mjs',
    'spcnd:migrate': 'spcnd-ecom db migrate',
    'spcnd:seed': 'spcnd-ecom db seed --file spcnd-seed.json',
    'spcnd:admin': 'spcnd-ecom admin create --email',
    'spcnd:sync-lookups': 'spcnd-ecom db sync-lookups --rebuild',
  };
  for (const [name, cmd] of Object.entries(wanted)) {
    if (scripts[name] && scripts[name] !== cmd) {
      scripts[`spcnd:${name}`] = cmd;
      log(`package.json already has a "${name}" script; added "spcnd:${name}" instead`);
    } else {
      scripts[name] = cmd;
    }
  }
  pkg.scripts = scripts;
  if (!pkg.type) pkg.type = 'module';
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
}

export interface InitResult {
  answers: InitAnswers;
  files: string[];
  migrated: boolean;
  adminCreated: boolean;
}

/** Write config/env/scripts, then (for SQLite) migrate, seed and create the admin. */
export async function applyInit(
  answers: InitAnswers,
  cwd: string,
  options: { skipDb?: boolean; log?: (m: string) => void; passwordIterations?: number } = {},
): Promise<InitResult> {
  const log = options.log ?? console.log;
  const files: string[] = [];
  const write = (name: string, content: string, overwrite = false) => {
    const path = resolve(cwd, name);
    if (existsSync(path) && !overwrite) {
      log(`kept existing ${name}`);
      return;
    }
    writeFileSync(path, content);
    files.push(name);
  };
  write('spcnd-ecom.config.mjs', renderConfig(answers));
  write('spcnd-server.mjs', SERVER_FILE);
  if (answers.seed)
    write('spcnd-seed.json', `${JSON.stringify(DEMO_SEED(answers.storeUrl), null, 2)}\n`);

  const envEntries: Record<string, string> = {
    SPCND_DB_URL: answers.dbUrl,
    SPCND_SECRET: randomString(48),
    SPCND_STORE_URL: answers.storeUrl,
  };
  for (const line of EMAIL_IMPORT[answers.email].env) {
    const [k, v = ''] = line.split('=');
    if (k) envEntries[k] = v;
  }
  mergeEnv(resolve(cwd, '.env'), envEntries);
  files.push('.env');
  write(
    '.env.example',
    `${Object.keys(envEntries)
      .map((k) => `${k}=`)
      .join('\n')}\n`,
  );
  const gitignore = resolve(cwd, '.gitignore');
  const gi = existsSync(gitignore) ? readFileSync(gitignore, 'utf8') : '';
  if (!/^\.env$/m.test(gi)) {
    writeFileSync(gitignore, `${gi}${gi && !gi.endsWith('\n') ? '\n' : ''}.env\n*.db\n`);
  }
  addScripts(cwd, log);

  let migrated = false;
  let adminCreated = false;
  const canTouchDb = !options.skipDb && dialectOf(answers.dbUrl) === 'sqlite';
  if (canTouchDb) {
    const dbPath = resolve(cwd, answers.dbUrl.replace(/^sqlite:(\/\/)?/, ''));
    const db = await dbConfigFor(dbPath).connect();
    await migrate(db);
    migrated = true;
    if (answers.seed) {
      await runSeed(db, DEMO_SEED(answers.storeUrl) as SeedData, { hashPassword });
    }
    if (answers.adminEmail && answers.adminPassword) {
      const core = await createSpcndCore({
        db,
        plugins: [createAuthPlugin({ passwordIterations: options.passwordIterations })],
      });
      const auth = core.container.resolve(AUTH_SERVICE);
      if (!(await core.customers.findByEmail(answers.adminEmail))) {
        await auth.register({
          email: answers.adminEmail,
          password: answers.adminPassword,
          role: 'admin',
        });
        adminCreated = true;
      }
      await core.close();
    } else {
      await db.close();
    }
  }
  return { answers, files, migrated, adminCreated };
}

/** `spcnd-ecom init [--yes] [--db url] [--store-url url] [--email console] [--no-seed] [--discover]` */
export async function initCommand(args: ParsedArgs): Promise<void> {
  const cwd = typeof args.flags.dir === 'string' ? resolve(args.flags.dir) : process.cwd();
  const answers = args.flags.yes === true ? answersFromFlags(args) : await ask();
  if (!answers) return;
  const spinner = args.flags.yes === true ? null : p.spinner();
  spinner?.start('Writing configuration');
  const result = await applyInit(answers, cwd, { skipDb: args.flags['skip-db'] === true });
  spinner?.stop('Configuration written');
  const next = [
    `Files: ${result.files.join(', ')}`,
    result.migrated
      ? `Database migrated${answers.seed ? ' and seeded' : ''}`
      : 'Run `npm run spcnd:migrate` once your database is reachable',
    result.adminCreated
      ? `Admin ${answers.adminEmail} created`
      : 'Create an admin: `npx spcnd-ecom admin create --email you@example.com`',
    'Start: `npm run dev`, then open http://localhost:4321/spcnd-admin',
  ];
  if (args.flags.yes === true) console.log(next.join('\n'));
  else p.outro(next.join('\n'));
}
