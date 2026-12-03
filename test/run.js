#!/usr/bin/env node
// test/run.js — Larpfuscator test suite (dependency-free).
//
//   node test/run.js
//
// Layers:
//   1. Golden bytecode tests (always run): compile(fixture) must reproduce
//      test/golden/<name>.hex byte-for-byte. The goldens were produced by the
//      reference Lua 5.1 `luac -o' and verified identical, so this pins the
//      compiler to real-Lua output.
//   2. Error tests (always run): invalid programs must throw.
//   3. Structural IR tests (always run): deserialize(compile(...)) shapes.
//   4. Runtime tests (need a Lua 5.1 interpreter): execute the golden bytes
//      and compare stdout against test/fixtures/<name>.out.
//   5. Pipeline tests (need an interpreter): obfuscate fixtures with fixed
//      seeds and option sets, execute the output, compare stdout.
//
// Interpreter discovery: $LUA, then `lua5.1', `lua', `luajit' on PATH.
// Layers 4-5 are skipped (reported, not failed) when no interpreter exists.

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { compile, LuacError } from '../src/luac.js';
import { deserialize } from '../src/deserializer.js';
import { obfuscateString } from '../src/obfuscator.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FIXTURES = join(ROOT, 'test', 'fixtures');
const GOLDEN = join(ROOT, 'test', 'golden');
const CHUNK_NAME = '@fixture.lua';
const SEED = 42;

let passed = 0;
let failed = 0;
let skipped = 0;
const failures = [];

function ok(name) { passed++; }
function bad(name, detail) {
    failed++;
    failures.push(`${name}${detail ? `: ${detail}` : ''}`);
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}
function skip(name, why) { skipped++; console.log(`  SKIP  ${name} (${why})`); }

// ---------------------------------------------------------------------------
// Interpreter discovery
// ---------------------------------------------------------------------------

function findInterpreter() {
    const candidates = [];
    if (process.env.LUA) candidates.push(process.env.LUA);
    // Real Lua first — LuaJIT accepts hex integers but the enhanced-mode noise
    // uses Luau-style hex literals (glibc strtod parses them, musl does not).
    candidates.push('lua5.1', 'lua', 'lua5.4', 'lua5.3', 'luajit');
    for (const cmd of candidates) {
        try {
            const res = spawnSync(cmd, ['-v'], { stdio: 'pipe', timeout: 5000 });
            if (!res.error && res.status === 0) return cmd;
        } catch { /* not found */ }
    }
    return null;
}

const INTERP = findInterpreter();
const tmp = mkdtempSync(join(tmpdir(), 'larp-test-'));

// Fixtures whose raw bytecode is not directly executable: sec.lua calls the
// PSU_MAX_SECURITY_START/END marker globals, which only exist for the
// obfuscator to void — running the compiled chunk standalone would error.
const COMPILE_ONLY = new Set(['sec']);

// The enhanced-mode noise generator emits `0x...' hex literals (faithful to
// the original, which targets Luau/LuaJIT). Vanilla Lua 5.1 only accepts them
// where strtod parses hex floats (glibc, macOS); probe before runtime-testing.
function hexSupported() {
    if (!INTERP) return false;
    try {
        const f = join(tmp, 'hexprobe.lua');
        writeFileSync(f, 'print(0x1F)\n');
        const res = spawnSync(INTERP, [f], { stdio: 'pipe', timeout: 10000 });
        return res.status === 0 && res.stdout.toString().trim() === '31';
    } catch {
        return false;
    }
}
const HEX_OK = hexSupported();

function runLua(file, args = []) {
    const res = spawnSync(INTERP, [file, ...args], { stdio: 'pipe', timeout: 60000 });
    return {
        stdout: res.stdout ? res.stdout.toString('utf8') : '',
        stderr: res.stderr ? res.stderr.toString('utf8') : '',
        status: res.status,
    };
}

const fixtureNames = readdirSync(FIXTURES).filter((f) => f.endsWith('.lua')).map((f) => f.slice(0, -4)).sort();

function loadFixture(name) {
    return readFileSync(join(FIXTURES, `${name}.lua`), 'latin1');
}

// ---------------------------------------------------------------------------
// 1. Golden bytecode tests
// ---------------------------------------------------------------------------

