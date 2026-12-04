#!/usr/bin/env node
// luau-cli.js
// Tahap 6: CLI resmi untuk Larpfuscator Luau VM Obfuscator.

import fs from 'node:fs';
import {
    obfuscateLuau,
    tokenize,
    parse,
    compile,
    disassemble,
    PRESETS,
    LuauLexerError,
    LuauParseError,
    LuauCompileError,
} from './src/luau/index.js';

const USAGE = `Larpfuscator Luau VM Obfuscator (JavaScript)

Pemakaian:
  node luau-cli.js <input.luau | -> [opsi]

Opsi:
  -o, --output <file>        Simpan output ke file (default: stdout)
  -p, --preset <nama>        Preset proteksi: light | medium | maximum (default: medium)
  -s, --seed <angka>         Seed PRNG deterministik untuk build reproducible
      --no-minify            Generate kode VM dalam format rapi / readable
      --no-anti-tamper       Nonaktifkan cek integritas anti-tamper di VM
      --no-anti-hook         Nonaktifkan proteksi anti-hook (pcall/debug) di VM
      --no-string-split      Nonaktifkan pemecahan konstanta string & payload
      --no-watermark         Hapus komentar watermark header
      --watermark <teks>     Ganti teks komentar watermark
      --stats                Tampilkan statistik proteksi ke stderr
      --tokens               Dump hasil Tahap 1 (Lexer tokens) dalam JSON
      --ast                  Dump hasil Tahap 2 (Parser AST) dalam JSON
      --disasm               Dump hasil Tahap 3 (Bytecode disassembly)
  -h, --help                 Tampilkan bantuan ini
`;

function parseArgs(argv) {
    const opts = {
        input: null,
        output: null,
        preset: 'medium',
        seed: undefined,
        minify: true,
        antiTamper: true,
        antiHook: undefined,
        splitStrings: undefined,
        splitPayload: undefined,
        watermark: undefined,
        stats: false,
        mode: 'obfuscate',
        help: false,
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        switch (arg) {
            case '-h':
            case '--help':
                opts.help = true;
                break;
            case '-o':
            case '--output':
                opts.output = argv[++i];
                break;
            case '-p':
            case '--preset':
                opts.preset = argv[++i];
                break;
            case '-s':
            case '--seed': {
                const raw = argv[++i];
                const parsed = Number(raw);
                if (!Number.isFinite(parsed)) {
                    throw new Error(`Invalid seed value '${raw}'`);
                }
                opts.seed = parsed >>> 0;
                break;
            }
            case '--no-minify':
                opts.minify = false;
                break;
            case '--no-anti-tamper':
                opts.antiTamper = false;
                break;
            case '--no-anti-hook':
                opts.antiHook = false;
                break;
            case '--no-string-split':
                opts.splitStrings = false;
                opts.splitPayload = false;
                break;
            case '--no-watermark':
                opts.watermark = '';
                break;
            case '--watermark':
                opts.watermark = argv[++i];
                break;
            case '--stats':
                opts.stats = true;
                break;
            case '--tokens':
                opts.mode = 'tokens';
                break;
            case '--ast':
                opts.mode = 'ast';
                break;
            case '--disasm':
                opts.mode = 'disasm';
                break;
            default:
                if (arg.startsWith('-') && arg !== '-') {
                    throw new Error(`Unknown option: ${arg}`);
                }
                if (!opts.input) {
                    opts.input = arg;
                } else {
                    throw new Error(`Unexpected extra argument: ${arg}`);
                }
        }
    }

    return opts;
}

function readSource(inputPath) {
    if (inputPath === '-') {
        return fs.readFileSync(0, 'utf8');
    }
    return fs.readFileSync(inputPath, 'utf8');
}

function writeResult(outputPath, content) {
    if (outputPath) {
        fs.writeFileSync(outputPath, content, 'utf8');
    } else {
        process.stdout.write(content + (content.endsWith('\n') ? '' : '\n'));
    }
}

function main() {
    try {
        const opts = parseArgs(process.argv.slice(2));
        if (opts.help || !opts.input) {
            process.stdout.write(USAGE);
            process.exit(opts.help ? 0 : 1);
        }

        if (!PRESETS[opts.preset]) {
            throw new Error(`Unknown preset '${opts.preset}'. Valid: ${Object.keys(PRESETS).join(', ')}`);
        }

        const source = readSource(opts.input);

        if (opts.mode === 'tokens') {
            writeResult(opts.output, JSON.stringify(tokenize(source), null, 2));
            return;
        }
        if (opts.mode === 'ast') {
            writeResult(opts.output, JSON.stringify(parse(source), null, 2));
            return;
        }
        if (opts.mode === 'disasm') {
            const proto = compile(source, { chunkName: opts.input });
            writeResult(opts.output, disassemble(proto));
            return;
        }

        const callOpts = {
            preset: opts.preset,
            seed: opts.seed,
            minify: opts.minify,
            antiTamper: opts.antiTamper,
            watermark: opts.watermark,
            chunkName: opts.input,
        };
        if (opts.antiHook !== undefined) callOpts.antiHook = opts.antiHook;
        if (opts.splitStrings !== undefined) callOpts.splitStrings = opts.splitStrings;
        if (opts.splitPayload !== undefined) callOpts.splitPayload = opts.splitPayload;

        const result = obfuscateLuau(source, callOpts);

        writeResult(opts.output, result.code);

        if (opts.stats) {
            const s = result.stats;
            process.stderr.write(
                `[Larpfuscator Luau VM] preset=${result.preset} seed=${result.seed}\n` +
                `  instructions : ${s.originalInstructions} -> ${s.protectedInstructions}\n` +
                `  strings split: ${s.stringsSplit}\n` +
                `  blocks shuf  : ${s.blocksShuffled}\n` +
                `  super-ops    : ${s.superOpCount}\n` +
                `  virtual ops  : ${s.activeVirtualOpCount}\n` +
                `  enc strings  : ${s.encryptedStrings} (fake consts: ${s.fakeConstantsAdded})\n` +
                `  bytecode     : ${s.rawBytecodeBytes} bytes | output: ${s.outputSizeChars} chars\n`
            );
        }
    } catch (err) {
        if (err instanceof LuauLexerError || err instanceof LuauParseError) {
            process.stderr.write(err.format() + '\n');
        } else if (err instanceof LuauCompileError) {
            process.stderr.write(err.message + '\n');
        } else {
            process.stderr.write(`Error: ${err.message}\n`);
        }
        process.exit(1);
    }
}

main();
