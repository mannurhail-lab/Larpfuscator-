#!/usr/bin/env node
// cli.js - Larpfuscator (JS port): CLI entry point.
//
// Usage:
//   larpfuscator <input.lua> [options]
//
// Options:
//   -o, --output <file>     Output file (default: <input>.obf.lua)
//   -s, --seed <n>          RNG seed (default: random)
//   --maximum               Maximum security (number equations, VMKey gating)
//   --no-control-flow       Disable control-flow block shuffling
//   --no-super-operators    Disable super operators
//   --no-macros             Disable all macros (security + PSU_GETSTACK)
//   --no-compress           Disable bytecode compression
//   --bytecode-mode <mode>  Default | Numbers | Chinese | Arabic | Symbols1 |
//                           Symbols2 | Symbols3 | Korean | HexUpper |
//                           HexLower | Emoji | Greek
//   --fake-constants <n>    Number of fake constants (default 2000, 0 disables)
//   --enhanced              Enhanced output (extra generated Lua noise)
//   -h, --help              Show help

import { readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { obfuscateString } from './src/obfuscator.js';

const HELP = `Larpfuscator (JavaScript port) - Lua 5.1 / Luau obfuscator

Usage: larpfuscator <input.lua> [options]

Options:
  -o, --output <file>     Output file (default: <input>.obf.lua)
  -s, --seed <n>          RNG seed (default: random)
      --maximum           Maximum security
      --no-control-flow   Disable control-flow shuffling
      --no-super-operators
                          Disable super operators
      --no-macros         Disable macros
      --no-compress       Disable bytecode compression
      --bytecode-mode <m> Default|Numbers|Chinese|Arabic|Symbols1|Symbols2|
                          Symbols3|Korean|HexUpper|HexLower|Emoji|Greek
      --fake-constants <n>
                          Fake constants count (default 2000, 0 = none)
      --enhanced          Enhanced output
  -h, --help              Show this help
`;

function parseArgs(argv) {
    const settings = {};
    let input = null;
    let output = null;

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        switch (arg) {
            case '-h':
            case '--help':
                process.stdout.write(HELP);
                process.exit(0);
                break;
            case '-o':
            case '--output':
                output = argv[++i];
                break;
            case '-s':
            case '--seed':
                settings.seed = parseInt(argv[++i], 10);
                break;
            case '--maximum':
                settings.maximumSecurityEnabled = true;
                break;
            case '--no-control-flow':
                settings.controlFlowObfuscation = false;
                break;
            case '--no-super-operators':
                settings.disableSuperOperators = true;
                break;
            case '--no-macros':
                settings.disableAllMacros = true;
                break;
            case '--no-compress':
                settings.compressedOutput = false;
                break;
            case '--bytecode-mode':
                settings.byteCodeMode = argv[++i];
                break;
            case '--fake-constants':
                settings.fakeConstants = parseInt(argv[++i], 10);
                break;
            case '--enhanced':
                settings.enhancedOutput = true;
                break;
            default:
                if (arg.startsWith('-')) {
                    process.stderr.write(`Unknown option: ${arg}\n`);
                    process.exit(1);
                }
                input = arg;
                break;
        }
    }

    return { input, output, settings };
}

function main() {
    const { input, output, settings } = parseArgs(process.argv.slice(2));

    if (!input) {
        process.stderr.write(HELP);
        process.exit(1);
    }

    let source;
    try {
        source = readFileSync(input, 'utf8');
    } catch (e) {
        process.stderr.write(`Error reading input: ${e.message}\n`);
        process.exit(1);
    }

    let result;
    try {
        result = obfuscateString(source, settings);
    } catch (e) {
        process.stderr.write(`Obfuscation failed: ${e.message}\n`);
        if (settings.debugMode) console.error(e);
        process.exit(1);
    }

    const outFile = output || (basename(input, extname(input)) + '.obf.lua');
    const outPath = output ? output : join(process.cwd(), outFile);

    try {
        writeFileSync(outPath, result);
        process.stdout.write(`Obfuscated -> ${outPath} (${result.length} bytes)\n`);
    } catch (e) {
        process.stderr.write(`Error writing output: ${e.message}\n`);
        process.exit(1);
    }
}

main();