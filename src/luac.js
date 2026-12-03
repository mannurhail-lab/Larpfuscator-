// luac.js - Lua 5.1 bytecode compiler (AST -> LuaC binary chunk).
//
// This is a faithful port of the reference Lua 5.1 compiler
// (lparser.c + lcode.c): expressions are compiled into expdesc descriptors
// with jump lists (for and/or short-circuits and comparison control flow),
// then discharged into registers. The port mirrors luac closely enough that
// the generated chunks load and execute under a stock Lua 5.1 VM and match
// `luac -o` output for simple inputs.
//
// Produces the binary chunk format consumed by the obfuscator's Deserializer
// (see Bytecode/Deserializer.cs):
//
//   header: 0x1B 'L' 'u' 'a', 0x51, format(0), endian(1), sizeof(int)=4,
//           sizeof(size_t)=8, sizeof(Instruction)=4, sizeof(lua_Number)=8,
//           integral flag(0)
//
// Instruction words (matching the Deserializer's decoding):
//   op    = Code & 0x3F
//   A     = (Code >> 6) & 0xFF
//   ABC:  B = (Code >> 23) & 0x1FF,  C = (Code >> 14) & 0x1FF   (POS_B=23, POS_C=14)
//   ABx:  B = (Code >> 14) & 0x3FFFF
//   AsBx: B = ((Code >> 14) & 0x3FFFF) - 131071
//
// Jump targets are stored internally as *instruction indices*; fixjump()
// converts them to luac's sBx encoding: delta = target - at - 1 (the VM's
// dojump adds sBx to the pc *after* the control instruction's own pc++).
//
// RK operands (lvm.c): constant operands are encoded as index | 0x100
// (BITRK = 1 << (SIZE_B - 1)); registers use the raw index.

import { parse } from './luaparse.js';

// ---------------------------------------------------------------------------
// Opcodes (lopcodes.h)
// ---------------------------------------------------------------------------

const OP = {
    MOVE: 0, LOADK: 1, LOADBOOL: 2, LOADNIL: 3, GETUPVAL: 4, GETGLOBAL: 5,
    GETTABLE: 6, SETGLOBAL: 7, SETUPVAL: 8, SETTABLE: 9, NEWTABLE: 10,
    SELF: 11, ADD: 12, SUB: 13, MUL: 14, DIV: 15, MOD: 16, POW: 17,
    UNM: 18, NOT: 19, LEN: 20, CONCAT: 21, JMP: 22, EQ: 23, LT: 24, LE: 25,
    TEST: 26, TESTSET: 27, CALL: 28, TAILCALL: 29, RETURN: 30, FORLOOP: 31,
    FORPREP: 32, TFORLOOP: 33, SETLIST: 34, CLOSE: 35, CLOSURE: 36, VARARG: 37,
};

// iAsBx instructions (signed Bx field); everything else not iABx is iABC.
// iABx: LOADK, GETGLOBAL, SETGLOBAL, CLOSURE.

// ---------------------------------------------------------------------------
// Constants (lcode.h / llimits.h / lopcodes.h / lua.h)
// ---------------------------------------------------------------------------

const NO_JUMP = -1;         // lcode.h
const NO_REG = 255;         // lopcodes.h: MAXARG_A
const BITRK = 0x100;        // lopcodes.h: 1 << (SIZE_B - 1)
const MAXINDEXRK = BITRK - 1;
const MAXARG_sBx = 131071;  // MAXARG_Bx >> 1
const MAXARG_Bx = 262143;   // (1 << 18) - 1
const MAXARG_C = 511;
const LFIELDS_PER_FLUSH = 50;
const LUA_MULTRET = -1;     // lua.h
const MAXSTACK = 250;       // llimits.h
const LUAI_MAXVARS = 200;
const LUAI_MAXUPVALUES = 200;
const UNARY_PRIORITY = 8;   // lparser.h

// expkind (lparser.h) — exact enum order matters for the VLOCAL..VINDEXED
// lvalue range check in assignment().
const V = {
    VOID: 0, NIL: 1, TRUE: 2, FALSE: 3, K: 4, KNUM: 5, LOCAL: 6, UPVAL: 7,
    GLOBAL: 8, INDEXED: 9, JMP: 10, RELOCABLE: 11, NONRELOC: 12, CALL: 13,
    VARARG: 14,
};

export class LuacError extends Error {
    constructor(message) { super(message); }
}

// ---------------------------------------------------------------------------
// Word packing helpers (lopcodes.h CREATE_*/GETARG_*/SETARG_*)
// ---------------------------------------------------------------------------

function toInt32(x) {
    return x | 0;
}

// Lua 5.1 iABC layout: op(bits 0-5), A(6-13), C(14-22), B(23-31).
// iABx/iAsBx: op(0-5), A(6-13), Bx(14-31).
function word(op, a, b, c) { return (op | (a << 6) | (b << 23) | (c << 14)) >>> 0; }
function wordABx(op, a, bx) { return (op | (a << 6) | (bx << 14)) >>> 0; }
function wordAsBx(op, a, sbx) { return wordABx(op, a, sbx + MAXARG_sBx); }
function wordA(w) { return (w >>> 6) & 0xFF; }
function wordB(w) { return (w >>> 23) & 0x1FF; }
function wordC(w) { return (w >>> 14) & 0x1FF; }
function wordOp(w) { return w & 0x3F; }
function wordSbx(w) { return ((w >>> 14) & MAXARG_Bx) - MAXARG_sBx; }

function setA(w, a) { return ((w & ~(0xFF << 6)) | ((a & 0xFF) << 6)) >>> 0; }
function setB(w, b) { return ((w & ~(0x1FF << 23)) | ((b & 0x1FF) << 23)) >>> 0; }
function setC(w, c) { return ((w & ~(0x1FF << 14)) | ((c & 0x1FF) << 14)) >>> 0; }
function setBx(w, bx) { return ((w & ~(MAXARG_Bx << 14)) | ((bx & MAXARG_Bx) << 14)) >>> 0; }
function setOp(w, op) { return ((w & ~0x3F) | op) >>> 0; }

// ---------------------------------------------------------------------------
// expdesc (lparser.h)
// ---------------------------------------------------------------------------

function newExp() {
    return { k: V.VOID, info: 0, aux: 0, nval: 0, t: NO_JUMP, f: NO_JUMP };
}

// init_exp (lparser.c)
function initExp(e, k, info) {
    e.t = NO_JUMP; e.f = NO_JUMP;
    e.k = k;
    e.info = info;
}

// hasmultret (lparser.c)
function hasmultret(k) { return k === V.CALL || k === V.VARARG; }

// hasjumps (lcode.h) — faithful to the reference macro `((e)->t != (e)->f)`.
function hasjumps(e) { return e.t !== e.f; }

// isnumeral (lcode.c)
function isnumeral(e) { return e.k === V.KNUM && e.t === NO_JUMP && e.f === NO_JUMP; }

// ---------------------------------------------------------------------------
// FuncState / BlockCnt (lparser.h / lparser.c)
// ---------------------------------------------------------------------------

class FuncState {
    constructor(ls, prev, proto) {
        this.ls = ls;          // shared lexer state (lastline/maxLine tracking)
        this.prev = prev;      // enclosing function
        this.f = proto;        // Proto being built
        this.pc = 0;           // next position to code
        this.lasttarget = -1;  // `pc' of last `jump target'
        this.jpc = NO_JUMP;    // list of pending jumps to `pc'
        this.freereg = 0;      // first free register
        this.nk = 0;           // number of constants
        this.np = 0;           // number of child protos
        this.nactvar = 0;      // number of active local variables
        this.bl = null;        // chain of current blocks
        this.h = new Map();    // constant dedup table (C: lua_Hash h)
        this.upvalues = [];    // upvaldesc[]: {k, info}
        this.actvar = [];      // declared-variable stack: slot -> locvar index
        this.nlocvars = 0;     // monotonic locvar-table counter (C: fs->nlocvars)
    }
}

// ---------------------------------------------------------------------------
// lcode.c — instruction emission
// ---------------------------------------------------------------------------

function getcode(fs, e) { return fs.f.words[e.info]; }

// dischargejpc (lcode.c): patch pending jumps to the position the *next*
// instruction will occupy.
function dischargejpc(fs) {
    if (fs.jpc !== NO_JUMP) {
        patchlistaux(fs, fs.jpc, fs.pc, NO_REG, fs.pc);
        fs.jpc = NO_JUMP;
    }
}

// luaK_code (lcode.c)
function luaK_code(fs, w, line) {
    dischargejpc(fs);  /* `pc' will change */
    fs.f.words.push(w >>> 0);
    fs.f.lines.push(line | 0);
    return fs.pc++;
}

function luaK_codeABC(fs, op, a, b, c, line) {
    return luaK_code(fs, word(op, a, b, c), line);
}

