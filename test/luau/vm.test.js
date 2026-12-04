// test/luau/vm.test.js
// Unit & Real End-to-End Execution Tests untuk Tahap 5: Serializer & Luau VM Runtime Emitter.

import test from 'node:test';
import assert from 'node:assert/strict';
import fengari from 'fengari';
import { parse } from '../../src/luau/parser/index.js';
import { protect } from '../../src/luau/obfuscator/index.js';
import {
    emitLuauVM,
    encodeCustomBase64,
    decodeCustomBase64,
} from '../../src/luau/vm/index.js';

const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;

/**
 * Menjalankan script Luau/Lua hasil emitter langsung di engine Lua nyata (Fengari)
 * dan mengembalikan array seluruh nilai return-nya.
 */
function execInLua(luaCode, chunkArgs = []) {
    const L = lauxlib.luaL_newstate();
    lualib.luaL_openlibs(L);

    const loadStatus = lauxlib.luaL_loadbuffer(L, to_luastring(luaCode), null, to_luastring('=vm'));
    if (loadStatus !== lua.LUA_OK) {
        const msg = to_jsstring(lua.lua_tostring(L, -1));
        throw new Error(`Lua syntax/load error: ${msg}`);
    }

    // Push top-level chunk arguments (`...`)
    for (const arg of chunkArgs) {
        if (typeof arg === 'number') lua.lua_pushnumber(L, arg);
        else if (typeof arg === 'string') lua.lua_pushstring(L, to_luastring(arg));
        else if (typeof arg === 'boolean') lua.lua_pushboolean(L, arg);
        else lua.lua_pushnil(L);
    }

    const callStatus = lua.lua_pcall(L, chunkArgs.length, lua.LUA_MULTRET, 0);
    if (callStatus !== lua.LUA_OK) {
        const msg = to_jsstring(lua.lua_tostring(L, -1));
        throw new Error(`Lua runtime error: ${msg}`);
    }

    const nret = lua.lua_gettop(L);
    const results = [];
    for (let i = 1; i <= nret; i++) {
        const t = lua.lua_type(L, i);
        if (t === lua.LUA_TNIL) results.push(null);
        else if (t === lua.LUA_TBOOLEAN) results.push(lua.lua_toboolean(L, i));
        else if (t === lua.LUA_TNUMBER) results.push(lua.lua_tonumber(L, i));
        else if (t === lua.LUA_TSTRING) results.push(to_jsstring(lua.lua_tostring(L, i)));
        else results.push(`<${to_jsstring(lua.lua_typename(L, t))}>`);
    }
    return results;
}

function obfuscateAndRun(luauSource, options = {}, chunkArgs = []) {
    const bundle = protect(luauSource, options);
    const { code, serialized } = emitLuauVM(bundle, { minify: options.minify ?? true });
    // Pastikan output juga valid di-parse oleh LuauParser kita sendiri
    parse(code);
    return { code, serialized, bundle, returns: execInLua(code, chunkArgs) };
}

test('Custom shuffled Base64 encode/decode round-trips arbitrary bytes cleanly', () => {
    const alpha = 'zyxwvutsrqponmlkjihgfedcbaZYXWVUTSRQPONMLKJIHGFEDCBA9876543210/+';
    const sample = new Uint8Array([0, 1, 2, 127, 128, 254, 255, 42, 99, 13]);
    const enc = encodeCustomBase64(sample, alpha);
    const dec = decodeCustomBase64(enc, alpha);
    assert.deepEqual(Array.from(dec), Array.from(sample));
});

