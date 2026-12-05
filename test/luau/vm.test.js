// test/luau/vm.test.js
// Unit & Real End-to-End Execution Tests untuk Tahap 5: Serializer & Luau VM Runtime Emitter.

import test from 'node:test';
import assert from 'node:assert/strict';
import fengari from 'fengari';
import { parse } from '../../src/luau/parser/index.js';
import { protect } from '../../src/luau/obfuscator/index.js';
import {
    emitLuauVM,
    serializeBundle,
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

test('Tier 1 Lazy Strings: unexecuted secrets are never decrypted on load, repeated reads stay exact', () => {
    const usedSecret = 'ALPHA_USED_TOKEN';
    const deadSecret = 'NEVER_DECRYPT_THIS_ZULU_SECRET';
    const src = `
local function getVal(flag)
    if flag then
        return "${usedSecret}"
    else
        return "${deadSecret}"
    end
end
return getVal(true), getVal(true)
`;
    // Matikan splitStrings & antiHook khusus di test spy ini agar kita bisa
    // memverifikasi apakah string di cabang mati pernah didekripsi via string.char.
    const lazyBundle = protect(src, {
        seed: 9101,
        lazyStrings: true,
        splitStrings: false,
        antiHook: false,
    });
    const lazyVm = emitLuauVM(lazyBundle, { minify: true, antiBeautify: false });

    const eagerBundle = protect(src, {
        seed: 9101,
        lazyStrings: false,
        splitStrings: false,
        antiHook: false,
    });
    const eagerVm = emitLuauVM(eagerBundle, { minify: true, antiBeautify: false });

    const makeSpyHarness = (vmCode) => `
local _seen = {}
local _origChar = string.char
string.char = function(...)
    local s = _origChar(...)
    _seen[#_seen + 1] = s
    return s
end
local a, b = (function(...) ${vmCode} end)()
local joined = table.concat(_seen)
return a, b, joined
`;

    // 1. Lazy mode: deadSecret TIDAK PERNAH didekripsi saat load atau eksekusi cabang lain!
    const [la, lb, lazySeen] = execInLua(makeSpyHarness(lazyVm.code));
    assert.equal(la, usedSecret);
    assert.equal(lb, usedSecret);
    assert.equal(lazySeen.includes(usedSecret), true, 'Used string should be decrypted on demand');
    assert.equal(lazySeen.includes(deadSecret), false, 'Dead-branch secret must NEVER be decrypted in lazy mode!');

    // 2. Kontras dengan eager mode: semua konstanta didekripsi di readProto()
    const [ea, eb, eagerSeen] = execInLua(makeSpyHarness(eagerVm.code));
    assert.equal(ea, usedSecret);
    assert.equal(eb, usedSecret);
    assert.equal(eagerSeen.includes(deadSecret), true, 'Eager mode decrypts all constants at load time');
});

test('Tier 1 Dynamic Opcodes: same virtual opcode at different PCs encodes to different bytes', () => {
    const src = `
local a = 10
local b = 20
local c = 30
local d = 40
return a + b + c + d
`;
    const bDyn = protect(src, {
        seed: 5511,
        dynamicOpcodes: true,
        controlFlow: false,
        deadBlocks: false,
        superOperators: false,
    });
    const bStatic = protect(src, {
        seed: 5511,
        dynamicOpcodes: false,
        controlFlow: false,
        deadBlocks: false,
        superOperators: false,
    });

    // Pastikan keduanya menghasilkan return value identik di real Lua VM
    const vmDyn = emitLuauVM(bDyn, { minify: true });
    const vmStatic = emitLuauVM(bStatic, { minify: true });
    assert.deepEqual(execInLua(vmDyn.code), [100]);
    assert.deepEqual(execInLua(vmStatic.code), [100]);

    // Verifikasi bahwa raw bytecode berbeda akibat rolling PC XOR pada byte opcode
    const sDyn = serializeBundle(bDyn);
    const sStatic = serializeBundle(bStatic);
    const bytesDyn = decodeCustomBase64(sDyn.encodedPayload, sDyn.alphabet);
    const bytesStatic = decodeCustomBase64(sStatic.encodedPayload, sStatic.alphabet);
    assert.equal(bytesDyn.length, bytesStatic.length);
    let diffCount = 0;
    for (let i = 0; i < bytesDyn.length; i++) {
        if (bytesDyn[i] !== bytesStatic[i]) diffCount++;
    }
    assert.ok(diffCount >= 4, `Expected PC-dependent opcode cipher to alter instruction bytes (diffs=${diffCount})`);

    // Verifikasi matematis langsung: untuk dua PC berbeda dengan virtual opcode sama,
    // nilai cipher ((pc+1)*k1 + pid*k3 + k2) & 0xff berbeda!
    const { k1, k2, k3 } = bDyn.profile.opcodeCipher;
    const sampleOp = bDyn.proto.code[0].op;
    const encPc0 = (sampleOp ^ (((1 * k1) + (bDyn.proto.id * k3) + k2) & 0xff)) & 0xff;
    const encPc1 = (sampleOp ^ (((2 * k1) + (bDyn.proto.id * k3) + k2) & 0xff)) & 0xff;
    assert.notEqual(encPc0, encPc1, 'Same virtual opcode at PC 0 vs PC 1 must encode to distinct bytes');
});

test('Tier 1 Handler Mutation & Decoy Handlers: 100% metamethod-safe across multiple seeds', () => {
    const src = `
local mt = {}
mt.__add = function(a, b) return setmetatable({ v = a.v + b.v }, mt) end
mt.__sub = function(a, b) return setmetatable({ v = a.v - b.v }, mt) end
mt.__mul = function(a, b) return setmetatable({ v = a.v * b.v }, mt) end
mt.__unm = function(a) return setmetatable({ v = -a.v }, mt) end
mt.__eq = function(a, b) return a.v == b.v end
mt.__lt = function(a, b) return a.v < b.v end
mt.__le = function(a, b) return a.v <= b.v end
mt.__concat = function(a, b) return tostring(a.v) .. ":" .. tostring(b.v) end
mt.__index = function(t, k) if k == "double" then return t.v * 2 end end

local x = setmetatable({ v = 10 }, mt)
local y = setmetatable({ v = 4 }, mt)
local z = (x + y - y) * setmetatable({ v = 3 }, mt)
local neg = -y
return z.v, z.double, neg.v, (x == setmetatable({ v = 10 }, mt)), (y < x), (y <= y), (x .. y)
`;
    // Uji lintas 5 seed agar seluruh varian mutasi handler ter-cover
    for (const seed of [101, 202, 303, 404, 505]) {
        const { returns, bundle } = obfuscateAndRun(src, {
            seed,
            mutateHandlers: true,
            decoyHandlers: true,
            maxDecoyHandlers: 8,
            dynamicOpcodes: true,
            lazyStrings: true,
        });
        assert.ok(bundle.stats.decoyHandlerCount > 0);
        assert.deepEqual(returns, [30, 60, -4, true, true, true, '10:4']);
    }
});

test('Tier 1 Anti-Beautifier: passes minified & line-shifted script, blocks beautified script', () => {
    const { code } = obfuscateAndRun('return 7 * 6', {
        seed: 7070,
        minify: true,
        antiBeautify: true,
        antiHook: true,
    });

    // 1. Script minified asli berjalan mulus
    assert.deepEqual(execInLua(code), [42]);

    // 2. Script di-embed / digeser 10 baris ke bawah (relative anchor check -> ZERO false positive!)
    const shifted = '\n'.repeat(10) + code;
    assert.deepEqual(execInLua(shifted), [42]);

    // 3. Simulasi beautifier memformat body VM menjadi multi-line -> LANGSUNG DITOLAK!
    const beautified = code
        .replace(/ then /g, ' then\n  ')
        .replace(/ do /g, ' do\n  ')
        .replace(/ end /g, '\nend ');
    assert.throws(
        () => execInLua(beautified),
        /Lua runtime error: VM/,
        'Anti-beautifier must reject multi-line formatted VM code'
    );

    // 4. Bahkan hanya memecah 1 baris di tengah body VM -> TETAP DITOLAK!
    const bodyStart = code.lastIndexOf('\n') + 1;
    const mid = bodyStart + Math.floor((code.length - bodyStart) / 2);
    const spaceNearMid = code.indexOf(' ', mid);
    assert.ok(spaceNearMid > bodyStart, 'Should find a token separator space inside minified VM body');
    const singleSplit = code.slice(0, spaceNearMid) + '\n' + code.slice(spaceNearMid + 1);
    assert.throws(
        () => execInLua(singleSplit),
        /Lua runtime error: VM/,
        'Anti-beautifier must reject even a single newline split inside VM body'
    );

    // 5. Jika minify: false atau antiBeautify: false, kode multi-line tetap diizinkan
    const readable = obfuscateAndRun('return 7 * 6', {
        seed: 7070,
        minify: false,
        antiBeautify: true,
    });
    assert.deepEqual(readable.returns, [42]);
    assert.ok(readable.code.split('\n').length > 20);
});

test('Tier 2 Encrypted Dispatch State Machine (flattenDispatch): replaces flat loop with XOR-transitioned FSM', () => {
    const src = `
local function fact(n)
    if n <= 1 then return 1 end
    return n * fact(n - 1)
end
local sum = 0
for i = 1, 5 do sum += fact(i) end
return sum
`;
    const flatBundle = protect(src, { seed: 31337, flattenDispatch: true });
    const flatVm = emitLuauVM(flatBundle, { minify: false });
    assert.deepEqual(execInLua(flatVm.code), [153]);

    // Pastikan loop flat `while _pc<=_clen do` digantikan oleh FSM `while _fsm~=`
    assert.equal(flatVm.code.includes('while _pc<=_clen do'), false, 'Flat dispatch loop must be eliminated');
    assert.ok(flatVm.code.includes('while _fsm~='), 'FSM outer loop must be present');
    assert.ok(flatVm.code.includes('_fsm=_bxor(_fsm,'), 'FSM must transition states via XOR deltas');
    const hardenedElseifs = (flatVm.code.match(/elseif _fsm==/g) || []).length;
    assert.equal(hardenedElseifs, 5, 'Hardened FSM should have 6 branches (S_BOOT + FETCH/DECODE/EXEC + 2 decoys)');

    // Mode non-hardened FSM memiliki 4 cabang (3 elseif)
    const basicFsmBundle = protect(src, { seed: 31337, flattenDispatch: true, hardenedFsm: false });
    const basicFsmVm = emitLuauVM(basicFsmBundle, { minify: false });
    const basicElseifs = (basicFsmVm.code.match(/elseif _fsm==/g) || []).length;
    assert.equal(basicElseifs, 3, 'Basic FSM should have 4 branches (1 if + 3 elseif)');
    assert.deepEqual(execInLua(basicFsmVm.code), [153]);

    // Toggling off tetap valid dan menghasilkan hasil identik
    const plainBundle = protect(src, { seed: 31337, flattenDispatch: false });
    const plainVm = emitLuauVM(plainBundle, { minify: false });
    assert.ok(plainVm.code.includes('while _pc<=_clen do'));
    assert.deepEqual(execInLua(plainVm.code), [153]);
});

test('Tier 2 Silent Checksum Key-Binding (bindIntegrityKey): tampering corrupts VM even if explicit check is patched out', () => {
    const secret = 'KEY_BIND_SECRET_OK';
    const src = `return "${secret}"`;
    const bundle = protect(src, {
        seed: 6464,
        antiTamper: true,
        bindIntegrityKey: true,
        splitPayload: false,
        splitStrings: false,
        dynamicOpcodes: true,
        lazyStrings: true,
    });
    const vm = emitLuauVM(bundle, { minify: false });

    // 1. Normal execution -> returns exact secret
    assert.deepEqual(execInLua(vm.code), [secret]);

    // 2. Patch keluar check eksplisit `if _chk~=_ec then _error("VM",0) end`
    const checkStmt = 'if _chk~=_ec then _error("VM",0) end';
    assert.ok(vm.code.includes(checkStmt), 'Explicit checksum guard should exist');
    const patchedClean = vm.code.replace(checkStmt, '');
    assert.deepEqual(execInLua(patchedClean), [secret], 'Un-tampered patched VM still runs');

    // 3. Kini tamper 1 karakter di tengah payload (setelah header) pada VM yang sudah di-patch!
    // Meskipun `if _chk~=_ec` telah dihapus, _rk2 dan _rks ikut berubah diam-diam -> eksekusi gagal/korup!
    const payloadMatch = patchedClean.match(/local _payload="([^"]+)"/);
    assert.ok(payloadMatch, 'Should locate _payload literal');
    const origPayload = payloadMatch[1];
    const flipIdx = Math.floor(origPayload.length * 0.65);
    const altChar = vm.serialized.alphabet.split('').find((ch) => ch !== origPayload[flipIdx]);
    const tamperedPayload = origPayload.slice(0, flipIdx) + altChar + origPayload.slice(flipIdx + 1);
    const patchedTampered = patchedClean.replace(
        `local _payload="${origPayload}"`,
        `local _payload="${tamperedPayload}"`
    );

    let gotSecret = false;
    try {
        const res = execInLua(patchedTampered);
        gotSecret = res[0] === secret;
    } catch {
        gotSecret = false;
    }
    assert.equal(
        gotSecret,
        false,
        'Tampered VM must NEVER recover the true secret even after patching out explicit checksum check!'
    );
});

