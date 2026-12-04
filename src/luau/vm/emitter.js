// src/luau/vm/emitter.js
// Tahap 5 (Bagian 2): Polymorphic Luau VM Runtime Code Generator.
// Menghasilkan script Luau standalone yang men-dekripsi & mengeksekusi ProtectedBundle.

import { OpCode } from '../compiler/opcodes.js';
import { SeededRng } from '../obfuscator/prng.js';
import { serializeBundle } from './serializer.js';

const RESERVED_LUAU = new Set([
    'and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function',
    'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return', 'then',
    'true', 'until', 'while',
]);

class NameGen {
    constructor(rng, minify) {
        this.rng = rng;
        this.minify = minify;
        this.used = new Set(RESERVED_LUAU);
        this.map = new Map();
    }

    get(logicalName) {
        if (!this.minify) return logicalName;
        if (this.map.has(logicalName)) return this.map.get(logicalName);

        const headChars = 'lIO_';
        const tailChars = 'lI1O0_';
        let name = '';
        while (!name || this.used.has(name)) {
            const len = this.rng.int(4, 7);
            name = headChars[this.rng.int(0, headChars.length - 1)];
            for (let i = 1; i < len; i++) {
                name += tailChars[this.rng.int(0, tailChars.length - 1)];
            }
        }
        this.used.add(name);
        this.map.set(logicalName, name);
        return name;
    }
}

function fmtBiasExpr(rawExpr, bias) {
    if (bias === 0) return rawExpr;
    if (bias > 0) return `(${rawExpr}-${bias})`;
    return `(${rawExpr}+${-bias})`;
}

/**
 * Memecah string literal menjadi beberapa potongan acak yang di-shuffle
 * lalu direkonstruksi saat runtime memakai tabel order ber-bias.
 */
function emitSplitStringDecl(targetVar, str, rng, concatVar, ng, minChunk, maxChunk) {
    if (str.length < minChunk * 2) {
        return [`  local ${targetVar}="${str}"`];
    }

    const pieces = [];
    let offset = 0;
    while (offset < str.length) {
        const size = rng.int(minChunk, maxChunk);
        pieces.push(str.slice(offset, offset + size));
        offset += size;
    }

    // Acak urutan potongan sambil menyimpan peta urutan asli -> indeks acak (1-based)
    const indexed = pieces.map((text, origIdx) => ({ text, origIdx }));
    rng.shuffle(indexed);

    const bias = rng.int(17, 240);
    const order = new Array(pieces.length);
    for (let shuffledPos = 0; shuffledPos < indexed.length; shuffledPos++) {
        order[indexed[shuffledPos].origIdx] = (shuffledPos + 1) + bias;
    }

    const chunksVar = ng.get(`_sc_${targetVar}`);
    const orderVar = ng.get(`_so_${targetVar}`);
    const accVar = ng.get(`_sa_${targetVar}`);

    return [
        `  local ${chunksVar}={${indexed.map((x) => `"${x.text}"`).join(',')}}`,
        `  local ${orderVar}={${order.join(',')}}`,
        `  local ${accVar}={}`,
        `  for _i=1,#${orderVar} do ${accVar}[_i]=${chunksVar}[${orderVar}[_i]-${bias}] end`,
        `  local ${targetVar}=${concatVar}(${accVar})`,
    ];
}

/**
 * Menghasilkan body Luau untuk satu opcode standar dengan variabel lokal a, b, c.
 */
