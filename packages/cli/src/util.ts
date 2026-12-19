import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type DbConfig, mysql, postgres, sqlite } from '@spacendigital/db';

/** Minimal .env reader (KEY=value, quotes stripped, # comments). */
export function readEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export interface ParsedArgs {
  _: string[];
  flags: Record<string, string | boolean>;
}

/** `--key value`, `--key=value`, `--flag`, `--no-flag`. */
export function parseArgs(argv: string[]): ParsedArgs {
  const out: ParsedArgs = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const body = arg.slice(2);
    const eq = body.indexOf('=');
    if (eq >= 0) {
      out.flags[body.slice(0, eq)] = body.slice(eq + 1);
    } else if (body.startsWith('no-')) {
      out.flags[body.slice(3)] = false;
    } else {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        out.flags[body] = next;
        i++;
      } else {
        out.flags[body] = true;
      }
    }
  }
  return out;
}

/** Database URL from --db, the environment, or ./.env (SPCND_DB_URL). */
export function resolveDbUrl(args: ParsedArgs, cwd = process.cwd()): string {
  const flag = args.flags.db;
  if (typeof flag === 'string') return flag;
  if (process.env.SPCND_DB_URL) return process.env.SPCND_DB_URL;
  const env = readEnvFile(resolve(cwd, '.env'));
  return env.SPCND_DB_URL ?? './spcnd.db';
}

export function dbConfigFor(url: string): DbConfig {
  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) return postgres(url);
  if (url.startsWith('mysql://')) return mysql(url);
  return sqlite(url.replace(/^sqlite:(\/\/)?/, ''));
}

export function dialectOf(url: string): 'sqlite' | 'postgres' | 'mysql' {
  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) return 'postgres';
  if (url.startsWith('mysql://')) return 'mysql';
  return 'sqlite';
}