test('Tier 2 MBA Operand Expressions & Polymorphic bxor: hides raw operand biases across all variants', () => {
    const src = `
local a, b, c = 12, 34, 56
local function calc(x, y) return (x * y) + (y - x) end
return calc(a, b) + c
`;
    const bxorSignatures = new Set();
    for (const seed of [11, 22, 33, 44, 55, 66]) {
        const bundle = protect(src, {
            seed,
            mbaExpressions: true,
            encodeOperands: true,
        });
        const vm = emitLuauVM(bundle, { minify: false });
        assert.deepEqual(execInLua(vm.code), [486]);

        // Pastikan tidak ada decode mentah polos `(_ins[2]-123)` tanpa pembungkus MBA
        assert.equal(
            /local _a,_b,_c=\(_ins\[2\][+-]\d+\),\(_ins\[3\][+-]\d+\),\(_ins\[4\][+-]\d+\)/.test(vm.code),
            false,
            'MBA operand decoding should replace plain (_ins[i]±bias) triplets'
        );

        // Kumpulkan varian bxor yang dihasilkan
        if (vm.code.includes('_x%4')) bxorSignatures.add('base4');
        else if (vm.code.includes('(_ax+_ay)%2')) bxorSignatures.add('branchless');
        else bxorSignatures.add('classic');
    }
    assert.ok(bxorSignatures.size >= 2, `Expected multiple polymorphic bxor variants, saw: ${[...bxorSignatures].join(', ')}`);
});