function emitStandardOp(baseOp, v) {
    const {
        R, K, pc, top, env, upvals, openUpvals, protos,
        vargs, vcount, pack, unpack, floor, tonumber, tostring,
        typeFn, getmt, nextFn, closeUpvals, getOpenUpval, wrapProto,
        a, b, c,
    } = v;

    switch (baseOp) {
        case OpCode.LOADNIL:
            return `for _i=${a},${a}+${b} do ${R}[_i]=nil end`;

        case OpCode.LOADBOOL:
            return `${R}[${a}]=(${b}~=0) if ${c}~=0 then ${pc}=${pc}+1 end`;

        case OpCode.LOADK:
            return `${R}[${a}]=${K}[${b}+1]`;

        case OpCode.MOVE:
            return `${R}[${a}]=${R}[${b}]`;

        case OpCode.GETGLOBAL:
            return `${R}[${a}]=${env}[${K}[${b}+1]]`;

        case OpCode.SETGLOBAL:
            return `${env}[${K}[${b}+1]]=${R}[${a}]`;

        case OpCode.GETUPVAL:
            return `local _u=${upvals}[${b}+1] if _u[1] then ${R}[${a}]=_u[1][_u[2]] else ${R}[${a}]=_u[3] end`;

        case OpCode.SETUPVAL:
            return `local _u=${upvals}[${b}+1] if _u[1] then _u[1][_u[2]]=${R}[${a}] else _u[3]=${R}[${a}] end`;

        case OpCode.CLOSE:
            return `${closeUpvals}(${a})`;

        case OpCode.NEWTABLE:
            return `${R}[${a}]={}`;

        case OpCode.GETTABLE:
            return `${R}[${a}]=${R}[${b}][${R}[${c}]]`;

        case OpCode.GETTABLEK:
            return `${R}[${a}]=${R}[${b}][${K}[${c}+1]]`;

        case OpCode.SETTABLE:
            return `${R}[${a}][${R}[${b}]]=${R}[${c}]`;

        case OpCode.SETTABLEK:
            return `${R}[${a}][${K}[${b}+1]]=${R}[${c}]`;

        case OpCode.SETLIST:
            return `local _n=(${b}==0) and (${top}-${a}) or ${b} local _t=${R}[${a}] for _i=1,_n do _t[${c}+_i]=${R}[${a}+_i] end`;

        case OpCode.SELF:
            return `local _o=${R}[${b}] ${R}[${a}+1]=_o ${R}[${a}]=_o[${K}[${c}+1]]`;

        case OpCode.ADD:
            return `${R}[${a}]=${R}[${b}]+${R}[${c}]`;

        case OpCode.SUB:
            return `${R}[${a}]=${R}[${b}]-${R}[${c}]`;

        case OpCode.MUL:
            return `${R}[${a}]=${R}[${b}]*${R}[${c}]`;

        case OpCode.DIV:
            return `${R}[${a}]=${R}[${b}]/${R}[${c}]`;

        case OpCode.IDIV:
            return `${R}[${a}]=${floor}(${R}[${b}]/${R}[${c}])`;

        case OpCode.MOD:
            return `${R}[${a}]=${R}[${b}]%${R}[${c}]`;

        case OpCode.POW:
            return `${R}[${a}]=${R}[${b}]^${R}[${c}]`;

        case OpCode.UNM:
            return `${R}[${a}]=-${R}[${b}]`;

        case OpCode.NOT:
            return `${R}[${a}]=not ${R}[${b}]`;

        case OpCode.LEN:
            return `${R}[${a}]=#${R}[${b}]`;

        case OpCode.CONCAT:
            return `local _s=${R}[${b}] for _i=${b}+1,${c} do _s=_s..${R}[_i] end ${R}[${a}]=_s`;

        case OpCode.TOSTRING:
            return `${R}[${a}]=${tostring}(${R}[${b}])`;

        case OpCode.EQ:
            return `${R}[${a}]=(${R}[${b}]==${R}[${c}])`;

        case OpCode.NEQ:
            return `${R}[${a}]=(${R}[${b}]~=${R}[${c}])`;

        case OpCode.LT:
            return `${R}[${a}]=(${R}[${b}]<${R}[${c}])`;

        case OpCode.LE:
            return `${R}[${a}]=(${R}[${b}]<=${R}[${c}])`;

        case OpCode.JMP:
            return `if ${a}>0 then ${closeUpvals}(${a}-1) end ${pc}=${b}+1`;

        case OpCode.JUMPIF:
            return `if ${R}[${a}] then ${pc}=${b}+1 end`;

        case OpCode.JUMPIFNOT:
            return `if not ${R}[${a}] then ${pc}=${b}+1 end`;

        case OpCode.CALL:
            return [
                `local _fn=${R}[${a}]`,
                `local _ae=(${b}==0) and ${top} or (${a}+${b}-1)`,
                `local _nr,_rt`,
                `if _ae>=${a}+1 then _nr,_rt=${pack}(_fn(${unpack}(${R},${a}+1,_ae))) else _nr,_rt=${pack}(_fn()) end`,
                `if ${c}==0 then for _i=1,_nr do ${R}[${a}+_i-1]=_rt[_i] end ${top}=${a}+_nr-1`,
                `elseif ${c}>1 then for _i=1,${c}-1 do ${R}[${a}+_i-1]=_rt[_i] end end`,
            ].join(' ');

        case OpCode.RETURN:
            return [
                `${closeUpvals}(0)`,
                `if ${b}==1 then return`,
                `elseif ${b}==0 then if ${top}>=${a} then return ${unpack}(${R},${a},${top}) else return end`,
                `else return ${unpack}(${R},${a},${a}+${b}-2) end`,
            ].join(' ');

        case OpCode.CLOSURE:
            return [
                `local _sp=${protos}[${b}+1]`,
                `local _su={}`,
                `local _ud=_sp[7]`,
                `for _i=1,#_ud do local _d=_ud[_i] if _d[1]==1 then _su[_i]=${getOpenUpval}(_d[2]) else _su[_i]=${upvals}[_d[2]+1] end end`,
                `${R}[${a}]=${wrapProto}(_sp,_su)`,
            ].join(' ');

        case OpCode.VARARG:
            return [
                `if ${b}==0 then for _i=1,${vcount} do ${R}[${a}+_i-1]=${vargs}[_i] end ${top}=${a}+${vcount}-1`,
                `else for _i=1,${b}-1 do ${R}[${a}+_i-1]=${vargs}[_i] end end`,
            ].join(' ');

        case OpCode.FORPREP:
            return `${R}[${a}]=${tonumber}(${R}[${a}])-${tonumber}(${R}[${a}+2]) ${pc}=${b}+1`;

        case OpCode.FORLOOP:
            return `local _st=${R}[${a}+2] local _ix=${R}[${a}]+_st ${R}[${a}]=_ix if (_st>=0 and _ix<=${R}[${a}+1]) or (_st<0 and _ix>=${R}[${a}+1]) then ${R}[${a}+3]=_ix ${pc}=${b}+1 end`;

        case OpCode.FORGPREP:
            return [
                `if ${typeFn}(${R}[${a}])=="table" then`,
                `local _mt=${getmt}(${R}[${a}])`,
                `if _mt and _mt.__iter then local _g,_s,_k=_mt.__iter(${R}[${a}]) ${R}[${a}]=_g ${R}[${a}+1]=_s ${R}[${a}+2]=_k`,
                `elseif not (_mt and _mt.__call) then ${R}[${a}+1]=${R}[${a}] ${R}[${a}]=${nextFn} ${R}[${a}+2]=nil end`,
                `end ${pc}=${b}+1`,
            ].join(' ');

        case OpCode.FORGLOOP:
            return [
                `local _nr,_rt=${pack}(${R}[${a}](${R}[${a}+1],${R}[${a}+2]))`,
                `for _i=1,${c} do ${R}[${a}+2+_i]=_rt[_i] end`,
                `if ${R}[${a}+3]~=nil then ${R}[${a}+2]=${R}[${a}+3] ${pc}=${b}+1 end`,
            ].join(' ');

        default:
            throw new Error(`Emitter: unsupported OpCode ${baseOp}`);
    }
}

