#!/usr/bin/env node
/**
 * Runs `node --check` on every .js/.mjs source file and verifies converter mirror parity.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const FILES_TO_CHECK = [
  'core/converter.js',
  'chrome-extension/lib/converter.js',
  'chrome-extension/lib/page-agent.js',
  'chrome-extension/popup.js',
  'console-export.js',
  'json_to_md.mjs',
  'scripts/sync-converter.mjs',
  'scripts/check-syntax.mjs',
  'scripts/security-check.mjs',
  'scripts/package-ext.mjs',
  'tests/converter.test.mjs',
];

for (const rel of FILES_TO_CHECK) {
  const fullPath = path.join(REPO_ROOT, rel);
  execFileSync(process.execPath, ['--check', fullPath], { stdio: 'inherit' });
  console.log(`[SYNTAX OK] ${rel}`);
}

execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts/sync-converter.mjs'), '--check'], {
  stdio: 'inherit',
});
