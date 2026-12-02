#!/usr/bin/env node
/**
 * Local JSON-to-Markdown CLI Converter (Zero Dependencies)
 *
 * Converts:
 *  - A single exported ChatGPT conversation .json file
 *  - A folder of .json files (e.g. raw-json/ from the Chrome extension or console script)
 *  - OpenAI's official Settings -> Export `conversations.json` array
 *
 * Uses the exact same converter logic as the Chrome extension (core/converter.js).
 *
 * Usage:
 *   node json_to_md.mjs <input.json | input-dir> [--out <output-dir>] [--no-thoughts] [--no-tools] [--branches]
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import converter from './core/converter.js';

const {
  convertConversationToMarkdown,
  extractConversationsFromExportData,
  deduplicateFilename,
} = converter;

function printUsage() {
  console.log(
    [
      'Usage:',
      '  node json_to_md.mjs <input.json | input-dir> [options]',
      '',
      'Options:',
      '  --out <dir>      Output folder for .md files (default: ./markdown-output)',
      '  --no-thoughts    Omit reasoning/thinking blocks',
      '  --no-tools       Omit tool calls, Code Interpreter & web browsing blocks',
      '  --branches       Include alternate edited / regenerated branches',
      '  -h, --help       Show this help message',
    ].join('\n')
  );
}

export function parseCliArgs(argv) {
  const args = argv.slice();
  const positional = [];
  const options = {
    outDir: null,
    includeThoughts: true,
    includeToolOutputs: true,
    includeAlternateBranches: false,
    help: false,
  };

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === '-h' || token === '--help') {
      options.help = true;
    } else if (token === '--out' || token === '-o') {
      if (i + 1 >= args.length) {
        throw new Error('Missing value for --out');
      }
      options.outDir = args[++i];
    } else if (token.startsWith('--out=')) {
      options.outDir = token.slice('--out='.length);
    } else if (token === '--no-thoughts') {
      options.includeThoughts = false;
    } else if (token === '--no-tools') {
      options.includeToolOutputs = false;
    } else if (token === '--branches') {
      options.includeAlternateBranches = true;
    } else if (token.startsWith('-')) {
      throw new Error(`Unknown option: ${token}`);
    } else {
      positional.push(token);
    }
  }

  return { inputPath: positional[0] || null, options };
}

export function convertJsonPathToMarkdownFiles(inputPath, options) {
  const resolvedInput = path.resolve(inputPath);
  if (!fs.existsSync(resolvedInput)) {
    throw new Error(`Input path does not exist: ${resolvedInput}`);
  }

  const stat = fs.statSync(resolvedInput);
  const jsonFiles = [];

  if (stat.isDirectory()) {
    const entries = fs.readdirSync(resolvedInput, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.json')) {
        jsonFiles.push(path.join(resolvedInput, entry.name));
      }
    }
    jsonFiles.sort();
  } else if (stat.isFile()) {
    jsonFiles.push(resolvedInput);
  } else {
    throw new Error(`Unsupported input type: ${resolvedInput}`);
  }

  const defaultOutDir = stat.isDirectory()
    ? path.join(resolvedInput, 'markdown-output')
    : path.join(path.dirname(resolvedInput), 'markdown-output');
  const outDir = path.resolve(options.outDir || defaultOutDir);
  fs.mkdirSync(outDir, { recursive: true });

  const usedFilenames = new Set();
  const written = [];
  const skipped = [];

  for (const filePath of jsonFiles) {
    let parsed;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      parsed = JSON.parse(raw);
    } catch (err) {
      skipped.push({ filePath, reason: `Invalid JSON: ${err.message}` });
      continue;
    }

    const conversations = extractConversationsFromExportData(parsed);
    if (conversations.length === 0) {
      skipped.push({ filePath, reason: 'No conversation mapping/messages found (e.g. metadata JSON)' });
      continue;
    }

    for (const conv of conversations) {
      const converted = convertConversationToMarkdown(conv, {
        includeThoughts: options.includeThoughts !== false,
        includeToolOutputs: options.includeToolOutputs !== false,
        includeAlternateBranches: options.includeAlternateBranches === true,
        source: Array.isArray(parsed) ? 'openai-official-export' : 'local-json-backup',
      });

      const uniqueBase = deduplicateFilename(converted.filenameBase, usedFilenames);
      const outFile = path.resolve(outDir, `${uniqueBase}.md`);
      const outDirPrefix = outDir.endsWith(path.sep) ? outDir : outDir + path.sep;
      if (!outFile.startsWith(outDirPrefix)) {
        throw new Error(`Blocked unsafe output path outside target directory: ${outFile}`);
      }
      try {
        const existingStat = fs.lstatSync(outFile);
        if (existingStat.isSymbolicLink()) {
          throw new Error(`Refusing to write through symbolic link: ${outFile}`);
        }
      } catch (statErr) {
        if (statErr && statErr.code !== 'ENOENT') {
          throw statErr;
        }
      }
      fs.writeFileSync(outFile, converted.markdown, 'utf8');
      written.push({
        sourceFile: filePath,
        outputFile: outFile,
        title: converted.metadata.title,
        conversationId: converted.metadata.conversationId,
        turns: converted.stats.turnCount,
      });
    }
  }

  return { outDir, written, skipped };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  try {
    const { inputPath, options } = parseCliArgs(process.argv.slice(2));
    if (options.help || !inputPath) {
      printUsage();
      process.exit(options.help ? 0 : 1);
    }

    const result = convertJsonPathToMarkdownFiles(inputPath, options);
    console.log(`Converted ${result.written.length} conversation(s) into: ${result.outDir}`);
    for (const item of result.written) {
      console.log(`  [OK] ${path.basename(item.outputFile)} (${item.turns} turns) — ${item.title}`);
    }
    for (const skip of result.skipped) {
      console.log(`  [SKIP] ${path.basename(skip.filePath)}: ${skip.reason}`);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