function luaK_codeABx(fs, op, a, bx, line) {
    return luaK_code(fs, wordABx(op, a, bx), line);
}

function luaK_codeAsBx(fs, op, a, sbx, line) {
    return luaK_codeABx(fs, op, a, sbx + MAXARG_sBx, line);
}

// luaK_getlabel (lcode.c)
function luaK_getlabel(fs) {
    fs.lasttarget = fs.pc;
    return fs.pc;
}

// luaK_checkstack (lcode.c)
function luaK_checkstack(fs, n) {
    const newstack = fs.freereg + n;
    if (newstack > fs.f.maxStack) {
        if (newstack >= MAXSTACK) throw new LuacError('function or expression too complex');
        fs.f.maxStack = newstack;
    }
}

// luaK_reserveregs (lcode.c)
function luaK_reserveregs(fs, n) {
    luaK_checkstack(fs, n);
    fs.freereg += n;
}

// freereg (lcode.c)
function freereg(fs, reg) {
    if ((reg & BITRK) === 0 && reg >= fs.nactvar) {
        fs.freereg--;
    }
}

// freeexp (lcode.c)
function freeexp(fs, e) {
    if (e.k === V.NONRELOC) freereg(fs, e.info);
}

// luaK_nil (lcode.c) — merges into a previous LOADNIL when safe.
function luaK_nil(fs, from, n, line) {
    if (fs.pc > fs.lasttarget) {  /* no jumps to current position? */
        if (fs.pc === 0) return;  /* function start? positions are clean */
        const prev = fs.f.words[fs.pc - 1];
        if (wordOp(prev) === OP.LOADNIL) {
            const pfrom = wordA(prev);
            const pto = wordB(prev);
            if (pfrom <= from && from <= pto + 1) {  /* can connect both? */
                if (from + n - 1 > pto) {
                    fs.f.words[fs.pc - 1] = setB(prev, from + n - 1);
                }
                return;
            }
        }
    }
    luaK_codeABC(fs, OP.LOADNIL, from, from + n - 1, 0, line);
}

// ---------------------------------------------------------------------------
// lcode.c — jump lists
// ---------------------------------------------------------------------------

// fixjump (lcode.c)
function fixjump(fs, pc, dest) {
    const offset = dest - (pc + 1);
    if (Math.abs(offset) > MAXARG_sBx) throw new LuacError('control structure too long');
    fs.f.words[pc] = setBx(fs.f.words[pc], offset + MAXARG_sBx);
}

// getjump (lcode.c)
function getjump(fs, pc) {
    const offset = wordSbx(fs.f.words[pc]);
    if (offset === NO_JUMP) return NO_JUMP;  /* end of list */
    return (pc + 1) + offset;
}

// getjumpcontrol (lcode.c) — T-mode opcodes (lopcodes.c luaP_opmodes table):
// EQ, LT, LE, TEST, TESTSET, TFORLOOP.
const TMODE = new Set([OP.EQ, OP.LT, OP.LE, OP.TEST, OP.TESTSET, OP.TFORLOOP]);
function getjumpcontrol(fs, pc) {
    if (pc >= 1 && TMODE.has(wordOp(fs.f.words[pc - 1]))) return pc - 1;
    return pc;
}

// need_value (lcode.c)
function need_value(fs, list) {
    for (; list !== NO_JUMP; list = getjump(fs, list)) {
        if (wordOp(fs.f.words[getjumpcontrol(fs, list)]) !== OP.TESTSET) return true;
    }
    return false;  /* not found */
}

// patchtestreg (lcode.c)
function patchtestreg(fs, node, reg) {
    const i = getjumpcontrol(fs, node);
    const w = fs.f.words[i];
    if (wordOp(w) !== OP.TESTSET) return false;  /* cannot patch other instructions */
    if (reg !== NO_REG && reg !== wordB(w)) {
        fs.f.words[i] = setA(w, reg);
    } else {  /* no register to put value or register already has the value */
        fs.f.words[i] = word(OP.TEST, wordB(w), 0, wordC(w));
    }
    return true;
}

// removevalues (lcode.c)
function removevalues(fs, list) {
    for (; list !== NO_JUMP; list = getjump(fs, list)) {
        patchtestreg(fs, list, NO_REG);
    }
}

// patchlistaux (lcode.c)
function patchlistaux(fs, list, vtarget, reg, dtarget) {
    while (list !== NO_JUMP) {
        const next = getjump(fs, list);
        if (patchtestreg(fs, list, reg)) fixjump(fs, list, vtarget);
        else fixjump(fs, list, dtarget);  /* jump to default target */
        list = next;
    }
}

// luaK_patchlist (lcode.c)
function luaK_patchlist(fs, list, target) {
    if (target === fs.pc) {
        luaK_patchtohere(fs, list);
    } else {
        patchlistaux(fs, list, target, NO_REG, target);
    }
}

// luaK_patchtohere (lcode.c)
function luaK_patchtohere(fs, list) {
    luaK_getlabel(fs);
    fs.jpc = luaK_concat(fs, fs.jpc, list);
}

// luaK_concat (lcode.c) — appends list l2 after list l1; returns head.
function luaK_concat(fs, l1, l2) {
    if (l2 === NO_JUMP) return l1;
    if (l1 === NO_JUMP) return l2;
    let list = l1;
    let next;
    while ((next = getjump(fs, list)) !== NO_JUMP) list = next;  /* find last element */
    fixjump(fs, list, l2);
    return l1;
}

// luaK_jump (lcode.c)
function luaK_jump(fs, line) {
    const jpc = fs.jpc;  /* save list of jumps to here */
    fs.jpc = NO_JUMP;
    const j = luaK_codeAsBx(fs, OP.JMP, 0, NO_JUMP, line);
    luaK_concat(fs, j, jpc);  /* keep them on hold */
    return j;
}

// invertjump (lcode.c)
function invertjump(fs, e) {
    const pc = getjumpcontrol(fs, e.info);
    const w = fs.f.words[pc];
    fs.f.words[pc] = setA(w, wordA(w) ? 0 : 1);
}

// code_label (lcode.c)
function code_label(fs, a, b, jump, line) {
    luaK_getlabel(fs);  /* those instructions may be jump targets */
    return luaK_codeABC(fs, OP.LOADBOOL, a, b, jump, line);
}

// ---------------------------------------------------------------------------
// lcode.c — expression discharge
// ---------------------------------------------------------------------------

// luaK_dischargevars (lcode.c)
function luaK_dischargevars(fs, e, line) {
    switch (e.k) {
        case V.LOCAL:
            e.k = V.NONRELOC;
            break;
        case V.UPVAL:
            e.info = luaK_codeABC(fs, OP.GETUPVAL, 0, e.info, 0, line);
            e.k = V.RELOCABLE;
            break;
        case V.GLOBAL:
            e.info = luaK_codeABx(fs, OP.GETGLOBAL, 0, e.info, line);
            e.k = V.RELOCABLE;
            break;
        case V.INDEXED:
            freereg(fs, e.aux);
            freereg(fs, e.info);
            e.info = luaK_codeABC(fs, OP.GETTABLE, 0, e.info, e.aux, line);
            e.k = V.RELOCABLE;
            break;
        case V.VARARG:
        case V.CALL:
            luaK_setoneret(fs, e, line);
            break;
        default: break;  /* there is one value available (somewhere) */
    }
}

// discharge2reg (lcode.c)
function discharge2reg(fs, e, reg, line) {
    luaK_dischargevars(fs, e, line);
    switch (e.k) {
        case V.NIL:
            luaK_nil(fs, reg, 1, line);
            break;
        case V.FALSE: case V.TRUE:
            luaK_codeABC(fs, OP.LOADBOOL, reg, e.k === V.TRUE ? 1 : 0, 0, line);
            break;
        case V.K:
            luaK_codeABx(fs, OP.LOADK, reg, e.info, line);
            break;
        case V.KNUM:
            luaK_codeABx(fs, OP.LOADK, reg, luaK_numberK(fs, e.nval, line), line);
            break;
        case V.RELOCABLE:
            fs.f.words[e.info] = setA(getcode(fs, e), reg);
            break;
        case V.NONRELOC:
            if (reg !== e.info) luaK_codeABC(fs, OP.MOVE, reg, e.info, 0, line);
            break;
        default:
            // lua_assert(e->k == VVOID || e->k == VJMP);
            return;  /* nothing to do... */
    }
    e.info = reg;
    e.k = V.NONRELOC;
}

// discharge2anyreg (lcode.c)
function discharge2anyreg(fs, e, line) {
    if (e.k !== V.NONRELOC) {
        luaK_reserveregs(fs, 1);
        discharge2reg(fs, e, fs.freereg - 1, line);
    }
}

