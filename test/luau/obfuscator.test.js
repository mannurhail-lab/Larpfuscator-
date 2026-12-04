// test/luau/obfuscator.test.js
// Unit test lengkap + Protected-VM Evaluator untuk Tahap 4: VM Protection & Obfuscation Passes.

import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, OpCode } from '../../src/luau/compiler/index.js';
import { protect, decryptStringBytes } from '../../src/luau/obfuscator/index.js';

// -----------------------------------------------------------------------------
// Protected-Bundle Reference VM (mengeksekusi bytecode yang SUDAH di-obfuscate)
// -----------------------------------------------------------------------------

function isTruthy(v) {
    return v !== null && v !== undefined && v !== false;
}

function luaMod(a, b) {
    return a - Math.floor(a / b) * b;
}

function luaToString(v) {
    if (v === null || v === undefined) return 'nil';
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    return String(v);
}

function tableLen(t) {
    let n = 0;
    while (t.has(n + 1) && t.get(n + 1) !== null && t.get(n + 1) !== undefined) n++;
    return n;
}

function runProtectedBundle(bundle, chunkArgs = []) {
    const { proto: rootProto, profile } = bundle;
    const { reverseOpcodeMap, constantCipher } = profile;

    function nextFn(tbl, key) {
        const keys = [];
        for (const [k, v] of tbl.entries()) {
            if (v !== null && v !== undefined) keys.push(k);
        }
        if (key === null || key === undefined) {
            return keys.length === 0 ? [null] : [keys[0], tbl.get(keys[0])];
        }
        const idx = keys.indexOf(key);
        if (idx === -1 || idx + 1 >= keys.length) return [null];
        const nk = keys[idx + 1];
        return [nk, tbl.get(nk)];
    }

    const env = new Map([
        ['tostring', (v) => [luaToString(v)]],
        ['type', (v) => {
            if (v === null || v === undefined) return ['nil'];
            if (v instanceof Map) return ['table'];
            if (typeof v === 'function') return ['function'];
            return [typeof v];
        }],
        ['next', nextFn],
        ['pairs', (tbl) => [nextFn, tbl, null]],
    ]);

    function instantiate(proto, upvals) {
        // Dekripsi string constants memakai constantCipher saat load (persis seperti VM Tahap 5)
        const K = proto.constants.map((c, idx) => {
            if (c.encrypted) {
                return decryptStringBytes(c.bytes, proto.id, idx, constantCipher);
            }
            return c.value;
        });

        return function vmClosure(...callArgs) {
            const R = new Array(Math.max(proto.maxStackSize, 16)).fill(null);
            const openUpvals = new Map();

            for (let i = 0; i < proto.numParams; i++) {
                R[i] = i < callArgs.length ? callArgs[i] : null;
            }
            const varargs = proto.isVararg ? callArgs.slice(proto.numParams) : [];

            function getOpenUpval(reg) {
                if (!openUpvals.has(reg)) {
                    openUpvals.set(reg, { open: true, stack: R, reg, value: null });
                }
                return openUpvals.get(reg);
            }

            function closeUpvals(fromReg) {
                for (const [reg, uv] of openUpvals.entries()) {
                    if (reg >= fromReg) {
                        uv.value = uv.stack[uv.reg];
                        uv.open = false;
                        openUpvals.delete(reg);
                    }
                }
            }

            let pc = 0;
            let top = proto.maxStackSize - 1;
            const code = proto.code;
            let steps = 0;

            function execStandard(baseOp, a, b, c) {
                switch (baseOp) {
                    case OpCode.LOADNIL:
                        for (let i = a; i <= a + b; i++) R[i] = null;
                        return null;
                    case OpCode.LOADBOOL:
                        R[a] = b !== 0;
                        if (c !== 0) pc++;
                        return null;
                    case OpCode.LOADK:
                        R[a] = K[b];
                        return null;
                    case OpCode.MOVE:
                        R[a] = R[b];
                        return null;
                    case OpCode.GETGLOBAL:
                        R[a] = env.has(K[b]) ? env.get(K[b]) : null;
                        return null;
                    case OpCode.SETGLOBAL:
                        env.set(K[b], R[a]);
                        return null;
                    case OpCode.GETUPVAL: {
                        const uv = upvals[b];
                        R[a] = uv.open ? uv.stack[uv.reg] : uv.value;
                        return null;
                    }
                    case OpCode.SETUPVAL: {
                        const uv = upvals[b];
                        if (uv.open) uv.stack[uv.reg] = R[a];
                        else uv.value = R[a];
                        return null;
                    }
                    case OpCode.CLOSE:
                        closeUpvals(a);
                        return null;
                    case OpCode.NEWTABLE:
                        R[a] = new Map();
                        return null;
                    case OpCode.GETTABLE:
                        R[a] = R[b].has(R[c]) ? R[b].get(R[c]) : null;
                        return null;
                    case OpCode.GETTABLEK:
                        R[a] = R[b].has(K[c]) ? R[b].get(K[c]) : null;
                        return null;
                    case OpCode.SETTABLE:
                        if (R[c] === null || R[c] === undefined) R[a].delete(R[b]);
                        else R[a].set(R[b], R[c]);
                        return null;
                    case OpCode.SETTABLEK:
                        if (R[c] === null || R[c] === undefined) R[a].delete(K[b]);
                        else R[a].set(K[b], R[c]);
                        return null;
                    case OpCode.SETLIST: {
                        const count = b === 0 ? top - a : b;
                        for (let i = 1; i <= count; i++) {
                            const val = R[a + i];
                            if (val === null || val === undefined) R[a].delete(c + i);
                            else R[a].set(c + i, val);
                        }
                        return null;
                    }
                    case OpCode.SELF: {
                        const obj = R[b];
                        R[a + 1] = obj;
                        R[a] = obj.has(K[c]) ? obj.get(K[c]) : null;
                        return null;
                    }
                    case OpCode.ADD: R[a] = R[b] + R[c]; return null;
                    case OpCode.SUB: R[a] = R[b] - R[c]; return null;
                    case OpCode.MUL: R[a] = R[b] * R[c]; return null;
                    case OpCode.DIV: R[a] = R[b] / R[c]; return null;
                    case OpCode.IDIV: R[a] = Math.floor(R[b] / R[c]); return null;
                    case OpCode.MOD: R[a] = luaMod(R[b], R[c]); return null;
                    case OpCode.POW: R[a] = Math.pow(R[b], R[c]); return null;
                    case OpCode.UNM: R[a] = -R[b]; return null;
                    case OpCode.NOT: R[a] = !isTruthy(R[b]); return null;
                    case OpCode.LEN:
                        R[a] = typeof R[b] === 'string' ? R[b].length : tableLen(R[b]);
                        return null;
                    case OpCode.CONCAT: {
                        let s = '';
                        for (let i = b; i <= c; i++) s += String(R[i]);
                        R[a] = s;
                        return null;
                    }
                    case OpCode.TOSTRING:
                        R[a] = luaToString(R[b]);
                        return null;
                    case OpCode.EQ:  R[a] = R[b] === R[c]; return null;
                    case OpCode.NEQ: R[a] = R[b] !== R[c]; return null;
                    case OpCode.LT:  R[a] = R[b] < R[c]; return null;
                    case OpCode.LE:  R[a] = R[b] <= R[c]; return null;
                    case OpCode.JMP:
                        if (a > 0) closeUpvals(a - 1);
                        pc = b;
                        return null;
                    case OpCode.JUMPIF:
                        if (isTruthy(R[a])) pc = b;
                        return null;
                    case OpCode.JUMPIFNOT:
                        if (!isTruthy(R[a])) pc = b;
                        return null;
                    case OpCode.CALL: {
                        const fn = R[a];
                        const argEnd = b === 0 ? top : a + b - 1;
                        const args = [];
                        for (let i = a + 1; i <= argEnd; i++) args.push(R[i]);
                        const res = fn(...args);
                        const rets = Array.isArray(res) ? res : [res];
                        if (c === 0) {
                            for (let i = 0; i < rets.length; i++) R[a + i] = rets[i];
                            top = a + rets.length - 1;
                        } else {
                            for (let i = 0; i < c - 1; i++) {
                                R[a + i] = i < rets.length ? rets[i] : null;
                            }
                        }
                        return null;
                    }
                    case OpCode.RETURN: {
                        closeUpvals(0);
                        if (b === 1) return [];
                        const end = b === 0 ? top : a + b - 2;
                        const res = [];
                        for (let i = a; i <= end; i++) res.push(R[i]);
                        return res;
                    }
                    case OpCode.CLOSURE: {
                        const subProto = proto.protos[b];
                        const subUpvals = subProto.upvalues.map((u) =>
                            u.isLocal ? getOpenUpval(u.index) : upvals[u.index]
                        );
                        R[a] = instantiate(subProto, subUpvals);
                        return null;
                    }
                    case OpCode.VARARG: {
                        if (b === 0) {
                            for (let i = 0; i < varargs.length; i++) R[a + i] = varargs[i];
                            top = a + varargs.length - 1;
                        } else {
                            for (let i = 0; i < b - 1; i++) {
                                R[a + i] = i < varargs.length ? varargs[i] : null;
                            }
                        }
                        return null;
                    }
                    case OpCode.FORPREP:
                        R[a] = Number(R[a]) - Number(R[a + 2]);
                        pc = b;
                        return null;
                    case OpCode.FORLOOP: {
                        const step = R[a + 2];
                        const idx = R[a] + step;
                        R[a] = idx;
                        if ((step >= 0 && idx <= R[a + 1]) || (step < 0 && idx >= R[a + 1])) {
                            R[a + 3] = idx;
                            pc = b;
                        }
                        return null;
                    }
                    case OpCode.FORGPREP:
                        if (R[a] instanceof Map) {
                            R[a + 1] = R[a];
                            R[a] = nextFn;
                            R[a + 2] = null;
                        }
                        pc = b;
                        return null;
                    case OpCode.FORGLOOP: {
                        const res = R[a](R[a + 1], R[a + 2]);
                        for (let i = 0; i < c; i++) {
                            R[a + 3 + i] = i < res.length ? res[i] : null;
                        }
                        if (R[a + 3] !== null && R[a + 3] !== undefined) {
                            R[a + 2] = R[a + 3];
                            pc = b;
                        }
                        return null;
                    }
                    default:
                        throw new Error(`Unknown base opcode ${baseOp}`);
                }
            }

            while (pc < code.length) {
                if (++steps > 300000) throw new Error('Protected VM limit exceeded');
                const ins = code[pc++];
                const desc = reverseOpcodeMap.get(ins.op);
                if (!desc) throw new Error(`Unknown virtual opcode ${ins.op}`);

                const { biases } = desc;
                const a = ins.a - biases.a;
                const b = ins.b - biases.b;
                const c = ins.c - biases.c;

                if (desc.kind === 'super') {
                    const d = ins.d - biases.d;
                    const e = ins.e - biases.e;
                    const f = ins.f - biases.f;
                    execStandard(desc.steps[0], a, b, c);
                    execStandard(desc.steps[1], d, e, f);
                } else {
                    const ret = execStandard(desc.baseOp, a, b, c);
                    if (ret !== null) return ret;
                }
            }

            return [];
        };
    }

    return instantiate(rootProto, [])(...chunkArgs);
}