test('Real Lua VM execution: IEEE-754 numbers, floor div, precedence, and short-circuit logic', () => {
    const { returns } = obfuscateAndRun(`
        local pi = 3.141592653589793
        local neg = -0.000123456
        local big = 1_000_000_000
        local hex = 0xDEAD_BEEF
        local bin = 0b1010_0101
        local f1 = 17 // 5
        local f2 = -17 // 5
        local p1 = -2 ^ 3
        local p2 = 2 ^ 3 ^ 2
        local l1 = nil or "fallback"
        local l2 = false and "nope"
        return pi, neg, big, hex, bin, f1, f2, p1, p2, l1, l2
    `, { seed: 101 });

    assert.deepEqual(returns, [
        3.141592653589793,
        -0.000123456,
        1000000000,
        0xdeadbeef,
        0b10100101,
        3,
        -4,
        -8,
        512,
        'fallback',
        false,
    ]);
});

test('Real Lua VM execution: closures, recursion, mutable upvalues, and loop capture', () => {
    const { returns } = obfuscateAndRun(`
        local function fib(n: number): number
            if n <= 1 then return n end
            return fib(n - 1) + fib(n - 2)
        end

        local function makeCounter(start: number)
            local c = start
            return function(step: number)
                c += step
                return c
            end
        end

        local cnt = makeCounter(10)
        local r1 = cnt(5)
        local r2 = cnt(12)

        local getters = {}
        for i = 1, 5 do
            getters[i] = function() return i * i end
        end

        return fib(10), r1, r2, getters[1](), getters[3](), getters[5]()
    `, { seed: 202 });

    assert.deepEqual(returns, [55, 15, 27, 1, 9, 25]);
});

test('Real Lua VM execution: varargs, chunk args, multiret, embedded nils, and (f()) truncation', () => {
    const { returns } = obfuscateAndRun(`
        local c1, c2 = ...

        local function sparse()
            return nil, 42, nil, "end"
        end

        local function countArgs(...)
            return select("#", ...), ...
        end

        local n, a, b, c, d = countArgs(sparse())
        local trunc1, trunc2 = (sparse())
        local t1 = { 10, countArgs(7, 8) }
        local t2 = { 10, (countArgs(7, 8)) }

        return c1, c2, n, a, b, c, d, trunc1, trunc2, #t1, t1[4], #t2
    `, { seed: 303 }, ['hello', 99]);

    assert.deepEqual(returns, ['hello', 99, 4, null, 42, null, 'end', null, null, 4, 8, 2]);
});

test('Real Lua VM execution: Luau interpolated strings, if-expressions, compound ops, methods, loops & generalized iteration', () => {
    const src = `
        export type Player = { name: string, hp: number }

        local evals = 0
        local state = { hp = 50 }
        local function getState()
            evals += 1
            return state
        end
        getState().hp += 25
        getState().hp //= 3

        local label = if state.hp >= 25 then "OK" elseif state.hp > 0 then "LOW" else "DEAD"
        local msg = \`hp={state.hp}, label={label}, ok={true}, nilv={nil}, uni=🚀\`

        -- Loops: numeric for, while, repeat..until, generalized iteration, __iter, continue & break
        local numSum = 0
        for i = 1, 10 do
            if i % 2 == 0 then continue end
            if i > 7 then break end
            numSum += i
        end

        local repSum, k = 0, 0
        repeat
            k += 1
            local stop = k >= 4
            if k == 2 then continue end
            repSum += k
        until stop

        local arr = { 5, 10, 15 }
        local genSum = 0
        for _, v in arr do
            genSum += v
        end

        -- __iter metamethod support
        local custom = setmetatable({ 100, 200 }, {
            __iter = function(self)
                local idx = 0
                return function()
                    idx += 1
                    if idx <= #self then return idx, self[idx] end
                    return nil
                end
            end
        })
        local iterSum = 0
        for _, v in custom do
            iterSum += v
        end

        -- Method call
        local Box = { val = 10 }
        function Box:mul(x: number): number
            self.val *= x
            return self.val
        end

        return evals, msg, numSum, repSum, genSum, iterSum, Box:mul(4)
    `;

    // Uji di beberapa seed berbeda + mode readable (`minify: false`) & minified (`minify: true`)
    for (const [seed, minify] of [[404, true], [505, true], [606, false]]) {
        const { returns } = obfuscateAndRun(src, { seed, minify });
        assert.deepEqual(
            returns,
            [2, 'hp=25, label=OK, ok=true, nilv=nil, uni=🚀', 16, 8, 30, 300, 40],
            `Mismatch for seed=${seed}, minify=${minify}`
        );
    }
});