// exp2reg (lcode.c)
function exp2reg(fs, e, reg, line) {
    discharge2reg(fs, e, reg, line);
    if (e.k === V.JMP) e.t = luaK_concat(fs, e.t, e.info);  /* put this jump in `t' list */
    if (hasjumps(e)) {
        let p_f = NO_JUMP;  /* position of an eventual LOAD false */
        let p_t = NO_JUMP;  /* position of an eventual LOAD true */
        if (need_value(fs, e.t) || need_value(fs, e.f)) {
            const fj = (e.k === V.JMP) ? NO_JUMP : luaK_jump(fs, line);
            p_f = code_label(fs, reg, 0, 1, line);
            p_t = code_label(fs, reg, 1, 0, line);
            luaK_patchtohere(fs, fj);
        }
        const final = luaK_getlabel(fs);
        patchlistaux(fs, e.f, final, reg, p_f);
        patchlistaux(fs, e.t, final, reg, p_t);
    }
    e.f = e.t = NO_JUMP;
    e.info = reg;
    e.k = V.NONRELOC;
}

// luaK_exp2nextreg (lcode.c)
function luaK_exp2nextreg(fs, e, line) {
    luaK_dischargevars(fs, e, line);
    freeexp(fs, e);
    luaK_reserveregs(fs, 1);
    exp2reg(fs, e, fs.freereg - 1, line);
}

// luaK_exp2anyreg (lcode.c)
function luaK_exp2anyreg(fs, e, line) {
    luaK_dischargevars(fs, e, line);
    if (e.k === V.NONRELOC) {
        if (!hasjumps(e)) return e.info;  /* exp is already in a register */
        if (e.info >= fs.nactvar) {  /* reg. is not a local? */
            exp2reg(fs, e, e.info, line);  /* put value on it */
            return e.info;
        }
    }
    luaK_exp2nextreg(fs, e, line);  /* default */
    return e.info;
}

// luaK_exp2val (lcode.c)
function luaK_exp2val(fs, e, line) {
    if (hasjumps(e)) luaK_exp2anyreg(fs, e, line);
    else luaK_dischargevars(fs, e, line);
}

// luaK_exp2RK (lcode.c)
function luaK_exp2RK(fs, e, line) {
    luaK_exp2val(fs, e, line);
    switch (e.k) {
        case V.KNUM: case V.TRUE: case V.FALSE: case V.NIL: {
            if (fs.nk <= MAXINDEXRK) {  /* constant fit in RK operand? */
                e.info = (e.k === V.NIL) ? nilK(fs, line)
                    : (e.k === V.KNUM) ? luaK_numberK(fs, e.nval, line)
                    : boolK(fs, e.k === V.TRUE, line);
                e.k = V.K;
                return e.info | BITRK;  // RKASK
            }
            break;
        }
        case V.K: {
            if (e.info <= MAXINDEXRK) return e.info | BITRK;  /* constant fit in argC? */
            break;
        }
        default: break;
    }
    /* not a constant in the right range: put it in a register */
    return luaK_exp2anyreg(fs, e, line);
}

// luaK_storevar (lcode.c)
function luaK_storevar(fs, var_, ex, line) {
    switch (var_.k) {
        case V.LOCAL: {
            freeexp(fs, ex);
            exp2reg(fs, ex, var_.info, line);
            return;
        }
        case V.UPVAL: {
            const e = luaK_exp2anyreg(fs, ex, line);
            luaK_codeABC(fs, OP.SETUPVAL, e, var_.info, 0, line);
            break;
        }
        case V.GLOBAL: {
            const e = luaK_exp2anyreg(fs, ex, line);
            luaK_codeABx(fs, OP.SETGLOBAL, e, var_.info, line);
            break;
        }
        case V.INDEXED: {
            const e = luaK_exp2RK(fs, ex, line);
            luaK_codeABC(fs, OP.SETTABLE, var_.info, var_.aux, e, line);
            break;
        }
        default:
            throw new LuacError('syntax error');  /* invalid var kind to store */
    }
    freeexp(fs, ex);
}

// luaK_self (lcode.c)
function luaK_self(fs, e, key, line) {
    luaK_exp2anyreg(fs, e, line);
    freeexp(fs, e);
    const func = fs.freereg;
    luaK_reserveregs(fs, 2);
    luaK_codeABC(fs, OP.SELF, func, e.info, luaK_exp2RK(fs, key, line), line);
    freeexp(fs, key);
    e.info = func;
    e.k = V.NONRELOC;
}

// luaK_indexed (lcode.c)
function luaK_indexed(fs, t, k, line) {
    t.aux = luaK_exp2RK(fs, k, line);
    t.k = V.INDEXED;
}

// luaK_setoneret (lcode.c)
function luaK_setoneret(fs, e, line) {
    if (e.k === V.CALL) {  /* expression is an open function call? */
        e.k = V.NONRELOC;
        e.info = wordA(getcode(fs, e));
    } else if (e.k === V.VARARG) {
        fs.f.words[e.info] = setB(getcode(fs, e), 2);
        e.k = V.RELOCABLE;  /* can relocate its simple result */
    }
}

// luaK_setreturns (lcode.c)
function luaK_setreturns(fs, e, nresults, line) {
    if (e.k === V.CALL) {  /* expression is an open function call? */
        fs.f.words[e.info] = setC(getcode(fs, e), nresults + 1);
    } else if (e.k === V.VARARG) {
        fs.f.words[e.info] = setB(getcode(fs, e), nresults + 1);
        fs.f.words[e.info] = setA(getcode(fs, e), fs.freereg);
        luaK_reserveregs(fs, 1);
    }
}

// luaK_setmultret (lcode.h)
function luaK_setmultret(fs, e, line) {
    luaK_setreturns(fs, e, LUA_MULTRET, line);
}

// luaK_setlist (lcode.c)
function luaK_setlist(fs, base, nelems, tostore, line) {
    const c = Math.floor((nelems - 1) / LFIELDS_PER_FLUSH) + 1;
    const b = (tostore === LUA_MULTRET) ? 0 : tostore;
    if (c <= MAXARG_C) {
        luaK_codeABC(fs, OP.SETLIST, base, b, c, line);
    } else {
        luaK_codeABC(fs, OP.SETLIST, base, b, 0, line);
        luaK_code(fs, c, line);  /* raw count word (C: cast(Instruction, c)) */
    }
    fs.freereg = base + 1;  /* free registers with list values */
}

// luaK_ret (lcode.c)
function luaK_ret(fs, first, nret, line) {
    luaK_codeABC(fs, OP.RETURN, first, nret + 1, 0, line);
}

// luaK_fixline (lcode.c)
function luaK_fixline(fs, line) {
    fs.f.lines[fs.pc - 1] = line;
}

// ---------------------------------------------------------------------------
// lcode.c — arithmetic / comparison / logical
// ---------------------------------------------------------------------------

// constfolding (lcode.c)
function constfolding(op, e1, e2) {
    if (!isnumeral(e1) || !isnumeral(e2)) return false;
    const v1 = e1.nval;
    const v2 = e2.nval;
    let r;
    switch (op) {
        case OP.ADD: r = v1 + v2; break;
        case OP.SUB: r = v1 - v2; break;
        case OP.MUL: r = v1 * v2; break;
        case OP.DIV:
            if (v2 === 0) return false;  /* do not attempt to divide by 0 */
            r = v1 / v2; break;
        case OP.MOD: {
            if (v2 === 0) return false;  /* do not attempt to divide by 0 */
            // luai_nummod: Lua's `%` floors toward the divisor
            r = v1 - Math.floor(v1 / v2) * v2;
            break;
        }
        case OP.POW: r = Math.pow(v1, v2); break;
        case OP.UNM: r = -v1; break;
        case OP.LEN: return false;  /* no constant folding for 'len' */
        default: return false;      // (CONCAT etc. never reach here with numerals)
    }
    if (Number.isNaN(r)) return false;  /* do not attempt to produce NaN */
    e1.nval = r;
    return true;
}

// codearith (lcode.c)
function codearith(fs, op, e1, e2, line) {
    if (constfolding(op, e1, e2)) return;
    const o1 = luaK_exp2RK(fs, e1, line);
    const o2 = (op !== OP.UNM && op !== OP.LEN) ? luaK_exp2RK(fs, e2, line) : 0;
    freeexp(fs, e2);
    freeexp(fs, e1);
    e1.info = luaK_codeABC(fs, op, 0, o1, o2, line);
    e1.k = V.RELOCABLE;
}

// codecomp (lcode.c)
function codecomp(fs, op, cond, e1, e2, line) {
    const o1 = luaK_exp2RK(fs, e1, line);
    const o2 = luaK_exp2RK(fs, e2, line);
    freeexp(fs, e2);
    freeexp(fs, e1);
    let c = cond;
    let a = o1, b = o2;
    if (c === 0 && op !== OP.EQ) {
        const temp = a; a = b; b = temp;  /* exchange args to replace by `<' or `<=' */
        c = 1;
    }
    e1.info = condjump(fs, op, c, a, b, line);
    e1.k = V.JMP;
}

