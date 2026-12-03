// obfuscator.js - Port of Obfuscator.cs: the top-level pipeline.
//
//   Lua source -> luaparse (AST) -> luac (Lua 5.1 bytecode)
//              -> deserialize (IR) -> macros / security passes
//              -> control-flow shuffle -> super operators
//              -> ScriptBuilder emits the obfuscated Lua script.

import { compile } from './luac.js';
import { deserialize } from './deserializer.js';
import { OpCode, BasicBlock, Instruction } from './ir.js';
import { createAllVirtuals } from './opcodes.js';
import { ObfuscationContext } from './context.js';
import { BytecodeSecurity } from './security.js';
import { SuperOperators } from './superoperators.js';
import { ScriptBuilder } from './scriptbuilder.js';
import { shuffle, getExtraStrings, extraStringsState } from './utils.js';
import { seedRng } from './rng.js';

const MACROS = new Set(['PSU_GETSTACK']);

export class Obfuscator {
    constructor(settings = {}) {
        this.settings = settings;
    }

    // settings: {
    //   seed, disableSuperOperators, maximumSecurityEnabled,
    //   controlFlowObfuscation, constantEncryption, encryptAllStrings,
    //   disableAllMacros, enhancedOutput, enhancedConstantEncryption,
    //   compressedOutput, premiumFormat, antiEQHook, fakeConstants,
    //   byteCodeMode, debugMode
    // }
    obfuscateString(source, options = {}) {
        const seed = options.seed !== undefined ? options.seed
            : (this.settings.seed !== undefined ? this.settings.seed : Date.now() % 2147483647);
        seedRng(seed);

        const settings = {
            disableSuperOperators: this.settings.disableSuperOperators || false,
            maximumSecurityEnabled: this.settings.maximumSecurityEnabled || false,
            controlFlowObfuscation: this.settings.controlFlowObfuscation !== undefined ? this.settings.controlFlowObfuscation : true,
            constantEncryption: this.settings.constantEncryption !== undefined ? this.settings.constantEncryption : false,
            encryptAllStrings: this.settings.encryptAllStrings || false,
            disableAllMacros: this.settings.disableAllMacros || false,
            enhancedOutput: this.settings.enhancedOutput || false,
            enhancedConstantEncryption: this.settings.enhancedConstantEncryption || false,
            compressedOutput: this.settings.compressedOutput !== undefined ? this.settings.compressedOutput : true,
            premiumFormat: this.settings.premiumFormat || false,
            antiEQHook: this.settings.antiEQHook || false,
            fakeConstants: this.settings.fakeConstants !== undefined ? this.settings.fakeConstants : 2000,
            byteCodeMode: this.settings.byteCodeMode || 'Default',
            debugMode: this.settings.debugMode || false,
        };

        // Optional extra-strings header (Larpfuscator-style fake constants).
        if (settings.fakeConstants > 0) {
            getExtraStrings(source);
            const header = buildFakeConstantsHeader(settings.fakeConstants);
            source = header + source;
        } else {
            extraStringsState.strings = [];
        }

        // Compile to Lua 5.1 bytecode and deserialize to IR.
        const chunkBuffer = compile(source, options.chunkName || '@larpfuscator');
        const headChunk = deserialize(chunkBuffer);

        const ctx = new ObfuscationContext(settings);

        const additionalVirtuals = [];

        if (!settings.disableAllMacros) {
            new BytecodeSecurity(headChunk, settings, ctx, additionalVirtuals).doChunks();
        }

        if (!settings.disableAllMacros) {
            luaMacros(headChunk, additionalVirtuals);
        }

        if (settings.controlFlowObfuscation) {
            shuffleControlFlow(headChunk);
        }

        // Virtual opcodes: every standard variant that is actually used. Like
        // the C# IsUsed, this also assigns each instruction its virtual and
        // fills ctx.instructionMapping (first virtual per opcode wins).
        const virtuals = [];
        for (const virtual of createAllVirtuals()) {
            if (isUsed(headChunk, virtual, ctx)) virtuals.push(virtual);
        }
        for (const virtual of additionalVirtuals) virtuals.push(virtual);

        if (!settings.disableSuperOperators) {
            new SuperOperators().doChunk(headChunk, virtuals);
        }

        shuffle(virtuals);
        for (let i = 0; i < virtuals.length; i++) virtuals[i].vIndex = i;

        const builder = new ScriptBuilder(headChunk, ctx, virtuals);
        return builder.buildScript();
    }
}

export function obfuscateString(source, settings = {}) {
    return new Obfuscator(settings).obfuscateString(source, settings);
}