function emitLeafHandler(vop, desc, v, indent) {
    const { ins, a, b, c } = v;
    const bi = desc.biases;

    if (desc.kind === 'super') {
        const lines = [
            `${indent}local ${a},${b},${c}=${fmtBiasExpr(`${ins}[2]`, bi.a)},${fmtBiasExpr(`${ins}[3]`, bi.b)},${fmtBiasExpr(`${ins}[4]`, bi.c)}`,
            `${indent}do ${emitStandardOp(desc.steps[0], v)} end`,
            `${indent}${a},${b},${c}=${fmtBiasExpr(`${ins}[5]`, bi.d)},${fmtBiasExpr(`${ins}[6]`, bi.e)},${fmtBiasExpr(`${ins}[7]`, bi.f)}`,
            `${indent}do ${emitStandardOp(desc.steps[1], v)} end`,
        ];
        return lines.join('\n');
    }

    const lines = [
        `${indent}local ${a},${b},${c}=${fmtBiasExpr(`${ins}[2]`, bi.a)},${fmtBiasExpr(`${ins}[3]`, bi.b)},${fmtBiasExpr(`${ins}[4]`, bi.c)}`,
        `${indent}${emitStandardOp(desc.baseOp, v)}`,
    ];
    return lines.join('\n');
}