// condjump (lcode.c)
function condjump(fs, op, a, b, c, line) {
    luaK_codeABC(fs, op, a, b, c, line);
    return luaK_jump(fs, line);
}

// jumponcond (lcode.c)
function jumponcond(fs, e, cond, line) {
    if (e.k === V.RELOCABLE) {
        const ie = getcode(fs, e);
        if (wordOp(ie) === OP.NOT) {
            fs.pc--;  /* remove previous OP_NOT */
            return condjump(fs, OP.TEST, wordB(ie), 0, cond ? 0 : 1, line);
        }
        /* else go through */
    }
    discharge2anyreg(fs, e, line);
    freeexp(fs, e);
    return condjump(fs, OP.TESTSET, NO_REG, e.info, cond, line);
}

// luaK_goiftrue (lcode.c)
function luaK_goiftrue(fs, e, line) {
    luaK_dischargevars(fs, e, line);
    let pc;
    switch (e.k) {
        case V.K: case V.KNUM: case V.TRUE:
            pc = NO_JUMP;  /* always true; do nothing */
            break;
        case V.FALSE:
            pc = luaK_jump(fs, line);  /* always jump */
            break;
        case V.JMP:
            invertjump(fs, e);
            pc = e.info;
            break;
        default:
            pc = jumponcond(fs, e, 0, line);
            break;
    }
    e.f = luaK_concat(fs, e.f, pc);  /* insert last jump in `f' list */
    luaK_patchtohere(fs, e.t);
    e.t = NO_JUMP;
}

// luaK_goiffalse (lcode.c)
function luaK_goiffalse(fs, e, line) {
    luaK_dischargevars(fs, e, line);
    let pc;
    switch (e.k) {
        case V.NIL: case V.FALSE:
            pc = NO_JUMP;  /* always false; do nothing */
            break;
        case V.TRUE:
            pc = luaK_jump(fs, line);  /* always jump */
            break;
        case V.JMP:
            pc = e.info;
            break;
        default:
            pc = jumponcond(fs, e, 1, line);
            break;
    }
    e.t = luaK_concat(fs, e.t, pc);  /* insert last jump in `t' list */
    luaK_patchtohere(fs, e.f);
    e.f = NO_JUMP;
}

// codenot (lcode.c)
function codenot(fs, e, line) {
    luaK_dischargevars(fs, e, line);
    switch (e.k) {
        case V.NIL: case V.FALSE:
            e.k = V.TRUE;
            break;
        case V.K: case V.KNUM: case V.TRUE:
            e.k = V.FALSE;
            break;
        case V.JMP:
            invertjump(fs, e);
            break;
        case V.RELOCABLE:
        case V.NONRELOC: {
            discharge2anyreg(fs, e, line);
            freeexp(fs, e);
            e.info = luaK_codeABC(fs, OP.NOT, 0, e.info, 0, line);
            e.k = V.RELOCABLE;
            break;
        }
        default:
            throw new LuacError('syntax error');  /* cannot happen */
    }
    /* interchange true and false lists */
    const temp = e.f; e.f = e.t; e.t = temp;
    removevalues(fs, e.f);
    removevalues(fs, e.t);
}

// luaK_prefix (lcode.c)
function luaK_prefix(fs, op, e, line) {
    const e2 = newExp();
    e2.t = NO_JUMP; e2.f = NO_JUMP; e2.k = V.KNUM; e2.nval = 0;
    switch (op) {
        case '-': {
            if (e.k === V.K) luaK_exp2anyreg(fs, e, line);  /* cannot operate on non-numeric constants */
            codearith(fs, OP.UNM, e, e2, line);
            break;
        }
        case 'not':
            codenot(fs, e, line);
            break;
        case '#': {
            luaK_exp2anyreg(fs, e, line);  /* cannot operate on constants */
            codearith(fs, OP.LEN, e, e2, line);
            break;
        }
        default:
            throw new LuacError(`syntax error near '${op}'`);  // e.g. Luau's `~`
    }
}

// luaK_infix (lcode.c)
function luaK_infix(fs, opr, v, line) {
    switch (opr) {
        case 'and':
            luaK_goiftrue(fs, v, line);
            break;
        case 'or':
            luaK_goiffalse(fs, v, line);
            break;
        case '..':
            luaK_exp2nextreg(fs, v, line);  /* operand must be on the `stack' */
            break;
        default: {
            if (!isnumeral(v)) luaK_exp2RK(fs, v, line);
            break;
        }
    }
}

const ARITH_OP = { '+': OP.ADD, '-': OP.SUB, '*': OP.MUL, '/': OP.DIV, '%': OP.MOD, '^': OP.POW };
const COMPARE = {
    '==': [OP.EQ, 1], '~=': [OP.EQ, 0],
    '<': [OP.LT, 1], '<=': [OP.LE, 1],
    '>': [OP.LT, 0], '>=': [OP.LE, 0],
};

