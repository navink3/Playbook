/**
 * Settings the identity and email modules read from the environment. The web app runs from
 * apps/web, so the workspace's .env is loaded from the first parent folder that has one, without
 * overriding variables that are already set.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

let loaded = false;

/** Loads the nearest .env above the working directory into process.env, once. */
export function loadWorkspaceEnvironment(): void {
  if (loaded) return;
  loaded = true;
  let dir = process.cwd();
  for (;;) {
    const file = join(dir, '.env');
    if (existsSync(file)) {
      process.loadEnvFile(file);
      return;
    }
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}

/** A required setting, or a clear error naming it. */
export function requiredSetting(name: string): string {
  loadWorkspaceEnvironment();
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Run \`npm run setup\` to create .env.`);
  return value;
}

/** An optional setting with a default. */
export function setting(name: string, fallback: string): string {
  loadWorkspaceEnvironment();
  return process.env[name] || fallback;
}