/**
 * Membangun binary-search dispatch tree O(log N) untuk semua virtual opcode aktif.
 */
function emitDispatchTree(vops, reverseOpcodeMap, v, depth = 0) {
    const indent = '  '.repeat(depth);
    if (vops.length === 1) {
        const vop = vops[0];
        return emitLeafHandler(vop, reverseOpcodeMap.get(vop), v, indent);
    }

    const midIdx = Math.floor(vops.length / 2);
    const pivot = vops[midIdx - 1];
    const left = vops.slice(0, midIdx);
    const right = vops.slice(midIdx);

    return [
        `${indent}if ${v.op}<=${pivot} then`,
        emitDispatchTree(left, reverseOpcodeMap, v, depth + 1),
        `${indent}else`,
        emitDispatchTree(right, reverseOpcodeMap, v, depth + 1),
        `${indent}end`,
    ].join('\n');
}

function emitAntiHookGuard(antiHook, v) {
    if (!antiHook || !antiHook.enabled) return [];
    const {
        pcallFn, xpcallFn, dbgVar, findFn, errorFn, typeFn,
        byte, char, concat, select, tostring, tonumber, env,
    } = v;
    const { probeA, probeB, errToken } = antiHook;

    return [
        `  local ${pcallFn}=pcall`,
        `  local ${xpcallFn}=xpcall`,
        `  local ${dbgVar}=debug`,
        `  local ${findFn}=string.find`,
        `  do`,
        `    if ${typeFn}(${pcallFn})~="function" or ${env}.pcall~=${pcallFn} or ${env}.error~=${errorFn} then ${errorFn}("VM",0) end`,
        `    local _o1,_v1,_v2=${pcallFn}(function() return ${probeA},${probeB} end)`,
        `    if not _o1 or _v1~=${probeA} or _v2~=${probeB} then ${errorFn}("VM",0) end`,
        `    local _o2,_em=${pcallFn}(${errorFn},"${errToken}",0)`,
        `    if _o2 or ${typeFn}(_em)~="string" or not ${findFn}(_em,"${errToken}",1,true) then ${errorFn}("VM",0) end`,
        `    if ${xpcallFn} then`,
        `      if ${env}.xpcall~=${xpcallFn} then ${errorFn}("VM",0) end`,
        `      local _hc=false`,
        `      local _o3,_r3=${xpcallFn}(function() ${errorFn}("${errToken}",0) end,function(_e) _hc=true return _e end)`,
        `      if _o3 or not _hc or ${typeFn}(_r3)~="string" or not ${findFn}(_r3,"${errToken}",1,true) then ${errorFn}("VM",0) end`,
        `    end`,
        `    if ${dbgVar} then`,
        `      if ${dbgVar}.gethook then`,
        `        local _hk=${dbgVar}.gethook()`,
        `        if _hk~=nil then ${errorFn}("VM",0) end`,
        `      end`,
        `      local _prb=function() end`,
        `      local _cl={${pcallFn},${errorFn},${byte},${char},${concat},${select},${typeFn},${tostring},${tonumber},${findFn}}`,
        `      if ${xpcallFn} then _cl[#_cl+1]=${xpcallFn} end`,
        `      if ${dbgVar}.info then`,
        `        local _po,_ps=${pcallFn}(${dbgVar}.info,_prb,"s")`,
        `        if not _po or _ps=="[C]" then ${errorFn}("VM",0) end`,
        `        local _do,_ds=${pcallFn}(${dbgVar}.info,${dbgVar}.info,"s")`,
        `        if not _do or _ds~="[C]" then ${errorFn}("VM",0) end`,
        `        for _i=1,#_cl do local _ko,_ks=${pcallFn}(${dbgVar}.info,_cl[_i],"s") if not _ko or _ks~="[C]" then ${errorFn}("VM",0) end end`,
        `      elseif ${dbgVar}.getinfo then`,
        `        local _po,_pi=${pcallFn}(${dbgVar}.getinfo,_prb,"S")`,
        `        if not _po or not _pi or _pi.what~="Lua" then ${errorFn}("VM",0) end`,
        `        local _do,_di=${pcallFn}(${dbgVar}.getinfo,${dbgVar}.getinfo,"S")`,
        `        if not _do or not _di or (_di.what~="C" and _di.what~="J") then ${errorFn}("VM",0) end`,
        `        if ${dbgVar}.gethook then local _ho,_hi=${pcallFn}(${dbgVar}.getinfo,${dbgVar}.gethook,"S") if not _ho or not _hi or (_hi.what~="C" and _hi.what~="J") then ${errorFn}("VM",0) end end`,
        `        for _i=1,#_cl do local _ko,_ki=${pcallFn}(${dbgVar}.getinfo,_cl[_i],"S") if not _ko or not _ki or (_ki.what~="C" and _ki.what~="J") then ${errorFn}("VM",0) end end`,
        `      end`,
        `    end`,
        `  end`,
    ];
}