// luaK_posfix (lcode.c)
function luaK_posfix(fs, op, e1, e2, line) {
    switch (op) {
        case 'and': {
            // lua_assert(e1->t == NO_JUMP);  /* list must be closed */
            luaK_dischargevars(fs, e2, line);
            e1.f = luaK_concat(fs, e1.f, e2.f);
            e1.k = e2.k; e1.info = e2.info;
            e1.aux = e2.aux; e1.t = e2.t;
            break;
        }
        case 'or': {
            // lua_assert(e1->f == NO_JUMP);  /* list must be closed */
            luaK_dischargevars(fs, e2, line);
            e1.t = luaK_concat(fs, e1.t, e2.t);
            e1.k = e2.k; e1.info = e2.info;
            e1.aux = e2.aux; e1.f = e2.f;
            break;
        }
        case '..': {
            luaK_exp2val(fs, e2, line);
            if (e2.k === V.RELOCABLE && wordOp(getcode(fs, e2)) === OP.CONCAT) {
                // lua_assert(e1->u.s.info == GETARG_B(getcode(fs, e2))-1);
                freeexp(fs, e1);
                fs.f.words[e2.info] = setB(getcode(fs, e2), e1.info);
                e1.k = e2.k; e1.info = e2.info;
            } else {
                luaK_exp2nextreg(fs, e2, line);  /* operand must be on the 'stack' */
                codearith(fs, OP.CONCAT, e1, e2, line);
            }
            break;
        }
        default: {
            if (ARITH_OP[op] !== undefined) {
                codearith(fs, ARITH_OP[op], e1, e2, line);
            } else if (COMPARE[op] !== undefined) {
                codecomp(fs, COMPARE[op][0], COMPARE[op][1], e1, e2, line);
            } else {
                throw new LuacError(`syntax error near '${op}'`);  // Luau-only operators
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Constants pool (lcode.c addk & friends)
// ---------------------------------------------------------------------------

const NIL_KEY = {};  // C uses the per-proto constant table object as nil's key

// addk (lcode.c)
function addk(fs, mapKey, value) {
    if (fs.h.has(mapKey)) return fs.h.get(mapKey);
    if (fs.nk > MAXARG_Bx) throw new LuacError('constant table overflow');
    const idx = fs.nk;
    fs.f.constants.push(value);
    fs.h.set(mapKey, idx);
    fs.nk++;
    return idx;
}

function luaK_stringK(fs, s) {
    return addk(fs, 's:' + s, { type: 'string', value: s });
}

function luaK_numberK(fs, r) {
    return addk(fs, 'n:' + r, { type: 'number', value: r });
}

function boolK(fs, b) {
    return addk(fs, 'b:' + (b ? 1 : 0), { type: 'boolean', value: !!b });
}

function nilK(fs) {
    return addk(fs, NIL_KEY, { type: 'nil' });
}

// ---------------------------------------------------------------------------
// lparser.c — blocks, scopes, locals, upvalues
// ---------------------------------------------------------------------------

// enterblock (lparser.c)
function enterblock(fs, bl, isbreakable) {
    bl.breaklist = NO_JUMP;
    bl.isbreakable = isbreakable;
    bl.nactvar = fs.nactvar;
    bl.upval = 0;
    bl.previous = fs.bl;
    fs.bl = bl;
}

// leaveblock (lparser.c)
function leaveblock(fs) {
    const bl = fs.bl;
    fs.bl = bl.previous;
    removevars(fs, bl.nactvar);
    if (bl.upval) luaK_codeABC(fs, OP.CLOSE, bl.nactvar, 0, 0, fs.ls.lastline);
    fs.freereg = fs.nactvar;  /* free registers */
    luaK_patchtohere(fs, bl.breaklist);
}

// registerlocalvar (lparser.c) — appends to the locvar table (monotonic index)
function registerlocalvar(fs, name) {
    if (!fs.f.locvars) fs.f.locvars = [];
    fs.f.locvars.push({ name, startpc: 0, endpc: 0 });
    return fs.nlocvars++;
}

// getlocvar (lparser.c): locvars[actvar[slot]]
function getlocvar(fs, slot) {
    return fs.f.locvars[fs.actvar[slot]];
}

// new_localvar (lparser.c)
function new_localvar(fs, name, n) {
    if (fs.nactvar + n + 1 > LUAI_MAXVARS) {
        throw new LuacError('main function has more than 200 local variables');
    }
    fs.actvar[fs.nactvar + n] = registerlocalvar(fs, name);
}

// adjustlocalvars (lparser.c)
function adjustlocalvars(fs, nvars) {
    fs.nactvar += nvars;
    for (; nvars; nvars--) {
        getlocvar(fs, fs.nactvar - nvars).startpc = fs.pc;
    }
}

// removevars (lparser.c)
function removevars(fs, tolevel) {
    while (fs.nactvar > tolevel) {
        getlocvar(fs, --fs.nactvar).endpc = fs.pc;
    }
}

// markupval (lparser.c)
function markupval(fs, level) {
    let bl = fs.bl;
    while (bl && bl.nactvar > level) bl = bl.previous;
    if (bl) bl.upval = 1;
}

// indexupvalue (lparser.c)
function indexupvalue(fs, name, v) {
    const f = fs.f;
    for (let i = 0; i < fs.upvalues.length; i++) {
        if (fs.upvalues[i].k === v.k && fs.upvalues[i].info === v.info) {
            return i;
        }
    }
    /* new one */
    if (fs.upvalues.length >= LUAI_MAXUPVALUES) {
        throw new LuacError('function tries to capture more than 200 upvalues');
    }
    fs.upvalues.push({ k: v.k, info: v.info });
    f.upvalues.push({ name });
    return fs.upvalues.length - 1;  // f->nups++
}

// searchvar (lparser.c) — actvar[slot] is the locvar index
function searchvar(fs, name) {
    for (let i = fs.nactvar - 1; i >= 0; i--) {
        if (getlocvar(fs, i).name === name) return i;
    }
    return -1;  /* not found */
}

// singlevaraux (lparser.c)
function singlevaraux(fs, name, v, base) {
    if (fs === null) {  /* no more levels? */
        initExp(v, V.GLOBAL, NO_REG);  /* default is global variable */
        return V.GLOBAL;
    }
    const lvl = searchvar(fs, name);  /* look up at current level */
    if (lvl >= 0) {
        initExp(v, V.LOCAL, lvl);
        if (!base) markupval(fs, lvl);  /* local will be used as an upval */
        return V.LOCAL;
    }
    /* not found at current level; try upper one */
    if (singlevaraux(fs.prev, name, v, 0) === V.GLOBAL) return V.GLOBAL;
    v.info = indexupvalue(fs, name, v);  /* else was LOCAL or UPVAL */
    v.k = V.UPVAL;  /* upvalue in this level */
    return V.UPVAL;
}

// singlevar (lparser.c)
function singlevar(fs, name, v) {
    if (singlevaraux(fs, name, v, 1) === V.GLOBAL) {
        v.info = luaK_stringK(fs, name);  /* info points to global name */
    }
}

// codestring (lparser.c)
function codestring(fs, e, s) {
    initExp(e, V.K, luaK_stringK(fs, s));
}

// ---------------------------------------------------------------------------
// lparser.c — expressions
// ---------------------------------------------------------------------------

const BINOP_PREC = {
    '+': [6, 6], '-': [6, 6], '*': [7, 7], '/': [7, 7], '%': [7, 7],
    '^': [10, 9], '..': [5, 4],
    '==': [3, 3], '~=': [3, 3], '<': [3, 3], '<=': [3, 3], '>': [3, 3], '>=': [3, 3],
    'and': [2, 2], 'or': [1, 1],
};

// expr (lparser.c)
function compileExp(fs, node, e, line) {
    compileSubExpr(fs, node, 0, e, line);
}

// subexpr (lparser.c) — driven from the parser's precedence-climbed tree.
function compileSubExpr(fs, node, limit, e, line) {
    if (node.type === 'unop') {
        compileSubExpr(fs, node.operand, UNARY_PRIORITY, e, line);
        luaK_prefix(fs, node.op, e, line);
        return;
    }
    if (node.type === 'binop') {
        const prec = BINOP_PREC[node.op];
        if (prec === undefined) throw new LuacError(`syntax error near '${node.op}'`);
        compileSubExpr(fs, node.left, limit, e, line);
        luaK_infix(fs, node.op, e, line);
        const e2 = newExp();
        compileSubExpr(fs, node.right, prec[1], e2, line);
        luaK_posfix(fs, node.op, e, e2, line);
        return;
    }
    compileSimpleExp(fs, node, e, line);
}

// simpleexp (lparser.c)
function compileSimpleExp(fs, node, e, line) {
    switch (node.type) {
        case 'number':
            initExp(e, V.KNUM, 0);
            e.nval = node.value;
            return;
        case 'string':
            codestring(fs, e, node.value);
            return;
        case 'nil':
            initExp(e, V.NIL, 0);
            return;
        case 'true':
            initExp(e, V.TRUE, 0);
            return;
        case 'false':
            initExp(e, V.FALSE, 0);
            return;
        case 'vararg': {
            if (!fs.f.isVarArg) {
                throw new LuacError("cannot use '...' outside a vararg function");
            }
            fs.f.isVarArg &= ~4;  /* VARARG_NEEDSARG: don't need 'arg' */
            initExp(e, V.VARARG, luaK_codeABC(fs, OP.VARARG, 0, 1, 0, line));
            return;
        }
        case 'table':
            constructor(fs, node, e, line);
            return;
        case 'function': {
            const r = compileBody(fs.ls, fs, 0, line, node.body);
            e.k = r.k; e.info = r.info; e.aux = r.aux; e.nval = r.nval;
            e.t = r.t; e.f = r.f;
            return;
        }
        default:
            compilePrimaryExp(fs, node, e, line);
            return;
    }
}

// primaryexp (lparser.c) — driven from the parser's nested suffix tree.
function compilePrimaryExp(fs, node, e, line) {
    switch (node.type) {
        case 'name':
            singlevar(fs, node.name, e);
            return;
        case 'paren': {
            // prefixexp: '(' expr ')'
            compileExp(fs, node.exp, e, line);
            luaK_dischargevars(fs, e, line);
            return;
        }
        case 'index': {
            // field / yindex: exp2anyreg + key + exp2val + indexed
            compilePrimaryExp(fs, node.exp, e, line);
            luaK_exp2anyreg(fs, e, line);
            const key = newExp();
            compileExp(fs, node.key, key, line);
            luaK_exp2val(fs, key, line);
            luaK_indexed(fs, e, key, line);
            return;
        }
        case 'call': {
            compilePrimaryExp(fs, node.exp, e, line);
            luaK_exp2nextreg(fs, e, line);
            funcargs(fs, node.args, e, line);
            return;
        }
        case 'methodcall': {
            compilePrimaryExp(fs, node.exp, e, line);
            const key = newExp();
            codestring(fs, key, node.method);
            luaK_self(fs, e, key, line);
            funcargs(fs, node.args, e, line);
            return;
        }
        default:
            throw new LuacError(`unexpected symbol near '${node.type}'`);
    }
}

// funcargs (lparser.c) — `call' in the reference.
function funcargs(fs, args, f, line) {
    if (f.k !== V.NONRELOC) throw new LuacError('syntax error');  // lua_assert(f->k == VNONRELOC)
    const argsE = newExp();
    if (args.length === 0) {
        argsE.k = V.VOID;  /* arg list is empty */
    } else {
        explist1(fs, args, argsE, line);
        luaK_setmultret(fs, argsE, line);
    }
    const base = f.info;  /* base register for call */
    let nparams;
    if (hasmultret(argsE.k)) {
        nparams = LUA_MULTRET;  /* open call */
    } else {
        if (argsE.k !== V.VOID) luaK_exp2nextreg(fs, argsE, line);  /* close last argument */
        nparams = fs.freereg - (base + 1);
    }
    initExp(f, V.CALL, luaK_codeABC(fs, OP.CALL, base, nparams + 1, 2, line));
    luaK_fixline(fs, line);
    fs.freereg = base + 1;  /* call removes function and arguments and leaves one result */
}

// field (lparser.c) — `.' and `:' NAME in funcname.
function field(fs, v, name, line) {
    luaK_exp2anyreg(fs, v, line);
    const key = newExp();
    codestring(fs, key, name);
    luaK_indexed(fs, v, key, line);
}

// luaO_int2fb (lobject.c)
function luaO_int2fb(x) {
    let e = 0;
    while (x >= 16) { x = (x + 1) >> 1; e++; }
    if (x < 8) return x;
    return ((e + 1) << 3) | (x - 8);
}

// constructor (lparser.c)
function constructor(fs, node, t, line) {
    const pc = luaK_codeABC(fs, OP.NEWTABLE, 0, 0, 0, line);
    const cc = { na: 0, nh: 0, tostore: 0, t, v: newExp() };
    initExp(t, V.RELOCABLE, pc);
    initExp(cc.v, V.VOID, 0);  /* no value (yet) */
    luaK_exp2nextreg(fs, t, line);  /* fix it at stack top (for gc) */
    for (const item of node.items) {
        closelistfield(fs, cc, line);
        if (item.explicit) recfield(fs, cc, item, line);
        else listfield(fs, cc, item, line);
    }
    lastlistfield(fs, cc, line);
    fs.f.words[pc] = setC(setB(fs.f.words[pc], luaO_int2fb(cc.na)), luaO_int2fb(cc.nh));
}

// recfield (lparser.c)
function recfield(fs, cc, item, line) {
    const reg = fs.freereg;
    const key = newExp();
    const val = newExp();
    if (cc.nh >= MAXARG_Bx) throw new LuacError('items in a constructor too large');
    compileExp(fs, item.key, key, line);
    luaK_exp2val(fs, key, line);  // yindex path; no-op for constant keys
    cc.nh++;
    luaK_exp2RK(fs, key, line);
    compileExp(fs, item.value, val, line);
    const treg = cc.t.info;
    const rkKey = luaK_exp2RK(fs, key, line);
    const rkVal = luaK_exp2RK(fs, val, line);
    luaK_codeABC(fs, OP.SETTABLE, treg, rkKey, rkVal, line);
    fs.freereg = reg;  /* free registers */
}

// listfield (lparser.c)
function listfield(fs, cc, item, line) {
    compileExp(fs, item.value, cc.v, line);
    if (cc.na >= MAXARG_Bx) throw new LuacError('items in a constructor too large');
    cc.na++;
    cc.tostore++;
}

// closelistfield (lparser.c)
function closelistfield(fs, cc, line) {
    if (cc.v.k === V.VOID) return;  /* there is no list item */
    luaK_exp2nextreg(fs, cc.v, line);
    cc.v.k = V.VOID;
    if (cc.tostore === LFIELDS_PER_FLUSH) {
        luaK_setlist(fs, cc.t.info, cc.na, cc.tostore, line);  /* flush */
        cc.tostore = 0;  /* no more items pending */
    }
}

// lastlistfield (lparser.c)
function lastlistfield(fs, cc, line) {
    if (cc.tostore === 0) return;
    if (hasmultret(cc.v.k)) {
        luaK_setmultret(fs, cc.v, line);
        luaK_setlist(fs, cc.t.info, cc.na, LUA_MULTRET, line);
        cc.na--;  /* do not count last expression (unknown number of elements) */
    } else {
        if (cc.v.k !== V.VOID) luaK_exp2nextreg(fs, cc.v, line);
        luaK_setlist(fs, cc.t.info, cc.na, cc.tostore, line);
    }
}

// ---------------------------------------------------------------------------
// lparser.c — statements
// ---------------------------------------------------------------------------

// cond (lparser.c)
function cond(fs, node, line) {
    const v = newExp();
    compileExp(fs, node, v, line);
    if (v.k === V.NIL) v.k = V.FALSE;  /* `falses' are all equal here */
    luaK_goiftrue(fs, v, line);
    return v.f;
}

// chunk (lparser.c) — the statement loop with register release.
function compileChunkStats(fs, block) {
    for (const stat of block) {
        const islast = compileStatement(fs, stat);
        fs.freereg = fs.nactvar;  /* free registers */
        if (islast) break;
    }
}

// statement (lparser.c) — returns 1 when the statement must be last (return/break).
function compileStatement(fs, stat) {
    const line = stat.line | 0;
    fs.ls.lastline = line;
    if (line > fs.ls.maxLine) fs.ls.maxLine = line;
    switch (stat.type) {
        case 'if':
            ifstat(fs, stat);
            return 0;
        case 'while':
            whilestat(fs, stat);
            return 0;
        case 'do': {
            const bl = { previous: null };
            enterblock(fs, bl, 0);
            compileChunkStats(fs, stat.block);
            leaveblock(fs);
            return 0;
        }
        case 'fornum':
        case 'forin':
            forstat(fs, stat);
            return 0;
        case 'repeat':
            repeatstat(fs, stat);
            return 0;
        case 'function':
            funcstat(fs, stat);
            return 0;
        case 'local':
            compileLocal(fs, stat);
            return 0;
        case 'localfunction':
            localfunc(fs, stat);
            return 0;
        case 'return':
            retstat(fs, stat);
            return 1;  /* must be last statement */
        case 'break':
            breakstat(fs, stat);
            return 1;  /* must be last statement */
        case 'goto':
            throw new LuacError("'goto' label not supported in Lua 5.1");
        case 'assign': {
            // exprstat: primaryexp per target (with conflict copies), then assignment.
            const targets = [];
            for (let i = 0; i < stat.targets.length; i++) {
                const t = newExp();
                compilePrimaryExp(fs, stat.targets[i], t, line);
                if (!(t.k >= V.LOCAL && t.k <= V.INDEXED)) {
                    throw new LuacError('syntax error');  // check_condition in assignment()
                }
                if (i > 0 && t.k === V.LOCAL) check_conflict(fs, targets, t, line);
                targets.push(t);
            }
            compileAssignment(fs, targets, stat.exprs, line);
            return 0;
        }
        case 'exprstmt': {
            for (const expr of stat.exprs) {
                const v = newExp();
                compilePrimaryExp(fs, expr, v, line);
                if (v.k === V.CALL) {
                    fs.f.words[v.info] = setC(getcode(fs, v), 1);  /* call statement uses no results */
                } else {
                    throw new LuacError('syntax error');
                }
            }
            return 0;
        }
        default:
            throw new LuacError(`unexpected symbol near '${stat.type}'`);
    }
}

// exprstat -> assignment (lparser.c, recursive LHS chain flattened by the parser).
// The innermost target is stored first (last expression, or adjusted padding);
// every outer target then gets the `default' assignment of register freereg-1.
function compileAssignment(fs, targets, exprs, line) {
    const nvars = targets.length;
    const e = newExp();
    const nexps = explist1(fs, exprs, e, line);
    let firstDefault;
    if (nexps !== nvars) {
        adjust_assign(fs, nvars, nexps, e, line);
        if (nexps > nvars) fs.freereg -= nexps - nvars;  /* remove extra values */
        firstDefault = nvars - 1;  /* innermost falls through to the default */
    } else {
        luaK_setoneret(fs, e, line);  /* close last expression */
        luaK_storevar(fs, targets[nvars - 1], e, line);
        firstDefault = nvars - 2;  /* innermost returned early (`avoid default') */
    }
    for (let i = firstDefault; i >= 0; i--) {
        const d = newExp();
        initExp(d, V.NONRELOC, fs.freereg - 1);
        luaK_storevar(fs, targets[i], d, line);
    }
}

// check_conflict (lparser.c)
function check_conflict(fs, chain, v, line) {
    const extra = fs.freereg;  /* eventual position to save local variable */
    let conflict = 0;
    for (const lh of chain) {
        if (lh.k === V.INDEXED) {
            if (lh.info === v.info) {  /* conflict? */
                conflict = 1;
                lh.info = extra;  /* previous assignment will use safe copy */
            }
            if (lh.aux === v.info) {  /* conflict? */
                conflict = 1;
                lh.aux = extra;  /* previous assignment will use safe copy */
            }
        }
    }
    if (conflict) {
        luaK_codeABC(fs, OP.MOVE, fs.freereg, v.info, 0, line);  /* make copy */
        luaK_reserveregs(fs, 1);
    }
}

// explist1 (lparser.c)
function explist1(fs, exprs, v, line) {
    let n = 1;  /* at least one expression */
    compileExp(fs, exprs[0], v, line);
    for (let i = 1; i < exprs.length; i++) {
        luaK_exp2nextreg(fs, v, line);
        compileExp(fs, exprs[i], v, line);
        n++;
    }
    return n;
}

// adjust_assign (lparser.c)
function adjust_assign(fs, nvars, nexps, e, line) {
    let extra = nvars - nexps;
    if (hasmultret(e.k)) {
        extra++;  /* includes call itself */
        if (extra < 0) extra = 0;
        luaK_setreturns(fs, e, extra, line);  /* last exp. provides the difference */
        if (extra > 1) luaK_reserveregs(fs, extra - 1);
    } else {
        if (e.k !== V.VOID) luaK_exp2nextreg(fs, e, line);  /* close last expression */
        if (extra > 0) {
            const reg = fs.freereg;
            luaK_reserveregs(fs, extra);
            luaK_nil(fs, reg, extra, line);
        }
    }
}

// localstat (lparser.c)
function compileLocal(fs, stat) {
    const nvars = stat.names.length;
    for (let i = 0; i < nvars; i++) new_localvar(fs, stat.names[i], i);
    const e = newExp();
    let nexps = 0;
    if (stat.exprs) nexps = explist1(fs, stat.exprs, e, stat.line);
    else e.k = V.VOID;
    adjust_assign(fs, nvars, nexps, e, stat.line);
    adjustlocalvars(fs, nvars);
}

// localfunc (lparser.c)
function localfunc(fs, stat) {
    const v = newExp();
    const b = newExp();
    new_localvar(fs, stat.name, 0);
    initExp(v, V.LOCAL, fs.freereg);
    luaK_reserveregs(fs, 1);
    adjustlocalvars(fs, 1);
    const r = compileBody(fs.ls, fs, 0, stat.line, stat.body);
    b.k = r.k; b.info = r.info; b.aux = r.aux; b.nval = r.nval; b.t = r.t; b.f = r.f;
    luaK_storevar(fs, v, b, stat.line);
    /* debug information will only see the variable after this point! */
    getlocvar(fs, fs.nactvar - 1).startpc = fs.pc;
}

// funcstat (lparser.c)
function funcstat(fs, stat) {
    const v = newExp();
    const b = newExp();
    singlevar(fs, stat.parts[0].name, v);
    let needself = 0;
    for (let i = 1; i < stat.parts.length; i++) {
        field(fs, v, stat.parts[i].name, stat.line);
    }
    if (stat.isMethod) needself = 1;
    const r = compileBody(fs.ls, fs, needself, stat.line, stat.body);
    b.k = r.k; b.info = r.info; b.aux = r.aux; b.nval = r.nval; b.t = r.t; b.f = r.f;
    luaK_storevar(fs, v, b, stat.line);
    luaK_fixline(fs, stat.line);  /* definition `happens' in the first line */
}

// retstat (lparser.c)
function retstat(fs, stat) {
    const e = newExp();
    let first, nret;
    if (!stat.exprs || stat.exprs.length === 0) {
        first = 0; nret = 0;  /* return no values */
    } else {
        nret = explist1(fs, stat.exprs, e, stat.line);
        if (hasmultret(e.k)) {
            luaK_setmultret(fs, e, stat.line);
            if (e.k === V.CALL && nret === 1) {  /* tail call? */
                fs.f.words[e.info] = setOp(getcode(fs, e), OP.TAILCALL);
                // lua_assert(GETARG_A(getcode(fs,&e)) == fs->nactvar);
            }
            first = fs.nactvar;
            nret = LUA_MULTRET;  /* return all values */
        } else {
            if (nret === 1) {  /* only one single value? */
                first = luaK_exp2anyreg(fs, e, stat.line);
            } else {
                luaK_exp2nextreg(fs, e, stat.line);  /* values must go to the `stack' */
                first = fs.nactvar;  /* return all `active' values */
            }
        }
    }
    luaK_ret(fs, first, nret, stat.line);
}

// breakstat (lparser.c)
function breakstat(fs) {
    let bl = fs.bl;
    let upval = 0;
    while (bl && !bl.isbreakable) {
        upval |= bl.upval;
        bl = bl.previous;
    }
    if (!bl) throw new LuacError('no loop to break');
    if (upval) luaK_codeABC(fs, OP.CLOSE, bl.nactvar, 0, 0, fs.ls.lastline);
    bl.breaklist = luaK_concat(fs, bl.breaklist, luaK_jump(fs, fs.ls.lastline));
}

// whilestat (lparser.c)
function whilestat(fs, stat) {
    const whileinit = luaK_getlabel(fs);
    const condexit = cond(fs, stat.cond, stat.line);
    const bl = { previous: null };
    enterblock(fs, bl, 1);
    compileChunkStats(fs, stat.block);  // DO block END
    luaK_patchlist(fs, luaK_jump(fs, fs.ls.lastline), whileinit);
    leaveblock(fs);
    luaK_patchtohere(fs, condexit);  /* false conditions finish the loop */
}

// repeatstat (lparser.c)
function repeatstat(fs, stat) {
    const repeat_init = luaK_getlabel(fs);
    const bl1 = { previous: null };  /* loop block */
    const bl2 = { previous: null };  /* scope block */
    enterblock(fs, bl1, 1);
    enterblock(fs, bl2, 0);
    compileChunkStats(fs, stat.block);
    const condexit = cond(fs, stat.cond, stat.line);  /* read condition (inside scope block) */
    if (!bl2.upval) {  /* no upvalues? */
        leaveblock(fs);  /* finish scope */
        luaK_patchlist(fs, condexit, repeat_init);  /* close the loop */
    } else {  /* complete semantics when there are upvalues */
        breakstat(fs);  /* if condition then break */
        luaK_patchtohere(fs, condexit);  /* else... */
        leaveblock(fs);  /* finish scope... */
        luaK_patchlist(fs, luaK_jump(fs, fs.ls.lastline), repeat_init);  /* and repeat */
    }
    leaveblock(fs);  /* finish loop */
}

// test_then_block (lparser.c)
function test_then_block(fs, clause) {
    // The condition uses the line of the IF/ELSEIF keyword (C: luaX_next skips
    // the keyword, so ls->lastline is the keyword's line when cond runs).
    const condexit = cond(fs, clause.cond, clause.line);
    const bl = { previous: null };
    enterblock(fs, bl, 0);
    compileChunkStats(fs, clause.block);  /* `then' part */
    leaveblock(fs);
    return condexit;
}

// ifstat (lparser.c)
function ifstat(fs, stat) {
    let flist = test_then_block(fs, stat.clauses[0]);  /* IF cond THEN block */
    let escapelist = NO_JUMP;
    for (let i = 1; i < stat.clauses.length; i++) {
        escapelist = luaK_concat(fs, escapelist, luaK_jump(fs, fs.ls.lastline));
        luaK_patchtohere(fs, flist);
        flist = test_then_block(fs, stat.clauses[i]);  /* ELSEIF cond THEN block */
    }
    if (stat.elseBlock) {
        escapelist = luaK_concat(fs, escapelist, luaK_jump(fs, fs.ls.lastline));
        luaK_patchtohere(fs, flist);
        const bl = { previous: null };
        enterblock(fs, bl, 0);
        compileChunkStats(fs, stat.elseBlock);  /* `else' part */
        leaveblock(fs);
    } else {
        escapelist = luaK_concat(fs, escapelist, flist);
    }
    luaK_patchtohere(fs, escapelist);
}

// forstat (lparser.c)
function forstat(fs, stat) {
    const bl = { previous: null };
    enterblock(fs, bl, 1);  /* scope for loop and control variables */
    if (stat.type === 'fornum') fornum(fs, stat);
    else forlist(fs, stat);
    leaveblock(fs);  /* loop scope (`break' jumps to this point) */
}

// exp1 (lparser.c)
function exp1(fs, node, line) {
    const e = newExp();
    compileExp(fs, node, e, line);
    luaK_exp2nextreg(fs, e, line);
}

// fornum (lparser.c)
function fornum(fs, stat) {
    const line = stat.line;
    const base = fs.freereg;
    new_localvar(fs, '(for index)', 0);
    new_localvar(fs, '(for limit)', 1);
    new_localvar(fs, '(for step)', 2);
    new_localvar(fs, stat.name, 3);
    exp1(fs, stat.start, line);  /* initial value */
    exp1(fs, stat.limit, line);  /* limit */
    if (stat.step) {
        exp1(fs, stat.step, line);  /* optional step */
    } else {  /* default step = 1 */
        luaK_codeABx(fs, OP.LOADK, fs.freereg, luaK_numberK(fs, 1), line);
        luaK_reserveregs(fs, 1);
    }
    forbody(fs, base, line, 1, 1, stat.block);
}

// forlist (lparser.c)
function forlist(fs, stat) {
    const e = newExp();
    let nvars = 0;
    const base = fs.freereg;
    /* create control variables */
    new_localvar(fs, '(for generator)', nvars++);
    new_localvar(fs, '(for state)', nvars++);
    new_localvar(fs, '(for control)', nvars++);
    /* create declared variables */
    for (const name of stat.names) new_localvar(fs, name, nvars++);
    const line = stat.line;
    const nexps = explist1(fs, stat.exprs, e, line);
    adjust_assign(fs, 3, nexps, e, line);
    luaK_checkstack(fs, 3);  /* extra space to call generator */
    forbody(fs, base, line, nvars - 3, 0, stat.block);
}

// forbody (lparser.c)
function forbody(fs, base, line, nvars, isnum, block) {
    const bl = { previous: null };
    adjustlocalvars(fs, 3);  /* control variables */
    const prep = isnum
        ? luaK_codeAsBx(fs, OP.FORPREP, base, NO_JUMP, line)
        : luaK_jump(fs, line);
    enterblock(fs, bl, 0);  /* scope for declared variables */
    adjustlocalvars(fs, nvars);
    luaK_reserveregs(fs, nvars);
    compileChunkStats(fs, block);
    leaveblock(fs);  /* end of scope for declared variables */
    luaK_patchtohere(fs, prep);
    const endfor = isnum
        ? luaK_codeAsBx(fs, OP.FORLOOP, base, NO_JUMP, line)
        : luaK_codeABC(fs, OP.TFORLOOP, base, 0, nvars, line);
    luaK_fixline(fs, line);  /* pretend that `OP_FOR' starts the loop */
    luaK_patchlist(fs, (isnum ? endfor : luaK_jump(fs, line)), prep + 1);
}

// ---------------------------------------------------------------------------
// body / open_func / close_func / pushclosure (lparser.c)
// ---------------------------------------------------------------------------

// pushclosure (lparser.c)
// pushclosure (lparser.c). The C code emits via luaK_codeABx/luaK_codeABC,
// which stamp `fs->ls->lastline' — the shared lexer's last-token line, which
// by now is the `end' of the function body, not the `function' keyword's line.
function pushclosure(fs, childFs, e) {
    if (fs.np > MAXARG_Bx) throw new LuacError('constant table overflow');
    const line = fs.ls.lastline;
    const idx = fs.np;
    fs.np++;
    fs.f.protos.push(childFs.f);
    initExp(e, V.RELOCABLE, luaK_codeABx(fs, OP.CLOSURE, 0, idx, line));
    for (let i = 0; i < childFs.f.upvalues.length; i++) {
        const uv = childFs.upvalues[i];
        const o = (uv.k === V.LOCAL) ? OP.MOVE : OP.GETUPVAL;
        luaK_codeABC(fs, o, 0, uv.info, 0, line);
    }
}

// body (lparser.c) — open_func, parlist, chunk, close_func, pushclosure.
function compileBody(ls, parentFs, needself, line, body) {
    const e = newExp();
    const childProto = {
        chunkName: null,
        line,             // linedefined
        lastLine: line,   // lastlinedefined (updated after the body)
        words: [], constants: [], protos: [], lines: [],
        upvalues: [],     // serialized upvalue names
        numParams: 0, isVarArg: 0, maxStack: 2,
    };
    const child = new FuncState(ls, parentFs, childProto);  // open_func
    child.ls.lastline = line;  // body(ls,e,needself,line): `end' of `function ... end'

    if (needself) {
        new_localvar(child, 'self', 0);
        adjustlocalvars(child, 1);
    }
    // parlist (lparser.c): params in source order; `...' may appear mid-list.
    let nparams = 0;
    for (const p of body.params) {
        if (p === '...') {
            new_localvar(child, 'arg', nparams++);  // LUA_COMPAT_VARARG
            childProto.isVarArg |= 1 | 4;           // VARARG_HASARG | VARARG_NEEDSARG
            childProto.isVarArg |= 2;               // VARARG_ISVARARG
        } else {
            new_localvar(child, p, nparams++);
        }
    }
    adjustlocalvars(child, nparams);
    childProto.numParams = child.nactvar - (childProto.isVarArg & 1);
    luaK_reserveregs(child, child.nactvar);  /* reserve registers for parameters */

    // chunk (lparser.c); the last statement's line feeds lastlinedefined
    // (lparser.c chunk(): after the block, ls->linenumber is the `end' token's
    // line; check_match does not advance the token)
    compileChunkStats(child, body.block);
    if (body.endTok) {
        child.ls.lastline = body.endTok.line;
        if (body.endTok.line > child.ls.maxLine) child.ls.maxLine = body.endTok.line;
        childProto.lastLine = body.endTok.line;
    }

    // close_func (lparser.c)
    removevars(child, 0);
    luaK_ret(child, 0, 0, ls.lastline);  /* final return */

    pushclosure(parentFs, child, e);
    return e;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function compile(source, chunkName = 'input.lua') {
    const ast = parse(source);

    // luac embeds the chunk name with a leading `@' (luaO_chunkid convention)
    if (chunkName && chunkName[0] !== '@' && chunkName[0] !== '=') {
        chunkName = '@' + chunkName;
    }

    const ls = { source, lastline: 1, maxLine: 1 };
    const mainProto = {
        chunkName,
        line: 0,
        lastLine: 0,
        words: [],
        lines: [],
        constants: [],
        protos: [],
        maxStack: 2,
        upvalues: [],
        numParams: 0,
        isVarArg: 2,  // main chunk: VARARG_ISVARARG
    };

    const fs = new FuncState(ls, null, mainProto);

    // luaY_parser: open_func, chunk, close_func.
    // Note: the main chunk's lastlinedefined is never set by luac (stays 0).
    compileChunkStats(fs, ast.block);
    removevars(fs, 0);
    luaK_ret(fs, 0, 0, ls.lastline);  /* final return */

    return serializeChunk(mainProto);
}

// ---------------------------------------------------------------------------
// Binary serialization
// ---------------------------------------------------------------------------

function latin1Bytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
        const cp = str.charCodeAt(i);
        out.push(cp <= 0xff ? cp : 0x3f);
    }
    return out;
}

class ByteBuf {
    constructor() { this.bytes = []; }
    byte(b) { this.bytes.push(b & 0xff); }
    int(value) {
        this.bytes.push(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >> 24) & 0xff);
    }
    double(value) {
        const buf = Buffer.alloc(8);
        buf.writeDoubleLE(value, 0);
        for (const b of buf) this.bytes.push(b);
    }
    sizeT(value) {
        // 64-bit little-endian size_t (matches sizeof(size_t)==8 in the header)
        const lo = value >>> 0;
        const hi = Math.floor(value / 4294967296) >>> 0;
        this.bytes.push(lo & 0xff, (lo >>> 8) & 0xff, (lo >>> 16) & 0xff, (lo >>> 24) & 0xff);
        this.bytes.push(hi & 0xff, (hi >>> 8) & 0xff, (hi >>> 16) & 0xff, (hi >>> 24) & 0xff);
    }
    luaString(str) {
        const bytes = latin1Bytes(str);
        this.sizeT(bytes.length + 1); // include trailing NUL
        for (const b of bytes) this.byte(b);
        this.byte(0);
    }
}

export function serializeChunk(proto) {
    const out = new ByteBuf();

    // Header (matches luaU_header in ldump.c)
    out.bytes.push(0x1B, 0x4C, 0x75, 0x61); // \27Lua
    out.byte(0x51);          // LUAC_VERSION
    out.byte(0);             // LUAC_FORMAT
    out.byte(1);             // endianness: 1 = little endian (host)
    out.byte(4);             // sizeof(int)
    out.byte(8);             // sizeof(size_t)  [we emit 64-bit size_t]
    out.byte(4);             // sizeof(Instruction)
    out.byte(8);             // sizeof(lua_Number)
    out.byte(0);             // integral flag: numbers are stored as doubles

    serializeProtoBody(out, proto);

    return Buffer.from(out.bytes);
}

function serializeProtoBody(out, proto) {
    // Source string: child protos share the parent's source (dumped as NULL,
    // i.e. size 0); only the main chunk carries the real name.
    if (proto.chunkName) out.luaString(proto.chunkName);
    else out.sizeT(0);
    out.int(proto.line | 0);
    out.int(proto.lastLine | 0);
    out.byte(proto.upvalues.length);
    out.byte(proto.numParams | 0);
    out.byte(proto.isVarArg | 0);
    out.byte(proto.maxStack | 0);

    // code
    out.int(proto.words.length);
    for (const w of proto.words) out.int(toInt32(w));

    // constants
    out.int(proto.constants.length);
    for (const c of proto.constants) {
        switch (c.type) {
            case 'nil': out.byte(0); break;
            case 'boolean': out.byte(1); out.byte(c.value ? 1 : 0); break;
            case 'number': out.byte(3); out.double(c.value); break;
            case 'string': out.byte(4); out.luaString(c.value); break;
        }
    }

    // prototypes
    out.int(proto.protos.length);
    for (const p of proto.protos) serializeProtoBody(out, p);

    // debug: line info
    out.int(proto.lines.length);
    for (const l of proto.lines) out.int(l | 0);

    // debug: local variables (DumpDebug: name, startpc, endpc)
    const locvars = proto.locvars || [];
    out.int(locvars.length);
    for (const lv of locvars) {
        out.luaString(lv.name);
        out.int(lv.startpc | 0);
        out.int(lv.endpc | 0);
    }

    // debug: upvalue NAMES only (DumpDebug writes just the strings; the
    // start/end ints belong to locvars, not upvalues).
    out.int(proto.upvalues.length);
    for (const uv of proto.upvalues) {
        out.luaString(uv.name || '');
    }
}