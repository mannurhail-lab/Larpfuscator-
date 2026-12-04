// test/luau/compiler.test.js
// Unit test lengkap + Reference VM Evaluator untuk Tahap 3: Luau Bytecode Compiler.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
    compile,
    disassemble,
    OpCode,
    LuauCompileError,
} from '../../src/luau/compiler/index.js';

// -----------------------------------------------------------------------------
// Reference JS VM untuk mengeksekusi & memverifikasi kebenaran semantik bytecode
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

function makeLuaTable() {
    return new Map();
}

function tableLen(t) {
    let n = 0;
    while (t.has(n + 1) && t.get(n + 1) !== null && t.get(n + 1) !== undefined) {
        n++;
    }
    return n;
}

function runProto(rootProto, extraEnv = {}, chunkArgs = []) {
    const output = [];

    function nextFn(tbl, key) {
        const keys = [];
        for (const [k, v] of tbl.entries()) {
            if (v !== null && v !== undefined) keys.push(k);
        }
        if (key === null || key === undefined) {
            if (keys.length === 0) return [null];
            return [keys[0], tbl.get(keys[0])];
        }
        const idx = keys.indexOf(key);
        if (idx === -1 || idx + 1 >= keys.length) return [null];
        const nk = keys[idx + 1];
        return [nk, tbl.get(nk)];
    }

    const env = new Map([
        ['print', (...args) => { output.push(args.map(luaToString).join('\t')); return []; }],
        ['tostring', (v) => [luaToString(v)]],
        ['tonumber', (v) => { const n = Number(v); return [Number.isNaN(n) ? null : n]; }],
        ['type', (v) => {
            if (v === null || v === undefined) return ['nil'];
            if (v instanceof Map) return ['table'];
            if (typeof v === 'function') return ['function'];
            return [typeof v];
        }],
        ['next', nextFn],
        ['pairs', (tbl) => [nextFn, tbl, null]],
        ['ipairs', (tbl) => {
            const iter = (t, i) => {
                const ni = i + 1;
                const val = t.get(ni);
                if (val === null || val === undefined) return [null];
                return [ni, val];
            };
            return [iter, tbl, 0];
        }],
        ...Object.entries(extraEnv),
    ]);

    function instantiate(proto, upvals) {
        return function vmClosure(...callArgs) {
            const R = new Array(Math.max(proto.maxStackSize, 16)).fill(null);
            const openUpvals = new Map(); // reg -> { open: true, stack: R, reg, value }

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
            const K = proto.constants;
            let steps = 0;

            while (pc < code.length) {
                if (++steps > 200000) throw new Error('VM execution limit exceeded (infinite loop?)');
                const ins = code[pc++];
                const { op, a, b, c } = ins;

                switch (op) {
                    case OpCode.LOADNIL:
                        for (let i = a; i <= a + b; i++) R[i] = null;
                        break;
                    case OpCode.LOADBOOL:
                        R[a] = b !== 0;
                        if (c !== 0) pc++;
                        break;
                    case OpCode.LOADK:
                        R[a] = K[b].value;
                        break;
                    case OpCode.MOVE:
                        R[a] = R[b];
                        break;
                    case OpCode.GETGLOBAL:
                        R[a] = env.has(K[b].value) ? env.get(K[b].value) : null;
                        break;
                    case OpCode.SETGLOBAL:
                        env.set(K[b].value, R[a]);
                        break;
                    case OpCode.GETUPVAL: {
                        const uv = upvals[b];
                        R[a] = uv.open ? uv.stack[uv.reg] : uv.value;
                        break;
                    }
                    case OpCode.SETUPVAL: {
                        const uv = upvals[b];
                        if (uv.open) uv.stack[uv.reg] = R[a];
                        else uv.value = R[a];
                        break;
                    }
                    case OpCode.CLOSE:
                        closeUpvals(a);
                        break;
                    case OpCode.NEWTABLE:
                        R[a] = makeLuaTable();
                        break;
                    case OpCode.GETTABLE:
                        R[a] = R[b].has(R[c]) ? R[b].get(R[c]) : null;
                        break;
                    case OpCode.GETTABLEK:
                        R[a] = R[b].has(K[c].value) ? R[b].get(K[c].value) : null;
                        break;
                    case OpCode.SETTABLE:
                        if (R[c] === null || R[c] === undefined) R[a].delete(R[b]);
                        else R[a].set(R[b], R[c]);
                        break;
                    case OpCode.SETTABLEK:
                        if (R[c] === null || R[c] === undefined) R[a].delete(K[b].value);
                        else R[a].set(K[b].value, R[c]);
                        break;
                    case OpCode.SETLIST: {
                        const count = b === 0 ? top - a : b;
                        for (let i = 1; i <= count; i++) {
                            const val = R[a + i];
                            if (val === null || val === undefined) R[a].delete(c + i);
                            else R[a].set(c + i, val);
                        }
                        break;
                    }
                    case OpCode.SELF: {
                        const obj = R[b];
                        R[a + 1] = obj;
                        R[a] = obj.has(K[c].value) ? obj.get(K[c].value) : null;
                        break;
                    }
                    case OpCode.ADD: R[a] = R[b] + R[c]; break;
                    case OpCode.SUB: R[a] = R[b] - R[c]; break;
                    case OpCode.MUL: R[a] = R[b] * R[c]; break;
                    case OpCode.DIV: R[a] = R[b] / R[c]; break;
                    case OpCode.IDIV: R[a] = Math.floor(R[b] / R[c]); break;
                    case OpCode.MOD: R[a] = luaMod(R[b], R[c]); break;
                    case OpCode.POW: R[a] = Math.pow(R[b], R[c]); break;
                    case OpCode.UNM: R[a] = -R[b]; break;
                    case OpCode.NOT: R[a] = !isTruthy(R[b]); break;
                    case OpCode.LEN:
                        R[a] = typeof R[b] === 'string' ? R[b].length : tableLen(R[b]);
                        break;
                    case OpCode.CONCAT: {
                        let s = '';
                        for (let i = b; i <= c; i++) s += String(R[i]);
                        R[a] = s;
                        break;
                    }
                    case OpCode.TOSTRING:
                        R[a] = luaToString(R[b]);
                        break;
                    case OpCode.EQ:  R[a] = R[b] === R[c]; break;
                    case OpCode.NEQ: R[a] = R[b] !== R[c]; break;
                    case OpCode.LT:  R[a] = R[b] < R[c]; break;
                    case OpCode.LE:  R[a] = R[b] <= R[c]; break;
                    case OpCode.JMP:
                        if (a > 0) closeUpvals(a - 1);
                        pc = b;
                        break;
                    case OpCode.JUMPIF:
                        if (isTruthy(R[a])) pc = b;
                        break;
                    case OpCode.JUMPIFNOT:
                        if (!isTruthy(R[a])) pc = b;
                        break;
                    case OpCode.CALL: {
                        const fn = R[a];
                        if (typeof fn !== 'function') {
                            throw new Error(`attempt to call non-function at pc=${pc - 1}`);
                        }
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
                        break;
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
                        break;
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
                        break;
                    }
                    case OpCode.FORPREP:
                        R[a] = Number(R[a]) - Number(R[a + 2]);
                        pc = b;
                        break;
                    case OpCode.FORLOOP: {
                        const step = R[a + 2];
                        const idx = R[a] + step;
                        R[a] = idx;
                        if ((step >= 0 && idx <= R[a + 1]) || (step < 0 && idx >= R[a + 1])) {
                            R[a + 3] = idx;
                            pc = b;
                        }
                        break;
                    }
                    case OpCode.FORGPREP:
                        // Luau generalized iteration: jika R[a] berupa table -> (next, table, nil)
                        if (R[a] instanceof Map) {
                            R[a + 1] = R[a];
                            R[a] = nextFn;
                            R[a + 2] = null;
                        }
                        pc = b;
                        break;
                    case OpCode.FORGLOOP: {
                        const res = R[a](R[a + 1], R[a + 2]);
                        for (let i = 0; i < c; i++) {
                            R[a + 3 + i] = i < res.length ? res[i] : null;
                        }
                        if (R[a + 3] !== null && R[a + 3] !== undefined) {
                            R[a + 2] = R[a + 3];
                            pc = b;
                        }
                        break;
                    }
                    default:
                        throw new Error(`Unknown opcode ${op}`);
                }
            }
            return [];
        };
    }

    const mainFn = instantiate(rootProto, []);
    const returns = mainFn(...chunkArgs);
    return { returns, output };
}