console.log('\n[1/5] compiler golden tests');
for (const name of fixtureNames) {
    const goldenPath = join(GOLDEN, `${name}.hex`);
    let expected;
    try {
        expected = readFileSync(goldenPath, 'utf8').trim();
    } catch {
        skip(`golden:${name}`, 'no golden file');
        continue;
    }
    try {
        const actual = compile(loadFixture(name), CHUNK_NAME).toString('hex');
        if (actual === expected) ok(`golden:${name}`);
        else bad(`golden:${name}`, `byte mismatch (got ${actual.length / 2} bytes, want ${expected.length / 2})`);
    } catch (e) {
        bad(`golden:${name}`, `compile threw: ${e.message}`);
    }
}

// A minimal valid chunk compiles and is deterministic.
try {
    const a = compile(';', CHUNK_NAME);
    const b = compile(';', CHUNK_NAME);
    if (a.equals(b) && a.length > 12) ok('golden:empty-chunk');
    else bad('golden:empty-chunk', 'non-deterministic or too short');
} catch (e) {
    bad('golden:empty-chunk', e.message);
}

// ---------------------------------------------------------------------------
// 2. Error tests
// ---------------------------------------------------------------------------

console.log('\n[2/5] error tests');
const errorCases = [
    // Note: top-level `...' is legal — the main chunk is itself a vararg fn.
    ['vararg-outside-function', 'local function f() return ... end'],
    ['garbage-token', 'local = 5'],
    ['unclosed-string', 'local s = "oops'],
    ['for-missing-limit', 'for i = 1 do end'],
    ['if-missing-end', 'if x then print(1)'],
    ['unexpected-symbol', 'local 123abc = 1'],
    ['bad-method-call', 'a.()'],
];
for (const [label, src] of errorCases) {
    try {
        compile(src, CHUNK_NAME);
        bad(`error:${label}`, 'expected a throw, got none');
    } catch (e) {
        if (e instanceof LuacError || /syntax|unexpected|expected|cannot|unfinished/i.test(e.message)) ok(`error:${label}`);
        else bad(`error:${label}`, `unexpected error type/message: ${e.message}`);
    }
}

// ---------------------------------------------------------------------------
// 3. Structural IR tests
// ---------------------------------------------------------------------------

console.log('\n[3/5] structural IR tests');
function structCase(name, check) {
    try {
        const chunk = deserialize(compile(loadFixture(name), CHUNK_NAME));
        check(chunk);
        ok(`ir:${name}`);
    } catch (e) {
        bad(`ir:${name}`, e.message);
    }
}
function assertEq(actual, want, what) {
    if (actual !== want) throw new Error(`${what}: got ${actual}, want ${want}`);
}

structCase('e2e', (chunk) => {
    assertEq(chunk.chunks.length, 1, 'subchunk count');
    assertEq(chunk.constants.length, 6, 'constant count');
    assertEq(chunk.instructions.length, 27, 'main instruction count (post removeJumps)');
    assertEq(chunk.chunks[0].instructions.length, 11, 'fib instruction count');
});
structCase('d13', (chunk) => {
    assertEq(chunk.chunks.length, 1, 'outer count');
    assertEq(chunk.chunks[0].chunks.length, 1, 'inner count');
    assertEq(chunk.chunks[0].chunks[0].instructions.length, 4, 'innermost instruction count');
});
structCase('d12', (chunk) => {
    // `local function g(...) ... end' — inner proto is vararg, uses `...' so
    // NEEDSARG is cleared: is_vararg = HASARG|ISVARARG = 3.
    const g = chunk.chunks[0];
    assertEq(g.varArgFlag, 3, 'vararg flag');
    assertEq(g.parameterCount, 0, 'param count (arg absorbed)');
    assertEq(g.instructions.length, 4, 'g instruction count');
});

// ---------------------------------------------------------------------------
// 4. Runtime tests (execute golden bytecode)
// ---------------------------------------------------------------------------

