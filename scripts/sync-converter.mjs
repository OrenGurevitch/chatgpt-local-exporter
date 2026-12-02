#!/usr/bin/env node
/**
 * Synchronizes core/converter.js into:
 *   1. chrome-extension/lib/converter.js
 *   2. console-export.js (verbatim embedded core section)
 *
 * Usage:
 *   node scripts/sync-converter.mjs          # Sync mirrors in place
 *   node scripts/sync-converter.mjs --check  # Verify parity without modifying files (CI mode)
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const CORE_PATH = path.join(REPO_ROOT, 'core/converter.js');
const EXT_CORE_PATH = path.join(REPO_ROOT, 'chrome-extension/lib/converter.js');
const CONSOLE_PATH = path.join(REPO_ROOT, 'console-export.js');

const BEGIN_MARKER = '  (function (globalThis) {\n    const module = undefined;\n';
const END_MARKER = '\n  })(__coreRoot);';

const checkOnly = process.argv.includes('--check');

function buildExpectedConsoleSource(existingConsoleSrc, coreSrc) {
  const startIdx = existingConsoleSrc.indexOf(BEGIN_MARKER);
  const endIdx = startIdx >= 0 ? existingConsoleSrc.indexOf(END_MARKER, startIdx) : -1;
  if (startIdx === -1 || endIdx === -1) {
    throw new Error('Could not find core converter mirror markers in console-export.js');
  }
  return (
    existingConsoleSrc.slice(0, startIdx + BEGIN_MARKER.length) +
    coreSrc.trimEnd() +
    existingConsoleSrc.slice(endIdx)
  );
}

const coreSrc = fs.readFileSync(CORE_PATH, 'utf8');
const currentExtSrc = fs.existsSync(EXT_CORE_PATH) ? fs.readFileSync(EXT_CORE_PATH, 'utf8') : '';
const currentConsoleSrc = fs.readFileSync(CONSOLE_PATH, 'utf8');
const expectedConsoleSrc = buildExpectedConsoleSource(currentConsoleSrc, coreSrc);

if (checkOnly) {
  let ok = true;
  if (currentExtSrc !== coreSrc) {
    console.error('[OUT OF SYNC] chrome-extension/lib/converter.js differs from core/converter.js');
    ok = false;
  }
  if (currentConsoleSrc !== expectedConsoleSrc) {
    console.error('[OUT OF SYNC] console-export.js embedded core differs from core/converter.js');
    ok = false;
  }
  if (!ok) {
    console.error('Run `npm run sync` to update mirrors.');
    process.exit(1);
  }
  console.log('[SYNC OK] chrome-extension/lib/converter.js and console-export.js match core/converter.js');
  process.exit(0);
}

fs.mkdirSync(path.dirname(EXT_CORE_PATH), { recursive: true });
fs.writeFileSync(EXT_CORE_PATH, coreSrc, 'utf8');
fs.writeFileSync(CONSOLE_PATH, expectedConsoleSrc, 'utf8');
console.log('[SYNCED] Updated chrome-extension/lib/converter.js and console-export.js from core/converter.js');