test('Security: string splitting, payload splitting, polymorphism, and anti-tamper detection', () => {
    const secret = 'TOP_SECRET_ROBLOX_REMOTE_TOKEN_777';
    const src = `local tok = "${secret}"\nreturn tok .. "_OK"`;

    const r1 = obfuscateAndRun(src, { seed: 1111, splitStrings: true, splitPayload: true });
    const r2 = obfuscateAndRun(src, { seed: 2222, splitStrings: true, splitPayload: true });

    // 1. Plaintext tidak boleh muncul di output
    assert.equal(r1.code.includes(secret), false);
    assert.equal(r2.code.includes(secret), false);

    // 2. Payload Base64 & alfabet utuh terpecah (tidak muncul sebagai 1 string utuh)
    assert.equal(r1.code.includes(r1.serialized.encodedPayload), false);
    assert.equal(r1.code.includes(r1.serialized.alphabet), false);

    // 3. Hasil runtime tetap tepat
    assert.deepEqual(r1.returns, [`${secret}_OK`]);
    assert.deepEqual(r2.returns, [`${secret}_OK`]);

    // 4. Polimorfisme: seed berbeda -> script VM berbeda total
    assert.notEqual(r1.code, r2.code);

    // 5. Anti-tamper: ubah 1 karakter pada salah satu chunk payload -> VM menolak eksekusi!
    const chunkMatch = r1.code.match(/"([A-Za-z0-9+/=]{14,})"/);
    assert.ok(chunkMatch, 'Should find a payload chunk string');
    const origChunk = chunkMatch[1];
    const flipChar = origChunk[4] === 'A' ? 'B' : 'A';
    const tamperedChunk = origChunk.slice(0, 4) + flipChar + origChunk.slice(5);
    const tamperedCode = r1.code.replace(`"${origChunk}"`, `"${tamperedChunk}"`);

    assert.throws(() => execInLua(tamperedCode), /Lua runtime error: VM/);
});

test('VM Anti-Hook: detects and blocks pcall, xpcall, string.char, debug.sethook, and spoofed debug.info/getinfo', () => {
    const { code } = obfuscateAndRun('return 42 + 8', { seed: 8080, antiHook: true });

    // Eksekusi normal pada runtime bersih -> sukses
    assert.deepEqual(execInLua(code), [50]);

    const attacks = [
        // 1. Hook `pcall` memakai wrapper Lua
        `local _op = pcall; pcall = function(f, ...) return _op(f, ...) end`,
        // 2. Hook `xpcall` memakai wrapper Lua
        `local _ox = xpcall; xpcall = function(f, h, ...) return _ox(f, h, ...) end`,
        // 3. Hook `string.char` untuk mencuri dekripsi string
        `local _oc = string.char; string.char = function(...) return _oc(...) end`,
        // 4. Pasang trace hook via `debug.sethook`
        `debug.sethook(function() end, "l")`,
        // 5. Spoof `debug.getinfo` agar selalu mengembalikan what = "C" (ditangkap closure probe!)
        `debug.getinfo = function() return { what = "C" } end`,
        // 6. Simulasi spoof Luau `debug.info` agar selalu mengembalikan "[C]" (ditangkap closure probe!)
        `debug.info = function() return "[C]" end`,
    ];

    for (const attackSetup of attacks) {
        const harness = `${attackSetup}\n${code}`;
        assert.throws(
            () => execInLua(harness),
            /Lua runtime error: VM/,
            `Anti-hook failed to block attack: ${attackSetup}`
        );
    }
});
