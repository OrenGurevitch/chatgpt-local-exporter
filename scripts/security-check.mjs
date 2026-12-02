#!/usr/bin/env node
/**
 * Automated Zero-External-Network, MV3 Security & Public-Repo Hygiene Audit
 *
 * Verifies:
 * 1. Zero non-ChatGPT HTTP/HTTPS URLs across all runtime files.
 * 2. Zero dangerous code-execution or raw HTML DOM sinks across all runtime files.
 * 3. Valid Chrome Manifest V3 permissions, host_permissions, CSP, and PNG icon integrity.
 * 4. Same-origin relative API path guard present in both page-agent.js and console-export.js.
 * 5. Repo-wide hygiene: zero Hebrew characters ([\u0590-\u05FF]), zero local machine home
 *    paths, and zero leftover temp/scratch/private audit files.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const RUNTIME_FILES = [
  'core/converter.js',
  'json_to_md.mjs',
  'console-export.js',
  'chrome-extension/manifest.json',
  'chrome-extension/popup.html',
  'chrome-extension/popup.css',
  'chrome-extension/popup.js',
  'chrome-extension/lib/converter.js',
  'chrome-extension/lib/page-agent.js',
];

const FORBIDDEN_SINKS = [
  { name: 'eval()', re: /\beval\s*\(/ },
  { name: 'new Function', re: /\bnew\s+Function\b/ },
  { name: '.innerHTML', re: /\.innerHTML\b/ },
  { name: '.outerHTML', re: /\.outerHTML\b/ },
  { name: 'document.write', re: /\bdocument\.write\b/ },
  { name: 'XMLHttpRequest', re: /\bXMLHttpRequest\b/ },
  { name: 'WebSocket', re: /\bWebSocket\b/ },
  { name: 'sendBeacon', re: /\bsendBeacon\b/ },
];

const URL_RE = /https?:\/\/[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/g;
const ALLOWED_URL_ORIGINS = new Set(['https://chatgpt.com']);
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const HEBREW_RE = /[\u0590-\u05FF]/;
const MAC_HOME_RE = new RegExp('/' + 'Users' + '/');
const WIN_HOME_RE = new RegExp('[A-Za-z]:\\\\' + 'Users' + '\\\\');

const FORBIDDEN_ARTIFACT_NAMES = new Set([
  '.DS_Store',
  'Thumbs.db',
  'scratch',
  'tmp',
  'temp',
  'render-tmp',
]);
const FORBIDDEN_TEMP_EXT_RE = /\.(tmp|bak|orig|swp|log)$/i;
const BINARY_EXT_RE = /\.(png|jpg|jpeg|gif|ico|webp|zip)$/i;

const errors = [];

// 1 & 2. Scan all runtime files for forbidden sinks and external URLs
for (const rel of RUNTIME_FILES) {
  const fullPath = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(fullPath)) {
    errors.push(`Missing runtime file: ${rel}`);
    continue;
  }
  const content = fs.readFileSync(fullPath, 'utf8');

  for (const sink of FORBIDDEN_SINKS) {
    if (sink.re.test(content)) {
      errors.push(`Forbidden sink "${sink.name}" found in ${rel}`);
    }
  }

  const urls = content.match(URL_RE) || [];
  for (const url of urls) {
    if (!ALLOWED_URL_ORIGINS.has(url.toLowerCase())) {
      errors.push(`Disallowed external URL "${url}" found in ${rel}`);
    }
  }
}

// 3. Validate Chrome Extension MV3 manifest, permissions, CSP, and PNG icons
const extDir = path.join(REPO_ROOT, 'chrome-extension');
const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));

if (manifest.manifest_version !== 3) {
  errors.push(`Expected manifest_version 3, got ${manifest.manifest_version}`);
}

const expectedPerms = ['downloads', 'scripting', 'tabs'];
const actualPerms = Array.isArray(manifest.permissions) ? manifest.permissions.slice().sort() : [];
if (JSON.stringify(actualPerms) !== JSON.stringify(expectedPerms)) {
  errors.push(`Unexpected permissions: ${JSON.stringify(actualPerms)} (expected ${JSON.stringify(expectedPerms)})`);
}

const actualHosts = Array.isArray(manifest.host_permissions) ? manifest.host_permissions : [];
if (JSON.stringify(actualHosts) !== JSON.stringify(['https://chatgpt.com/*'])) {
  errors.push(`Unexpected host_permissions: ${JSON.stringify(actualHosts)}`);
}

const csp = manifest.content_security_policy && manifest.content_security_policy.extension_pages;
if (typeof csp !== 'string' || !csp.includes("script-src 'self'") || !csp.includes("connect-src 'none'")) {
  errors.push(`Weak or missing extension_pages CSP: ${String(csp)}`);
}

if (!manifest.action || !fs.existsSync(path.join(extDir, manifest.action.default_popup || ''))) {
  errors.push('Missing action.default_popup file');
}

for (const [sizeKey, iconRel] of Object.entries(manifest.icons || {})) {
  const iconFull = path.join(extDir, iconRel);
  if (!fs.existsSync(iconFull)) {
    errors.push(`Missing icon file: ${iconRel}`);
    continue;
  }
  const buf = fs.readFileSync(iconFull);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    errors.push(`Invalid PNG signature in ${iconRel}`);
    continue;
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const expectedDim = Number(sizeKey);
  if (width !== expectedDim || height !== expectedDim) {
    errors.push(`Icon ${iconRel} dimensions ${width}x${height} do not match manifest key ${sizeKey}`);
  }
}

// 4. Verify relative API path guard exists in network-capable runtime files
for (const netFile of ['chrome-extension/lib/page-agent.js', 'console-export.js']) {
  const src = fs.readFileSync(path.join(REPO_ROOT, netFile), 'utf8');
  if (!src.includes('assertSameOriginApiPath(') || !src.includes('ALLOWED_RELATIVE_API_RE')) {
    errors.push(`Missing same-origin relative API guard in ${netFile}`);
  }
}

// 5. Repo-wide hygiene scan: zero Hebrew chars, zero local home paths, zero temp/scratch files
let scannedTextFiles = 0;

function walkRepo(dir, relPrefix = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'dist') {
      continue;
    }
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);

    if (FORBIDDEN_ARTIFACT_NAMES.has(entry.name)) {
      errors.push(`Forbidden scratch/temp/private artifact present: ${rel}`);
      continue;
    }
    if (entry.isFile() && FORBIDDEN_TEMP_EXT_RE.test(entry.name)) {
      errors.push(`Forbidden temporary file present: ${rel}`);
      continue;
    }

    if (entry.isDirectory()) {
      walkRepo(full, rel);
    } else if (entry.isFile() && !BINARY_EXT_RE.test(entry.name)) {
      scannedTextFiles += 1;
      const text = fs.readFileSync(full, 'utf8');
      if (HEBREW_RE.test(text)) {
        errors.push(`Unexpected Hebrew character found in ${rel}`);
      }
      if (MAC_HOME_RE.test(text) || WIN_HOME_RE.test(text)) {
        errors.push(`Local machine home path found in ${rel}`);
      }
    }
  }
}

walkRepo(REPO_ROOT);

if (errors.length > 0) {
  console.error('[SECURITY AUDIT FAILED]');
  for (const e of errors) {
    console.error(`  - ${e}`);
  }
  process.exit(1);
}

console.log(
  `[SECURITY AUDIT OK] Checked ${RUNTIME_FILES.length} runtime files, MV3 manifest, CSP, 3 PNG icons, same-origin API guards, and ${scannedTextFiles} repo text files for hygiene.`
);