function evalLuau(source, chunkArgs = []) {
    const proto = compile(source);
    return runProto(proto, {}, chunkArgs);
}

// -----------------------------------------------------------------------------
// Test Cases
// -----------------------------------------------------------------------------

test('Arithmetic, floor division (//), modulo, precedence, and short-circuit logic', () => {
    const { returns } = evalLuau(`
        local a = 17 // 5
        local b = -17 // 5
        local c = -2 ^ 3
        local d = 2 ^ 3 ^ 2
        local e = (nil or 42)
        local f = (false and 99)
        local g = ("ok" and 7)
        return a, b, c, d, e, f, g
    `);
    assert.deepEqual(returns, [3, -4, -8, 512, 42, false, 7]);
});

test('Multi-assignment swap, local shadowing (`local x = x + 1`), and compound assignment single-eval', () => {
    const { returns } = evalLuau(`
        local a, b = 10, 20
        a, b = b, a

        local x = 5
        do
            local x = x + 100
            a += x
        end

        local evalCount = 0
        local t = { k = 10 }
        local function getT()
            evalCount += 1
            return t
        end
        local function getK()
            evalCount += 1
            return "k"
        end
        getT()[getK()] += 5
        getT().k //= 2

        local s = "lu"
        s ..= "au"

        return a, b, x, t.k, evalCount, s
    `);
    // a = 20 + 105 = 125, b = 10, x = 5, t.k = (10 + 5) // 2 = 7, evalCount = 2 + 1 = 3
    assert.deepEqual(returns, [125, 10, 5, 7, 3, 'luau']);
});