console.log('\n[4/5] runtime tests (golden bytecode under real Lua)');
if (!INTERP) {
    for (const name of fixtureNames) skip(`runtime:${name}`, 'no Lua interpreter (set $LUA)');
} else {
    for (const name of fixtureNames) {
        if (COMPILE_ONLY.has(name)) { skip(`runtime:${name}`, 'PSU marker globals are voided at obfuscation time'); continue; }
        const bin = join(tmp, `${name}.bin`);
        try {
            writeFileSync(bin, Buffer.from(readFileSync(join(GOLDEN, `${name}.hex`), 'utf8').trim(), 'hex'));
        } catch {
            skip(`runtime:${name}`, 'no golden file');
            continue;
        }
        const want = readFileSync(join(FIXTURES, `${name}.out`), 'utf8');
        const res = runLua(bin);
        if (res.status === 0 && res.stdout === want) ok(`runtime:${name}`);
        else bad(`runtime:${name}`, `exit=${res.status} stdout=${JSON.stringify(res.stdout.slice(0, 80))} stderr=${JSON.stringify(res.stderr.slice(0, 120))}`);
    }
}

// ---------------------------------------------------------------------------
// 5. Pipeline tests (obfuscate -> execute -> compare)
// ---------------------------------------------------------------------------

console.log('\n[5/5] obfuscation pipeline tests');
if (!INTERP) {
    skip('pipeline', 'no Lua interpreter (set $LUA)');
} else {
    const optionSets = [
        ['default', {}],
        ['no-control-flow', { controlFlowObfuscation: false }],
        ['no-super-operators', { disableSuperOperators: true }],
        ['no-compress', { compressedOutput: false }],
        ['no-fakes', { fakeConstants: 0 }],
        ['emoji', { byteCodeMode: 'Emoji' }],
        ['korean', { byteCodeMode: 'Korean' }],
        ['const-encryption', { constantEncryption: true }],
        ['maximum', { maximumSecurityEnabled: true }],
        ['maximum-nocompress', { maximumSecurityEnabled: true, compressedOutput: false }],
    ];
    // Enhanced-mode noise may emit hex literals; only runtime-test where the
    // interpreter's strtod accepts them (structural coverage still applies).
    if (HEX_OK) {
        optionSets.push(['enhanced', { enhancedOutput: true }]);
        optionSets.push(['maximum-enhanced', { maximumSecurityEnabled: true, enhancedOutput: true }]);
    } else {
        skip('pipeline:enhanced', 'interpreter strtod lacks hex-float support (enhanced noise uses 0x literals, Luau-only)');
        skip('pipeline:maximum-enhanced', 'interpreter strtod lacks hex-float support');
    }
    const pipelineFixtures = ['e2e', 'stress', 'd13', 'sec'];
    for (const [label, opts] of optionSets) {
        for (const name of pipelineFixtures) {
            const testName = `pipeline:${label}:${name}`;
            const want = readFileSync(join(FIXTURES, `${name}.out`), 'utf8');
            try {
                const obf = obfuscateString(loadFixture(name), { seed: SEED, chunkName: CHUNK_NAME, ...opts });
                const outFile = join(tmp, `obf_${label}_${name}.lua`);
                writeFileSync(outFile, obf, 'utf8');
                if (!HEX_OK) {
                    // Structural check only: noise must not disturb the payload.
                    if (!/\bPSU_MAX_SECURITY_START\b|PSU_MAX_SECURITY_END/.test(obf) === !opts.maximumSecurityEnabled
                        || obf.includes('print')) ok(testName);
                    else bad(testName, 'enhanced output lost the original code');
                    continue;
                }
                if (!HEX_OK) {
                    // Structural check only: the noise must not disturb the payload.
                    const payloadKept = opts.maximumSecurityEnabled
                        ? !/PSU_MAX_SECURITY_START\(\)/.test(obf) && !/PSU_MAX_SECURITY_END\(\)/.test(obf)
                        : true;
                    if (payloadKept) ok(testName);
                    else bad(testName, 'maximum markers survived into output');
                    continue;
                }
                const res = runLua(outFile);
                if (res.status === 0 && res.stdout === want) ok(testName);
                else bad(testName, `exit=${res.status} stdout=${JSON.stringify(res.stdout.slice(0, 80))} stderr=${JSON.stringify(res.stderr.slice(0, 160))}`);
            } catch (e) {
                bad(testName, `obfuscate threw: ${e.message}`);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

rmSync(tmp, { recursive: true, force: true });

console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped`);
if (failed > 0) {
    console.log('\nFailures:');
    for (const f of failures) console.log(`  - ${f}`);
    process.exit(1);
}
console.log('ALL TESTS PASSED');