// ---------------------------------------------------------------------------
// IsUsed (Obfuscator.cs): matches a virtual against every instruction, records
// the first virtual per opcode in ctx.instructionMapping, and ASSIGNS the
// virtual to the instruction (last match wins, mirroring the C# code which
// replaces CustomInstructionData wholesale).
// ---------------------------------------------------------------------------

function isUsed(chunk, virtual, ctx) {
    let result = false;

    for (const instruction of chunk.instructions) {
        let matched = false;
        try {
            matched = virtual.isInstruction(instruction);
        } catch (_e) { /* handler may reference missing state */ }

        if (matched) {
            if (!ctx.instructionMapping.has(instruction.opCode)) {
                ctx.instructionMapping.set(instruction.opCode, virtual);
            }
            // C#: Instruction.CustomInstructionData = new { OpCode = Virtual }
            instruction.customInstructionData.opCode = virtual;
            instruction.customInstructionData.mutated = false;
            result = true;
        }
    }

    for (const subChunk of chunk.chunks) {
        if (isUsed(subChunk, virtual, ctx)) result = true;
    }

    return result;
}

// ---------------------------------------------------------------------------
// LuaMacros (Generation/LuaMacros.cs): PSU_GETSTACK() -> OpGetStack.
// ---------------------------------------------------------------------------

function luaMacros(headChunk, virtuals) {
    doLuaMacrosChunk(headChunk);
}

function doLuaMacrosChunk(chunk) {
    for (const subChunk of chunk.chunks) doLuaMacrosChunk(subChunk);

    let instructionPoint = 0;

    while (instructionPoint < chunk.instructions.length) {
        const instruction = chunk.instructions[instructionPoint];

        if (instruction.opCode === OpCode.OpGetGlobal
            && instruction.references[0]
            && MACROS.has(instruction.references[0].data)) {
            const a = instruction.a;

            if (instructionPoint + 1 < chunk.instructions.length
                && chunk.instructions[instructionPoint + 1].opCode === OpCode.OpCall
                && chunk.instructions[instructionPoint + 1].a === instruction.a) {
                if (instruction.references[0].data === 'PSU_GETSTACK') {
                    const next = chunk.instructions[instructionPoint + 1];
                    next.opCode = OpCode.None;
                    chunk.instructions.splice(instructionPoint + 1, 1);

                    instruction.opCode = OpCode.OpGetStack;
                    instruction.a = a;

                    break;
                }
            }
        }

        instructionPoint++;
    }

    chunk.updateMappings();
}

// ---------------------------------------------------------------------------
// ShuffleControlFlow (Obfuscator.cs): reorders basic blocks.
// ---------------------------------------------------------------------------

function shuffleControlFlow(chunk) {
    for (const subChunk of chunk.chunks) shuffleControlFlow(subChunk);

    const basicBlocks = new BasicBlock().generateBasicBlocks(chunk);
    const entryPoint = chunk.instructions[0];

    const blockMap = new Map();

    shuffle(basicBlocks);

    let instructionPoint = 0;

    for (const block of basicBlocks) {
        for (const instruction of block.instructions) {
            blockMap.set(instructionPoint, block);
            instructionPoint++;
        }
    }

    for (const block of basicBlocks) {
        if (block.instructions.length === 0) continue;

        const instruction = block.instructions[block.instructions.length - 1];

        switch (instruction.opCode) {
            case OpCode.OpForPrep:
            case OpCode.OpForLoop:
                block.instructions.push(new Instruction(chunk, OpCode.OpJump, block.references[0].instructions[0]));
                break;

            case OpCode.OpEq:
            case OpCode.OpLt:
            case OpCode.OpLe:
            case OpCode.OpTest:
            case OpCode.OpTestSet:
            case OpCode.OpTForLoop:
                block.instructions.push(new Instruction(chunk, OpCode.OpJump, block.references[0].instructions[0]));
                break;

            case OpCode.OpReturn:
            case OpCode.OpJump:
                break;

            default:
                block.instructions.push(new Instruction(chunk, OpCode.OpJump, block.references[0].instructions[0]));
                break;
        }
    }

    chunk.instructions.length = 0;
    chunk.instructions.push(new Instruction(chunk, OpCode.OpJump, entryPoint));

    for (const block of basicBlocks) {
        for (const instruction of block.instructions) {
            chunk.instructions.push(instruction);
        }
    }

    chunk.updateMappings();
}

// ---------------------------------------------------------------------------
// Fake-constants header (Larpfuscator-style). The original C# pipeline inserts
// `local numberoffakes = ...` noise before the user code; we keep it minimal.
// ---------------------------------------------------------------------------

function buildFakeConstantsHeader(count) {
    let out = '-- obfuscated with larpfuscator (js port)\n';
    out += `local numberoffakes = ${count};\n`;
    return out;
}