test('Tier 2 Anti-Env Tamper & Post-Load Payload Self-Wipe: blocks stdlib proxies & wipes raw payload before user code', () => {
    const src = `
local function makeReader()
    return function()
        return "AFTER_WIPE_LAZY_OK"
    end
end
return makeReader()()
`;
    // 1. Verifikasi wipePayload membersihkan buffer & kunci sebelum eksekusi user code,
    //    dan lazyStrings tetap berfungsi 100% setelah buffer mentah dihapus!
    const wipeBundle = protect(src, {
        seed: 9876,
        wipePayload: true,
        lazyStrings: true,
        antiEnvTamper: true,
        antiHook: true,
    });
    const readableVm = emitLuauVM(wipeBundle, { minify: false });
    assert.ok(readableVm.code.includes('_bytes=nil _payload=nil _alpha=nil'), 'Payload & byte buffers must be wiped');
    assert.deepEqual(execInLua(readableVm.code), ['AFTER_WIPE_LAZY_OK']);

    // 2. Uji serangan environment tampering pada build minified
    const minVm = emitLuauVM(wipeBundle, { minify: true });
    assert.deepEqual(execInLua(minVm.code), ['AFTER_WIPE_LAZY_OK']);

    const envAttacks = [
        // Pasang spy metatable pada tabel library bawaan
        `setmetatable(string, { __index = function() end })`,
        `setmetatable(table, { __index = function() end })`,
        `setmetatable(math, { __index = function() end })`,
        // Hook fungsi fundamental dengan wrapper Lua
        `local _of = math.floor; math.floor = function(x) return _of(x) end`,
        `local _or = rawget; rawget = function(t, k) return _or(t, k) end`,
        `local _og = getmetatable; getmetatable = function(t) return _og(t) end`,
    ];

    for (const attack of envAttacks) {
        assert.throws(
            () => execInLua(`${attack}\n${minVm.code}`),
            /Lua runtime error: VM/,
            `Anti-env tamper failed to block: ${attack}`
        );
    }
});