test('Closures, nested mutable upvalues, recursion, and per-iteration loop upvalue capture', () => {
    const { returns } = evalLuau(`
        local function makeCounter(start: number)
            local count = start
            return function(delta: number)
                count += delta
                return count
            end
        end

        local c = makeCounter(10)
        local r1 = c(5)
        local r2 = c(3)

        local function fib(n: number): number
            if n <= 1 then return n end
            return fib(n - 1) + fib(n - 2)
        end

        -- Per-iteration upvalue capture di numeric for loop
        local fns = {}
        for i = 1, 4 do
            fns[i] = function() return i * 10 end
        end

        return r1, r2, fib(8), fns[1](), fns[4]()
    `);
    assert.deepEqual(returns, [15, 18, 21, 10, 40]);
});

test('Varargs, multiret calls, multiret table constructors, and (f()) truncation', () => {
    const { returns } = evalLuau(`
        local function triple()
            return 10, 20, 30
        end

        local function sumAll(...)
            local args = { ... }
            local total = 0
            for i = 1, #args do
                total += args[i]
            end
            return total
        end

        local a, b, c = triple()
        local x, y = (triple())
        local t1 = { 1, triple() }
        local t2 = { 1, (triple()) }
        local s = sumAll(5, triple())

        return a, b, c, x, y, #t1, t1[4], #t2, s
    `);
    assert.deepEqual(returns, [10, 20, 30, 10, null, 4, 30, 2, 65]);
});

test('If-expression, interpolated strings (with TOSTRING on bool/nil/num), and methods', () => {
    const { returns } = evalLuau(`
        local function classify(n: number): string
            return if n > 0 then "pos" elseif n < 0 then "neg" else "zero"
        end

        local flag = true
        local empty = nil
        local msg = \`n={42}, flag={flag}, empty={empty}, cls={classify(-5)}\`
        local onlyNum = \`{123}\`

        local Counter = {}
        function Counter:add(v: number)
            self.value += v
            return self.value
        end
        Counter.value = 100
        local after = Counter:add(25)

        return msg, onlyNum, type(onlyNum), after
    `);
    assert.deepEqual(returns, [
        'n=42, flag=true, empty=nil, cls=neg',
        '123',
        'string',
        125,
    ]);
});

test('Loops: while, repeat-until scoping, numeric for, generic for, generalized iteration, continue & break', () => {
    const { returns } = evalLuau(`
        -- numeric for + continue + break
        local sum1 = 0
        for i = 1, 10 do
            if i % 2 == 0 then
                continue
            end
            if i > 7 then
                break
            end
            sum1 += i
        end

        -- while + continue
        local w = 0
        local wSum = 0
        while w < 5 do
            w += 1
            if w == 3 then continue end
            wSum += w
        end

        -- repeat-until melihat local yang dideklarasikan di dalam body + continue
        local repSum = 0
        local k = 0
        repeat
            k += 1
            local done = (k >= 4)
            if k == 2 then continue end
            repSum += k
        until done

        -- Luau generalized iteration ('for k, v in tbl')
        local tbl = { 10, 20, 30 }
        local genSum = 0
        for _, v in tbl do
            genSum += v
        end

        return sum1, wSum, repSum, genSum
    `);
    // sum1 = 1+3+5+7 = 16
    // wSum = 1+2+4+5 = 12
    // repSum = 1+3+4 = 8
    // genSum = 10+20+30 = 60
    assert.deepEqual(returns, [16, 12, 8, 60]);
});

test('Typed Luau script (type aliases, casts, @native) compiles cleanly with type erasure', () => {
    const { returns } = evalLuau(`
        export type Vec2 = { x: number, y: number }

        @native
        local function dot(a: Vec2, b: Vec2): number
            return (a.x :: number) * b.x + a.y * b.y
        end

        local v1: Vec2 = { x = 3, y = 4 }
        local v2: Vec2 = { x = 2, y = 5 }
        return dot(v1, v2)
    `);
    assert.deepEqual(returns, [26]);
});

test('Disassembler outputs readable listing & compiler rejects invalid vararg/break/continue', () => {
    const proto = compile('local a = 1 + 2\nreturn a');
    const listing = disassemble(proto);
    assert.match(listing, /proto #0 "<main>"/);
    assert.match(listing, /ADD/);
    assert.match(listing, /RETURN/);

    assert.throws(() => compile('break'), LuauCompileError);
    assert.throws(() => compile('continue'), LuauCompileError);
    assert.throws(() => compile('local function f() return ... end'), LuauCompileError);
});