// -----------------------------------------------------------------------------
// Test Cases
// -----------------------------------------------------------------------------

const COMPLEX_LUAU_SCRIPT = `
export type Stats = { score: number, label: string }

@native
local function fib(n: number): number
    if n <= 1 then return n end
    return fib(n - 1) + fib(n - 2)
end

local function makeAcc(init: number)
    local total = init
    return function(x: number)
        total += x
        return total
    end
end

local acc = makeAcc(10)
local a1 = acc(5)
local a2 = acc(7)

local fns = {}
for i = 1, 5 do
    if i == 3 then continue end
    fns[i] = function() return i * 10 end
end

local data = { 10, 20, 30, 40 }
local sum = 0
for _, v in data do
    if v == 20 then continue end
    sum += v
end

local function multi() return 7, 8, 9 end
local m1, m2 = (multi())
local t = { 1, multi() }

local tag = if sum > 50 then "🚀 Tinggi" else "Rendah"
local msg = \`fib={fib(9)}, sum={sum}, tag={tag}, div={19 // 4}\`

return a1, a2, fns[1](), fns[5](), m1, m2, #t, t[4], msg
`;

test('All protection passes preserve 100% exact Luau semantics across multiple seeds', () => {
    const expected = [15, 22, 10, 50, 7, null, 4, 9, 'fib=34, sum=80, tag=🚀 Tinggi, div=4'];

    for (const seed of [1337, 424242, 9999999]) {
        const bundle = protect(COMPLEX_LUAU_SCRIPT, { seed });
        const result = runProtectedBundle(bundle);
        assert.deepEqual(result, expected, `Semantic mismatch for seed ${seed}`);

        // Pastikan seluruh pass proteksi benar-benar aktif bekerja
        assert.ok(bundle.stats.blocksShuffled > 0, 'CFG blocks should be shuffled');
        assert.ok(bundle.stats.fakeConstantsAdded > 0, 'Fake constants should be injected');
        assert.ok(bundle.stats.encryptedStrings > 0, 'Strings should be encrypted');
        assert.ok(bundle.stats.superOpCount > 0, 'Super-operators should be synthesized');
        assert.ok(bundle.stats.activeVirtualOpCount > 0);
    }
});

