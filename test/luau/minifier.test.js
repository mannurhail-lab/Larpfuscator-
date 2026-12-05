// test/luau/minifier.test.js
// Unit & Execution Tests untuk Luau Minifier (standalone & integrasi VM emitter + CLI).

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fengari from 'fengari';
import { minifyLuau, obfuscateLuau, parse } from '../../src/luau/index.js';

const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;

function execLua(code) {
    const L = lauxlib.luaL_newstate();
    lualib.luaL_openlibs(L);
    if (lauxlib.luaL_loadbuffer(L, to_luastring(code), null, to_luastring('=min')) !== lua.LUA_OK) {
        throw new Error(`Load error: ${to_jsstring(lua.lua_tostring(L, -1))}\nCode:\n${code}`);
    }
    const base = lua.lua_gettop(L) - 1;
    if (lua.lua_pcall(L, 0, lua.LUA_MULTRET, 0) !== lua.LUA_OK) {
        throw new Error(`Runtime error: ${to_jsstring(lua.lua_tostring(L, -1))}\nCode:\n${code}`);
    }
    const nret = lua.lua_gettop(L) - base;
    const out = [];
    for (let i = 1; i <= nret; i++) {
        const idx = base + i;
        const t = lua.lua_type(L, idx);
        if (t === lua.LUA_TNIL) out.push(null);
        else if (t === lua.LUA_TBOOLEAN) out.push(lua.lua_toboolean(L, idx));
        else if (t === lua.LUA_TNUMBER) out.push(lua.lua_tonumber(L, idx));
        else if (t === lua.LUA_TSTRING) out.push(to_jsstring(lua.lua_tostring(L, idx)));
        else out.push(`[${t}]`);
    }
    return out;
}

test('Minifier strips comments & redundant whitespace while preserving all lexical boundaries', () => {
    const src = `
-- Single line comment
--[[
   Multi-line comment block
]]
local firstNumber = 10;
local secondNumber = 4;
local diff = firstNumber - -secondNumber;
local text = 1 .. " items";
local tbl = { hello = 99 };
local lookup = tbl[ [[hello]] ];
local function wrap(val) return function() return val * 2 end end
local fn = wrap(lookup);
(function() end)()
return diff, text, fn()
`;
    const res = minifyLuau(src);
    assert.equal(res.code.includes('--'), false, 'Comments must be removed and `- -` must NOT become `--`');
    assert.equal(res.code.includes('\n'), false, 'Default minify should produce a single line');
    assert.ok(res.code.includes('- -'), 'Unary minus after minus must keep a space separator');
    assert.ok(res.code.includes('1 .." items"'), 'Number before `..` must keep a space separator');
    assert.ok(res.code.includes('[ [[hello]]]'), 'Bracket before `[[` must keep a space separator');
    assert.ok(res.stats.minifiedSize < res.stats.originalSize);
    assert.ok(res.stats.localsRenamed >= 5);

    // Eksekusi nyata di engine Lua -> hasil 100% identik dengan kode asli
    assert.deepEqual(execLua(res.code), execLua(src));
    assert.deepEqual(execLua(res.code), [14, '1 items', 198]);
});

test('Minifier scope-aware renaming handles shadowing, recursion, repeat-until, methods, and global collision avoidance', () => {
    const src = `
-- Global bernama 'a' dan 'b' agar renamer tidak pernah membajak nama global tersebut!
a = 100
b = 200

local value = 10
local value = value + 5 -- local shadowing: RHS harus tetap merujuk ke value=10

local function fib(num)
    if num <= 1 then return num end
    return fib(num - 1) + fib(num - 2)
end

local counter = 0
repeat
    local step = 3
    counter = counter + step
until counter >= 12 and step == 3

local obj = { total = 7 }
function obj:add(delta)
    self.total = self.total + delta
    return self.total
end

local acc = 0
for idx = 1, 4 do
    local inner = idx * 2
    acc = acc + inner
end

return a + b, value, fib(7), counter, obj:add(5), acc
`;
    const res = minifyLuau(src, { renameLocals: true });

    // Property `.total`, method `:add`, dan implicit `self` TIDAK boleh di-rename!
    assert.ok(res.code.includes('.total'), 'Table property `.total` must be preserved');
    assert.ok(res.code.includes(':add('), 'Method `:add` must be preserved');
    assert.ok(res.code.includes('self.total'), 'Implicit `self` must be preserved');
    // Nama lokal panjang harus sudah diperpendek
    assert.equal(res.code.includes('counter'), false);
    assert.equal(res.code.includes('delta'), false);

    assert.deepEqual(execLua(res.code), execLua(src));
    assert.deepEqual(execLua(res.code), [300, 15, 13, 12, 12, 20]);
});