test('Tier 3 Encrypted Register Indexing (encryptRegisters): sparse affine register slots preserve closures, upvalues & varargs', () => {
    const src = `
local function makeCounter(start)
    local n = start
    return function(step)
        n += step
        return n
    end
end
local function multi(...)
    local a, b, c = ...
    return c, b, a
end
local c1 = makeCounter(10)
local x, y, z = multi("first", nil, "third")
return c1(5), c1(7), x, y, z
`;
    const encBundle = protect(src, { seed: 7331, encryptRegisters: true });
    const encVm = emitLuauVM(encBundle, { minify: false });
    const { step, offset } = encBundle.profile.registerCipher;

    assert.ok(step >= 3 && (step & 1) === 1, 'Register step should be odd >= 3');
    assert.ok(offset >= 117, 'Register offset should shift slots out of sequential array range');
    assert.ok(encVm.code.includes(`*${step}+${offset}`), 'Emitted VM must use affine register slot mapping');
    assert.ok(encVm.code.includes('local function _rsl('), 'Emitted VM must include encrypted range slice helper');
    assert.equal(encVm.code.includes('_R[_a]'), false, 'Direct unscrambled _R[_a] access must not exist');
    assert.deepEqual(execInLua(encVm.code), [15, 22, 'third', null, 'first']);

    // Mode non-encrypted tetap bekerja identik
    const plainBundle = protect(src, { seed: 7331, encryptRegisters: false });
    const plainVm = emitLuauVM(plainBundle, { minify: false });
    assert.deepEqual(execInLua(plainVm.code), [15, 22, 'third', null, 'first']);
});

