import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  answersFromFlags,
  applyInit,
  mergeEnv,
  parseArgs,
  readEnvFile,
  renderConfig,
} from '../src/index.js';

describe('cli args', () => {
  it('parses flags, values and negations', () => {
    const args = parseArgs(['init', '--yes', '--db', 'x.db', '--no-seed', '--email=resend']);
    expect(args._).toEqual(['init']);
    expect(args.flags).toEqual({ yes: true, db: 'x.db', seed: false, email: 'resend' });
    expect(answersFromFlags(args)).toMatchObject({
      autoDiscover: false,
      dbUrl: 'x.db',
      seed: false,
      email: 'resend',
    });
  });

  it('auto-discovery defaults off and is rendered into the config', () => {
    const answers = answersFromFlags(parseArgs(['init', '--yes']));
    expect(answers.autoDiscover).toBe(false);
    const config = renderConfig(answers);
    expect(config).toContain('autoDiscoverPlugins: false');
    expect(config).toContain(
      "import { sqlite, createSpcndApp, ConsoleTransport } from 'spcnd-ecom'",
    );
    expect(
      renderConfig({ ...answers, dbUrl: 'postgres://u:p@h/db', autoDiscover: true }),
    ).toContain('postgres(process.env.SPCND_DB_URL');
  });
});

describe('spcnd-ecom init --yes', () => {
  it('writes config, server, env and scripts, migrates, seeds and creates the admin', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spcnd-init-'));
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'shop', scripts: { dev: 'astro dev' } }),
    );
    const logs: string[] = [];
    const result = await applyInit(
      {
        ...answersFromFlags(parseArgs(['init', '--yes'])),
        adminEmail: 'owner@example.com',
        adminPassword: 'owner-password',
      },
      dir,
      { log: (m) => logs.push(m), passwordIterations: 1000 },
    );
    expect(result.migrated).toBe(true);
    expect(result.adminCreated).toBe(true);
    for (const f of [
      'spcnd-ecom.config.mjs',
      'spcnd-server.mjs',
      'spcnd-seed.json',
      '.env',
      '.env.example',
    ]) {
      expect(existsSync(join(dir, f))).toBe(true);
    }
    const env = readEnvFile(join(dir, '.env'));
    expect(env.SPCND_SECRET).toMatch(/^[A-Za-z0-9]{48}$/);
    expect(env.SPCND_DB_URL).toBe('./spcnd.db');
    expect(readFileSync(join(dir, '.env'), 'utf8')).not.toContain('owner-password');
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    expect(pkg.scripts.dev).toBe('astro dev');
    expect(pkg.scripts['spcnd:dev']).toBe('node --env-file=.env spcnd-server.mjs');
    expect(pkg.scripts['spcnd:migrate']).toBe('spcnd-ecom db migrate');
    expect(logs.some((l) => l.includes('"dev" script'))).toBe(true);
    expect(existsSync(join(dir, 'spcnd.db'))).toBe(true);

    // Re-running keeps the secret and existing files.
    const before = env.SPCND_SECRET;
    await applyInit(answersFromFlags(parseArgs(['init', '--yes'])), dir, { log: () => {} });
    expect(readEnvFile(join(dir, '.env')).SPCND_SECRET).toBe(before);
  });

  it('mergeEnv never overwrites existing keys', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spcnd-env-'));
    const path = join(dir, '.env');
    writeFileSync(path, 'SPCND_SECRET="keep-me"\n');
    expect(mergeEnv(path, { SPCND_SECRET: 'new', SPCND_DB_URL: 'x' })).toEqual(['SPCND_DB_URL']);
    expect(readEnvFile(path)).toEqual({ SPCND_SECRET: 'keep-me', SPCND_DB_URL: 'x' });
  });
});