test('Minifier preserves full Luau syntax: types, typeof(local), interpolated strings, compound ops, if-expr, @native', () => {
    const src = `
export type PlayerStats = { score: number, tag: string }

@native
local function computeScore(baseScore: number, bonus: number): number
    local currentTotal = baseScore
    currentTotal += bonus
    type LocalCopy = typeof(currentTotal)
    local label = \`score={currentTotal}\`
    local grade = if currentTotal >= 50 then "A" else "B"
    return (currentTotal :: LocalCopy) + #label + #grade
end

return computeScore(40, 15)
`;
    const res = minifyLuau(src, { renameLocals: true });

    // Harus tetap valid diparse oleh Luau Parser & dieksekusi oleh Luau VM Obfuscator!
    assert.doesNotThrow(() => parse(res.code));
    assert.ok(res.code.includes('export type PlayerStats'));
    assert.ok(res.code.includes('@native'));
    assert.equal(res.code.includes('currentTotal'), false, 'Local `currentTotal` (including inside typeof & interp string) should be renamed');

    // Jalankan hasil minify lewat pipeline obfuscateLuau + real Lua VM untuk verifikasi semantik 100%
    const vmOrig = obfuscateLuau(src, { preset: 'light', seed: 101 });
    const vmMin = obfuscateLuau(res.code, { preset: 'light', seed: 101 });
    assert.deepEqual(execLua(vmMin.code), execLua(vmOrig.code));
});

test('Minifier options: renameLocals=false, preserveLines=true, VM compactNames & CLI --minify-only', () => {
    const src = `
-- Header comment
local myVariable = 21
local myOther = myVariable * 2
return myOther
`;
    // 1. renameLocals: false -> nama lokal tetap utuh, komentar & spasi tetap dibuang
    const keepNames = minifyLuau(src, { renameLocals: false });
    assert.ok(keepNames.code.includes('myVariable'));
    assert.equal(keepNames.code.includes('--'), false);
    assert.equal(keepNames.code.includes('\n'), false);
    assert.deepEqual(execLua(keepNames.code), [42]);

    // 2. preserveLines: true -> baris tetap dipisah
    const keepLines = minifyLuau(src, { renameLocals: true, preserveLines: true });
    assert.ok(keepLines.code.split('\n').length >= 3);
    assert.deepEqual(execLua(keepLines.code), [42]);

    // 3. VM output dengan minify: true jauh lebih kecil dibanding minify: false dan menghilangkan nama helper internal
    const vmReadable = obfuscateLuau(src, { preset: 'medium', seed: 55, minify: false });
    const vmCompact = obfuscateLuau(src, { preset: 'medium', seed: 55, minify: true });
    assert.ok(vmCompact.code.length < vmReadable.code.length * 0.85, 'Minified VM should be significantly smaller');
    assert.equal(vmCompact.code.includes('_toint'), false, 'Internal VM helper name `_toint` should be minified');
    assert.equal(vmCompact.code.includes('_clen'), false, 'Internal VM helper name `_clen` should be minified');
    assert.deepEqual(execLua(vmCompact.code), [42]);

    // 4. CLI --minify-only bekerja dari stdin
    const cliOut = execFileSync('node', ['luau-cli.js', '-', '--minify-only'], {
        input: src,
        encoding: 'utf8',
    }).trim();
    assert.equal(cliOut.includes('--'), false);
    assert.equal(cliOut.includes('myVariable'), false);
    assert.deepEqual(execLua(cliOut), [42]);
});
