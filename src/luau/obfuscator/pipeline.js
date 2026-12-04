// src/luau/obfuscator/pipeline.js
// Tahap 4: Orchestrator Pipeline Proteksi VM & Obfuscation Passes.

import { compile } from '../compiler/index.js';
import { SeededRng } from './prng.js';
import { runStringSplitPass } from './stringsplit.js';
import { runControlFlowPass } from './controlflow.js';
import { runConstantsPass } from './constants.js';
import { runSuperOperatorsPass } from './superoperators.js';
import { runPolymorphismPass } from './polymorph.js';

export const DEFAULT_PROTECTION_OPTIONS = Object.freeze({
    seed: null,                  // null -> seed acak otomatis
    splitStrings: true,          // pecah konstanta string panjang ke potongan + CONCAT
    stringSplitMinLength: 5,
    stringSplitMinParts: 2,
    stringSplitMaxParts: 4,
    splitPayload: true,          // pecah & acak payload Base64 + alfabet di VM emitter
    controlFlow: true,           // CFG basic-block shuffling + entry trampoline
    deadBlocks: true,            // injeksi decoy / dead blocks
    maxDeadBlocks: 4,
    opaquePredicates: true,      // opaque predicates menuju dead blocks
    fakeConstants: 8,            // jumlah maks fake constants per proto
    shuffleConstants: true,      // acak urutan constant pool
    encryptStrings: true,        // rolling XOR stream cipher untuk string constants
    superOperators: true,        // fusi pasangan instruksi menjadi super-opcode
    maxSuperOperators: 12,
    minSuperOpFrequency: 2,
    randomizeOpcodes: true,      // acak nomor virtual opcode (1..254)
    encodeOperands: true,        // per-opcode operand bias encoding
    stripUnusedOpcodes: true,    // hanya sertakan handler opcode yang terpakai di VM
    antiTamper: true,            // cek integritas magic + checksum payload
    antiHook: true,              // proteksi VM anti-hook untuk pcall / xpcall / debug / builtins
});

function cloneProto(proto) {
    return {
        id: proto.id,
        name: proto.name,
        numParams: proto.numParams,
        isVararg: proto.isVararg,
        maxStackSize: proto.maxStackSize,
        code: proto.code.map((ins) => ({ ...ins })),
        constants: proto.constants.map((c) => ({ ...c })),
        protos: proto.protos.map(cloneProto),
        upvalues: proto.upvalues.map((u) => ({ ...u })),
    };
}

function countInstructions(proto) {
    let total = proto.code.length;
    for (const sub of proto.protos) {
        total += countInstructions(sub);
    }
    return total;
}

/**
 * Menjalankan seluruh pass proteksi VM pada Proto (atau source Luau).
 * @param {string | object} input - Kode sumber Luau atau root Proto dari Tahap 3
 * @param {Partial<typeof DEFAULT_PROTECTION_OPTIONS>} [userOptions]
 */
export function protect(input, userOptions = {}) {
    const rawProto = typeof input === 'string' ? compile(input) : input;
    const options = { ...DEFAULT_PROTECTION_OPTIONS, ...userOptions };
    const seed = options.seed !== null && options.seed !== undefined
        ? (options.seed >>> 0)
        : ((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);

    const rng = new SeededRng(seed);
    const proto = cloneProto(rawProto);

    const stats = {
        originalInstructions: countInstructions(proto),
        protectedInstructions: 0,
        stringsSplit: 0,
        blocksShuffled: 0,
        fakeConstantsAdded: 0,
        encryptedStrings: 0,
        superOpCount: 0,
        activeVirtualOpCount: 0,
    };

    // Pass 0: String Constant Splitting (pecah string panjang sebelum CFG & enkripsi)
    if (options.splitStrings) {
        runStringSplitPass(proto, rng, options, stats);
    }

    // Pass 1: Control-Flow Obfuscation (Basic blocks, dead blocks, opaque predicates, shuffle)
    if (options.controlFlow) {
        runControlFlowPass(proto, rng, options, stats);
    }

    // Pass 2: Constant Pool Obfuscation (Fake constants, shuffle, rolling string encryption)
    const constantCipher = runConstantsPass(proto, rng, options, stats);

    // Pass 3: Super-Operators (Instruction pair fusion)
    const superOperators = options.superOperators
        ? runSuperOperatorsPass(proto, rng, options, stats)
        : [];

    // Pass 4: Opcode Polymorphism (Virtual opcode randomization + per-opcode operand biases)
    const poly = runPolymorphismPass(proto, superOperators, rng, options);

    stats.protectedInstructions = countInstructions(proto);
    stats.activeVirtualOpCount = poly.activeVirtualOps.length;

    // Metadata anti-tamper & checksum kunci untuk Tahap 5 (VM Emitter)
    const antiTamper = options.antiTamper
        ? {
            enabled: true,
            integritySalt: rng.int(1000, 999999),
            bytecodeKey: rng.bytes(16),
        }
        : {
            enabled: false,
            integritySalt: 0,
            bytecodeKey: rng.bytes(16),
        };

    // Metadata anti-hook untuk Tahap 5 (token probe unik per build)
    const antiHook = {
        enabled: Boolean(options.antiHook),
        probeA: rng.int(10000, 99999),
        probeB: rng.int(10000, 99999),
        errToken: `H${rng.int(100000, 999999)}`,
    };

    return {
        seed,
        options,
        proto,
        profile: {
            opcodeMap: poly.opcodeMap,
            reverseOpcodeMap: poly.reverseOpcodeMap,
            operandBiases: poly.operandBiases,
            activeVirtualOps: poly.activeVirtualOps,
            constantCipher,
            superOperators,
            antiTamper,
            antiHook,
        },
        stats,
    };
}