test('Tier 3 Multi-Layer Stub & Layer 2 Envelope (multiLayerStub): Stage-0 shuffled builtins + transposition cipher without loadstring', () => {
    const src = `
local a, b, c = ...
return a, b, c, (a or "") .. ":" .. tostring(b)
`;
    const b1 = protect(src, { seed: 8811, multiLayerStub: true });
    const b2 = protect(src, { seed: 8822, multiLayerStub: true });
    const bOff = protect(src, { seed: 8811, multiLayerStub: false });

    const vm1 = emitLuauVM(b1, { minify: false });
    const vm2 = emitLuauVM(b2, { minify: false });
    const vmOff = emitLuauVM(bOff, { minify: false });

    // 1. Verifikasi Stage 0 wrapper tanpa loadstring & forward varargs akurat (termasuk nil)
    assert.ok(vm1.code.includes('return (function(_st0,...)'), 'Multi-layer stub must emit Stage-0 table bootstrapper');
    assert.equal(vm1.code.includes('loadstring'), false, 'Must NEVER use loadstring (Roblox Luau compatible)');
    assert.deepEqual(execInLua(vm1.code, ['hi', null, 99]), ['hi', null, 99, 'hi:nil']);
    assert.deepEqual(execInLua(vm2.code, ['hi', null, 99]), ['hi', null, 99, 'hi:nil']);
    assert.deepEqual(execInLua(vmOff.code, ['hi', null, 99]), ['hi', null, 99, 'hi:nil']);

    // 2. Payload terenkripsi Layer 2 berbeda dari Layer 1 saja
    assert.notEqual(vm1.serialized.encodedPayload, vmOff.serialized.encodedPayload);
    // 3. Seed berbeda menghasilkan urutan/kunci Stage 0 berbeda
    assert.notEqual(vm1.code, vm2.code);
});

test('Tier 3 Runtime Integrity Heartbeat (runtimeIntegrity): detects and kills late mid-execution hooks', () => {
    const src = `
_triggerAttack()
local total = 0
for i = 1, 45 do
    total += i
end
return total
`;
    const bundle = protect(src, {
        seed: 9909,
        runtimeIntegrity: true,
        antiHook: true,
        antiEnvTamper: true,
        bindIntegrityKey: true,
    });
    const vm = emitLuauVM(bundle, { minify: true });

    // 1. Callback jinak -> lolos semua heartbeat dan mengembalikan jumlah 1..45 = 1035
    const cleanHarness = `_triggerAttack = function() end\n${vm.code}`;
    assert.deepEqual(execInLua(cleanHarness), [1035]);

    // 2. Serangan late-hook yang dipasang SETELAH startup checks lulus!
    const lateAttacks = [
        // Pasang debug.sethook di tengah eksekusi
        `_triggerAttack = function() debug.sethook(function() end, "l") end`,
        // Hijack global pcall di tengah eksekusi
        `_triggerAttack = function() local _o = pcall; pcall = function(f, ...) return _o(f, ...) end end`,
        // Hijack string.char di tengah eksekusi untuk mencuri lazy strings
        `_triggerAttack = function() local _o = string.char; string.char = function(...) return _o(...) end end`,
    ];

    for (const attackSetup of lateAttacks) {
        assert.throws(
            () => execInLua(`${attackSetup}\n${vm.code}`),
            /Lua runtime error: VM/,
            `Runtime integrity heartbeat failed to catch mid-execution attack: ${attackSetup}`
        );
    }
});