test('Plaintext strings are completely removed & split so full secret never exists even in decrypted pool', () => {
    const secret = 'SUPER_SECRET_API_KEY_98765_🚀';
    const src = `local key = "${secret}"\nreturn key .. "!"`;
    const bundle = protect(src, { seed: 2026, splitStrings: true });

    // 1. Plaintext tidak boleh ada di proto terenkripsi
    const serialized = JSON.stringify(bundle.proto);
    assert.equal(serialized.includes(secret), false, 'Plaintext secret must not exist in protected proto!');
    assert.ok(bundle.stats.stringsSplit >= 1, 'Secret string should be split');

    // 2. Bahkan jika seluruh constant pool didekripsi, string utuh tetap TIDAK ada di pool!
    const decryptedPool = bundle.proto.constants.map((c, idx) =>
        c.encrypted ? decryptStringBytes(c.bytes, bundle.proto.id, idx, bundle.profile.constantCipher) : c.value
    );
    assert.equal(
        decryptedPool.includes(secret),
        false,
        'Full secret string must not appear as a single entry even in decrypted constant pool!'
    );

    // 3. Namun hasil eksekusi VM tetap merekonstruksi string UTF-8 secara utuh
    const result = runProtectedBundle(bundle);
    assert.deepEqual(result, [`${secret}!`]);
});