/**
 * Meng-generate script Luau standalone lengkap dengan embedded VM dari ProtectedBundle.
 * @param {object} bundle - Hasil dari `protect(...)` (Tahap 4)
 * @param {object} [options]
 * @param {boolean} [options.minify=true] - Acak nama variabel internal & padatkan output
 * @param {string} [options.watermark] - Komentar header opsional
 */
export function emitLuauVM(bundle, options = {}) {
    const minify = options.minify !== undefined ? options.minify : true;
    const watermark = options.watermark !== undefined
        ? options.watermark
        : '-- Protected by Larpfuscator Luau VM';

    const rng = new SeededRng((bundle.seed ^ 0x517cc1b7) >>> 0);
    const ng = new NameGen(rng, minify);
    const serialized = serializeBundle(bundle);
    const { profile } = bundle;
    const { constantCipher, antiTamper, antiHook, activeVirtualOps, reverseOpcodeMap } = profile;

    // Daftar simbol variabel internal VM
    const v = {
        bxor: ng.get('_bxor'),
        unpack: ng.get('_unpack'),
        select: ng.get('_select'),
        pack: ng.get('_pack'),
        floor: ng.get('_floor'),
        byte: ng.get('_byte'),
        char: ng.get('_char'),
        concat: ng.get('_concat'),
        typeFn: ng.get('_type'),
        getmt: ng.get('_getmt'),
        nextFn: ng.get('_next'),
        tostring: ng.get('_tostring'),
        tonumber: ng.get('_tonumber'),
        errorFn: ng.get('_error'),
        pcallFn: ng.get('_pcall'),
        xpcallFn: ng.get('_xpcall'),
        dbgVar: ng.get('_dbg'),
        findFn: ng.get('_find'),
        env: ng.get('_env'),
        payload: ng.get('_payload'),
        alphabet: ng.get('_alpha'),
        key: ng.get('_key'),
        numMask: ng.get('_nmask'),
        superTbl: ng.get('_supers'),
        bytes: ng.get('_bytes'),
        outLen: ng.get('_len'),
        pos: ng.get('_pos'),
        readByte: ng.get('_rb'),
        readVarint: ng.get('_rv'),
        readSigned: ng.get('_rs'),
        readDouble: ng.get('_rd'),
        readProto: ng.get('_rp'),
        wrapProto: ng.get('_wrap'),
        rootProto: ng.get('_root'),
        R: ng.get('_R'),
        K: ng.get('_K'),
        pc: ng.get('_pc'),
        top: ng.get('_top'),
        ins: ng.get('_ins'),
        op: ng.get('_op'),
        upvals: ng.get('_upv'),
        openUpvals: ng.get('_ouv'),
        protos: ng.get('_sub'),
        vargs: ng.get('_va'),
        vcount: ng.get('_vn'),
        closeUpvals: ng.get('_cl'),
        getOpenUpval: ng.get('_gu'),
        a: ng.get('_a'),
        b: ng.get('_b'),
        c: ng.get('_c'),
    };

    // Tabel lookup virtual opcode super-operator agar deserializer tahu mana yang punya 6 operand
    const superEntries = [];
    for (const vop of activeVirtualOps) {
        if (reverseOpcodeMap.get(vop).kind === 'super') {
            superEntries.push(`[${vop}]=1`);
        }
    }

    const encryptStrings = Boolean(bundle.options.encryptStrings);
    const stringReadCode = encryptStrings
        ? [
            `local _sl=${v.readVarint}()`,
            `local _st=(${constantCipher.keySeed}+_pid*31+(_ci-1)*17)%256`,
            `local _ch={}`,
            `for _j=1,_sl do _st=(_st*${constantCipher.keyMul}+${constantCipher.keyAdd})%256 _ch[_j]=${v.char}(${v.bxor}(${v.readByte}(),_st)) end`,
            `_ks[_ci]=${v.concat}(_ch)`,
        ].join(' ')
        : [
            `local _sl=${v.readVarint}()`,
            `local _ch={}`,
            `for _j=1,_sl do _ch[_j]=${v.char}(${v.readByte}()) end`,
            `_ks[_ci]=${v.concat}(_ch)`,
        ].join(' ');

    const integrityBlock = antiTamper.enabled
        ? [
            `if _m1~=${serialized.magic[0]} or _m2~=${serialized.magic[1]} then ${v.errorFn}("VM",0) end`,
            `local _chk=${antiTamper.integritySalt}%1048573`,
            `for _i=${v.pos},${v.outLen} do _chk=(_chk*33+${v.bytes}[_i]+17)%1048573 end`,
            `if _chk~=_ec then ${v.errorFn}("VM",0) end`,
        ].join('\n')
        : '';

    const antiHookLines = emitAntiHookGuard(antiHook, v);
    const useSplitPayload = Boolean(bundle.options.splitPayload);
    const payloadDeclLines = useSplitPayload
        ? emitSplitStringDecl(v.payload, serialized.encodedPayload, rng, v.concat, ng, 14, 32)
        : [`  local ${v.payload}="${serialized.encodedPayload}"`];
    const alphabetDeclLines = useSplitPayload
        ? emitSplitStringDecl(v.alphabet, serialized.alphabet, rng, v.concat, ng, 8, 16)
        : [`  local ${v.alphabet}="${serialized.alphabet}"`];

    const dispatchTree = emitDispatchTree(activeVirtualOps, reverseOpcodeMap, v, 3);

    const lines = [
        watermark ? watermark : null,
        `return (function(...)`,
        `  local ${v.floor}=math.floor`,
        `  local _toint=math.tointeger`,
        `  local ${v.byte}=string.byte`,
        `  local ${v.char}=string.char`,
        `  local ${v.concat}=table.concat`,
        `  local ${v.unpack}=table.unpack or unpack`,
        `  local ${v.select}=select`,
        `  local ${v.typeFn}=type`,
        `  local ${v.getmt}=getmetatable`,
        `  local ${v.nextFn}=next`,
        `  local ${v.tostring}=tostring`,
        `  local ${v.tonumber}=tonumber`,
        `  local ${v.errorFn}=error`,
        `  local ${v.env}=(getfenv and getfenv()) or _ENV or _G`,
        ...antiHookLines,
        `  local ${v.bxor}=(bit32 and bit32.bxor) or function(_x,_y)`,
        `    local _r,_p=0,1`,
        `    while _x>0 or _y>0 do`,
        `      local _rx,_ry=_x%2,_y%2`,
        `      if _rx~=_ry then _r=_r+_p end`,
        `      _x=(_x-_rx)/2`,
        `      _y=(_y-_ry)/2`,
        `      _p=_p*2`,
        `    end`,
        `    return _r`,
        `  end`,
        `  local function ${v.pack}(...) return ${v.select}("#",...),{...} end`,
        ...payloadDeclLines,
        ...alphabetDeclLines,
        `  local ${v.key}={${antiTamper.bytecodeKey.join(',')}}`,
        `  local ${v.numMask}={${constantCipher.numberMask.join(',')}}`,
        `  local ${v.superTbl}={${superEntries.join(',')}}`,
        // Base64 decode dengan alfabet acak
        `  local _bm={}`,
        `  for _i=1,64 do _bm[${v.byte}(${v.alphabet},_i)]=_i-1 end`,
        `  local ${v.bytes}={}`,
        `  local ${v.outLen}=0`,
        `  for _i=1,#${v.payload},4 do`,
        `    local _c0=_bm[${v.byte}(${v.payload},_i)]`,
        `    local _c1=_bm[${v.byte}(${v.payload},_i+1)]`,
        `    local _r2=${v.byte}(${v.payload},_i+2)`,
        `    local _r3=${v.byte}(${v.payload},_i+3)`,
        `    local _c2=(_r2==61) and 0 or _bm[_r2]`,
        `    local _c3=(_r3==61) and 0 or _bm[_r3]`,
        `    local _tr=((_c0*64+_c1)*64+_c2)*64+_c3`,
        `    ${v.outLen}=${v.outLen}+1`,
        `    ${v.bytes}[${v.outLen}]=${v.floor}(_tr/65536)%256`,
        `    if _r2~=61 then ${v.outLen}=${v.outLen}+1 ${v.bytes}[${v.outLen}]=${v.floor}(_tr/256)%256 end`,
        `    if _r3~=61 then ${v.outLen}=${v.outLen}+1 ${v.bytes}[${v.outLen}]=_tr%256 end`,
        `  end`,
        // Outer stream decryption
        `  local _ks=${v.key}[1]`,
        `  for _i=1,${v.outLen} do`,
        `    local _i0=_i-1`,
        `    local _kv=${v.bxor}(${v.key}[(_i0%16)+1],_ks)`,
        `    ${v.bytes}[_i]=${v.bxor}(${v.bytes}[_i],_kv)`,
        `    _ks=(_ks*29+${v.key}[((_i0+3)%16)+1]+7)%256`,
        `  end`,
        // Binary reader helpers
        `  local ${v.pos}=1`,
        `  local function ${v.readByte}() local _b=${v.bytes}[${v.pos}] ${v.pos}=${v.pos}+1 return _b end`,
        `  local function ${v.readVarint}()`,
        `    local _res,_mul=0,1`,
        `    while true do`,
        `      local _b=${v.readByte}()`,
        `      _res=_res+(_b%128)*_mul`,
        `      if _b<128 then return _res end`,
        `      _mul=_mul*128`,
        `    end`,
        `  end`,
        `  local function ${v.readSigned}()`,
        `    local _z=${v.readVarint}()`,
        `    if _z%2==0 then return _z/2 else return -((_z+1)/2) end`,
        `  end`,
        `  local function ${v.readDouble}()`,
        `    local _b1=${v.bxor}(${v.readByte}(),${v.numMask}[1])`,
        `    local _b2=${v.bxor}(${v.readByte}(),${v.numMask}[2])`,
        `    local _b3=${v.bxor}(${v.readByte}(),${v.numMask}[3])`,
        `    local _b4=${v.bxor}(${v.readByte}(),${v.numMask}[4])`,
        `    local _b5=${v.bxor}(${v.readByte}(),${v.numMask}[5])`,
        `    local _b6=${v.bxor}(${v.readByte}(),${v.numMask}[6])`,
        `    local _b7=${v.bxor}(${v.readByte}(),${v.numMask}[7])`,
        `    local _b8=${v.bxor}(${v.readByte}(),${v.numMask}[8])`,
        `    local _sg=(_b8>=128) and -1 or 1`,
        `    local _ex=(_b8%128)*16+${v.floor}(_b7/16)`,
        `    local _mn=((((((_b7%16)*256.0+_b6)*256.0+_b5)*256.0+_b4)*256.0+_b3)*256.0+_b2)*256.0+_b1`,
        `    if _ex==0 then`,
        `      if _mn==0 then if _sg==1 then return 0 else return -0.0 end end`,
        `      return _sg*(_mn*(2^-52))*(2^-1022)`,
        `    elseif _ex==2047 then`,
        `      if _mn==0 then return _sg*(1/0) end`,
        `      return 0/0`,
        `    end`,
        `    local _val=_sg*(1+_mn*(2^-52))*(2^(_ex-1023))`,
        `    return (_toint and _toint(_val)) or _val`,
        `  end`,
        // Header + Anti-Tamper verification
        `  local _m1,_m2=${v.readByte}(),${v.readByte}()`,
        `  local _ec=${v.readVarint}()`,
        integrityBlock,
        // Proto Deserializer
        `  local function ${v.readProto}()`,
        `    local _pid=${v.readVarint}()`,
        `    local _np=${v.readVarint}()`,
        `    local _va=${v.readByte}()==1`,
        `    local _ms=${v.readVarint}()`,
        `    local _kn=${v.readVarint}()`,
        `    local _ks={}`,
        `    for _ci=1,_kn do`,
        `      local _tg=${v.readByte}()`,
        `      if _tg==${serialized.constTags.nil} then _ks[_ci]=nil`,
        `      elseif _tg==${serialized.constTags.boolean} then _ks[_ci]=(${v.readByte}()~=0)`,
        `      elseif _tg==${serialized.constTags.number} then _ks[_ci]=${v.readDouble}()`,
        `      elseif _tg==${serialized.constTags.string} then ${stringReadCode}`,
        `      end`,
        `    end`,
        `    local _cn=${v.readVarint}()`,
        `    local _cd={}`,
        `    for _ii=1,_cn do`,
        `      local _vo=${v.readByte}()`,
        `      local _ia=${v.readSigned}()`,
        `      local _ib=${v.readSigned}()`,
        `      local _ic=${v.readSigned}()`,
        `      if ${v.superTbl}[_vo] then`,
        `        _cd[_ii]={_vo,_ia,_ib,_ic,${v.readSigned}(),${v.readSigned}(),${v.readSigned}()}`,
        `      else`,
        `        _cd[_ii]={_vo,_ia,_ib,_ic}`,
        `      end`,
        `    end`,
        `    local _un=${v.readVarint}()`,
        `    local _ud={}`,
        `    for _ui=1,_un do _ud[_ui]={${v.readByte}(),${v.readVarint}()} end`,
        `    local _pn=${v.readVarint}()`,
        `    local _ps={}`,
        `    for _pi=1,_pn do _ps[_pi]=${v.readProto}() end`,
        `    return {_pid,_np,_va,_ms,_ks,_cd,_ud,_ps}`,
        `  end`,
        // VM Closure Wrapper & Execution Loop
        `  local function ${v.wrapProto}(_pr,${v.upvals})`,
        `    local _np,_isv,_ms,${v.K},_cd,${v.protos}=_pr[2],_pr[3],_pr[4],_pr[5],_pr[6],_pr[8]`,
        `    return function(...)`,
        `      local ${v.R}={}`,
        `      local ${v.openUpvals}={}`,
        `      local _an,_av=${v.pack}(...)`,
        `      for _i=1,_np do ${v.R}[_i-1]=_av[_i] end`,
        `      local ${v.vargs}`,
        `      local ${v.vcount}=0`,
        `      if _isv then`,
        `        ${v.vargs}={}`,
        `        if _an>_np then`,
        `          ${v.vcount}=_an-_np`,
        `          for _i=1,${v.vcount} do ${v.vargs}[_i]=_av[_np+_i] end`,
        `        end`,
        `      end`,
        `      local function ${v.getOpenUpval}(_rg)`,
        `        local _u=${v.openUpvals}[_rg]`,
        `        if not _u then _u={${v.R},_rg,nil} ${v.openUpvals}[_rg]=_u end`,
        `        return _u`,
        `      end`,
        `      local function ${v.closeUpvals}(_fr)`,
        `        for _rg,_u in ${v.nextFn},${v.openUpvals} do`,
        `          if _rg>=_fr then _u[3]=_u[1][_u[2]] _u[1]=nil ${v.openUpvals}[_rg]=nil end`,
        `        end`,
        `      end`,
        `      local ${v.pc}=1`,
        `      local ${v.top}=_ms-1`,
        `      local _clen=#_cd`,
        `      while ${v.pc}<=_clen do`,
        `        local ${v.ins}=_cd[${v.pc}]`,
        `        ${v.pc}=${v.pc}+1`,
        `        local ${v.op}=${v.ins}[1]`,
        dispatchTree,
        `      end`,
        `    end`,
        `  end`,
        `  local ${v.rootProto}=${v.readProto}()`,
        `  return ${v.wrapProto}(${v.rootProto},{})(...)`,
        `end)(...)`,
    ].filter((l) => l !== null && l !== '');

    let code = lines.join('\n');
    if (minify) {
        // Padatkan spasi dan newline tanpa merusak watermark atau token keyword
        const bodyLines = watermark ? lines.slice(1) : lines;
        const compacted = bodyLines
            .map((l) => l.trim())
            .filter(Boolean)
            .join(' ');
        code = watermark ? `${watermark}\n${compacted}` : compacted;
    }

    return {
        code,
        serialized,
    };
}