test('Determinism (same seed = identical build) & Polymorphism (different seeds = unique VM ISA)', () => {
    const b1 = protect(COMPLEX_LUAU_SCRIPT, { seed: 77777 });
    const b2 = protect(COMPLEX_LUAU_SCRIPT, { seed: 77777 });
    const b3 = protect(COMPLEX_LUAU_SCRIPT, { seed: 88888 });

    // Seed sama -> bytecode & cipher identik
    assert.deepEqual(b1.proto, b2.proto);
    assert.deepEqual(b1.profile.constantCipher, b2.profile.constantCipher);

    // Seed berbeda -> virtual opcode map & cipher berbeda total
    assert.notDeepEqual(
        Array.from(b1.profile.opcodeMap.entries()),
        Array.from(b3.profile.opcodeMap.entries())
    );
    assert.notDeepEqual(b1.profile.constantCipher, b3.profile.constantCipher);
    assert.notDeepEqual(b1.proto.code, b3.proto.code);
});

test('Input Proto is never mutated by protect()', () => {
    const origProto = compile('local a = "hello"\nreturn a .. " world"');
    const snapshot = JSON.stringify(origProto);

    const bundle = protect(origProto, { seed: 555 });
    assert.equal(JSON.stringify(origProto), snapshot);
    assert.deepEqual(runProtectedBundle(bundle), ['hello world']);
});

test('Individual protection toggles can be disabled cleanly', () => {
    const bundle = protect('local x = 10\nx += 5\nreturn x', {
        seed: 123,
        splitStrings: false,
        splitPayload: false,
        controlFlow: false,
        deadBlocks: false,
        opaquePredicates: false,
        fakeConstants: 0,
        shuffleConstants: false,
        encryptStrings: false,
        lazyStrings: false,
        superOperators: false,
        randomizeOpcodes: false,
        dynamicOpcodes: false,
        decoyHandlers: false,
        mutateHandlers: false,
        encodeOperands: false,
        antiHook: false,
        antiBeautify: false,
    });
    assert.deepEqual(runProtectedBundle(bundle), [15]);
    assert.equal(bundle.stats.blocksShuffled, 0);
    assert.equal(bundle.stats.fakeConstantsAdded, 0);
    assert.equal(bundle.stats.superOpCount, 0);
    assert.equal(bundle.stats.decoyHandlerCount, 0);
    assert.equal(bundle.profile.opcodeCipher.enabled, false);
});

test('Tier 1 pipeline: decoy VM handlers & PC-dependent opcode cipher metadata', () => {
    const bundle = protect('local x = 1\nlocal y = 2\nreturn x + y', {
        seed: 4242,
        decoyHandlers: true,
        maxDecoyHandlers: 8,
        dynamicOpcodes: true,
        lazyStrings: true,
        mutateHandlers: true,
    });

    // 1. Decoy handlers terbuat dan unik dari virtual opcode asli
    assert.ok(bundle.stats.decoyHandlerCount > 0, 'Should generate decoy VM handlers');
    const allEntries = Array.from(bundle.profile.reverseOpcodeMap.entries());
    const decoys = allEntries.filter(([, d]) => d.kind === 'decoy');
    assert.equal(decoys.length, bundle.stats.decoyHandlerCount);

    const realOps = new Set(
        allEntries.filter(([, d]) => d.kind !== 'decoy').map(([vop]) => vop)
    );
    for (const [vop] of decoys) {
        assert.equal(realOps.has(vop), false, 'Decoy virtualOp must not collide with real ops');
    }

    // 2. Opcode cipher aktif dengan parameter rolling non-trivial
    assert.equal(bundle.profile.opcodeCipher.enabled, true);
    assert.ok((bundle.profile.opcodeCipher.k1 & 1) === 1, 'k1 should be odd for full period mod 256');
    assert.ok(bundle.profile.opcodeCipher.k2 >= 1 && bundle.profile.opcodeCipher.k2 <= 255);
    assert.ok((bundle.profile.opcodeCipher.k3 & 1) === 1, 'k3 should be odd');

    // 3. Semantik tetap 100% akurat
    assert.deepEqual(runProtectedBundle(bundle), [3]);
});
