// ir.js - Port of Obfuscator.Bytecode.IR (Instruction, Constant, Chunk,
// BasicBlock, enums) from the original C# obfuscator.

import { Rng } from './rng.js';

// ---------------------------------------------------------------------------
// Enums (Bytecode/IR/Enums.cs)
// ---------------------------------------------------------------------------

export const OpCode = {
    OpMove: 0,
    OpLoadK: 1,
    OpLoadBool: 2,
    OpLoadNil: 3,
    OpGetUpValue: 4,
    OpGetGlobal: 5,
    OpGetTable: 6,
    OpSetGlobal: 7,
    OpSetUpValue: 8,
    OpSetTable: 9,
    OpNewTable: 10,
    OpSelf: 11,
    OpAdd: 12,
    OpSub: 13,
    OpMul: 14,
    OpDiv: 15,
    OpMod: 16,
    OpPow: 17,
    OpUnm: 18,
    OpNot: 19,
    OpLen: 20,
    OpConcat: 21,
    OpJump: 22,
    OpEq: 23,
    OpLt: 24,
    OpLe: 25,
    OpTest: 26,
    OpTestSet: 27,
    OpCall: 28,
    OpTailCall: 29,
    OpReturn: 30,
    OpForLoop: 31,
    OpForPrep: 32,
    OpTForLoop: 33,
    OpSetList: 34,
    OpClose: 35,
    OpClosure: 36,
    OpVarArg: 37,

    None: 38,
    Custom: 39,

    OpGetStack: 40,
    OpNewStack: 41,

    OpLoadJump: 42,
    OpDynamicJump: 43,
};

export const OpCodeNames = Object.fromEntries(Object.entries(OpCode).map(([k, v]) => [v, k]));

export const ConstantType = {
    Nil: 0,
    Boolean: 1,
    Number: 2,
    String: 3,
    FastString: 4,

    Int16: 5,
    Int32: 6,
};

export const InstructionType = {
    ABC: 0,
    ABx: 1,
    AsBx: 2,
    AsBxC: 3,
    Data: 4,
    Closure: 5,
    Compressed: 6,
};

export const InstructionConstantType = {
    NK: 0b000000,
    RA: 0b001000,
    RB: 0b010000,
    RC: 0b100000,
};

// OpCode -> InstructionType mapping (Deserializer.InstructionMappings).
export const InstructionMappings = new Map([
    [OpCode.OpMove, InstructionType.ABC],
    [OpCode.OpLoadK, InstructionType.ABx],
    [OpCode.OpLoadBool, InstructionType.ABC],
    [OpCode.OpLoadNil, InstructionType.ABC],
    [OpCode.OpGetUpValue, InstructionType.ABC],
    [OpCode.OpGetGlobal, InstructionType.ABx],
    [OpCode.OpGetTable, InstructionType.ABC],
    [OpCode.OpSetGlobal, InstructionType.ABx],
    [OpCode.OpSetUpValue, InstructionType.ABC],
    [OpCode.OpSetTable, InstructionType.ABC],
    [OpCode.OpNewTable, InstructionType.ABC],
    [OpCode.OpSelf, InstructionType.ABC],
    [OpCode.OpAdd, InstructionType.ABC],
    [OpCode.OpSub, InstructionType.ABC],
    [OpCode.OpMul, InstructionType.ABC],
    [OpCode.OpDiv, InstructionType.ABC],
    [OpCode.OpMod, InstructionType.ABC],
    [OpCode.OpPow, InstructionType.ABC],
    [OpCode.OpUnm, InstructionType.ABC],
    [OpCode.OpNot, InstructionType.ABC],
    [OpCode.OpLen, InstructionType.ABC],
    [OpCode.OpConcat, InstructionType.ABC],
    [OpCode.OpJump, InstructionType.AsBx],
    [OpCode.OpEq, InstructionType.ABC],
    [OpCode.OpLt, InstructionType.ABC],
    [OpCode.OpLe, InstructionType.ABC],
    [OpCode.OpTest, InstructionType.ABC],
    [OpCode.OpTestSet, InstructionType.ABC],
    [OpCode.OpCall, InstructionType.ABC],
    [OpCode.OpTailCall, InstructionType.ABC],
    [OpCode.OpReturn, InstructionType.ABC],
    [OpCode.OpForLoop, InstructionType.AsBx],
    [OpCode.OpForPrep, InstructionType.AsBx],
    [OpCode.OpTForLoop, InstructionType.ABC],
    [OpCode.OpSetList, InstructionType.ABC],
    [OpCode.OpClose, InstructionType.ABC],
    [OpCode.OpClosure, InstructionType.ABx],
    [OpCode.OpVarArg, InstructionType.ABC],
]);

// ---------------------------------------------------------------------------
// CustomInstructionData (Obfuscator/CustomInstructionData.cs)
// ---------------------------------------------------------------------------

export class CustomInstructionData {
    constructor() {
        this.opCode = null;      // VOpCode
        this.writtenOpCode = null;
        this.mutated = false;
        this.serialize = true;
    }
}

// ---------------------------------------------------------------------------
// Constant (Bytecode/IR/Constant.cs)
// ---------------------------------------------------------------------------

export class Constant {
    constructor(type, data) {
        this.isConstant = true;
        this.backReferences = [];
        this.type = type !== undefined ? type : ConstantType.Nil;
        this.data = data !== undefined ? data : null;
    }
}

// ---------------------------------------------------------------------------
// Instruction (Bytecode/IR/Instruction.cs)
// ---------------------------------------------------------------------------

export class Instruction {
    constructor(chunkOrInstruction, opCode, ...references) {
        this.isInstruction = true;

        if (chunkOrInstruction instanceof Instruction) {
            // Copy constructor
            const src = chunkOrInstruction;
            this.opCode = src.opCode;
            this.instructionType = src.instructionType;
            this.constantType = src.constantType;

            this.references = src.references.slice();
            this.backReferences = src.backReferences.slice();

            this.chunk = src.chunk;

            this.a = src.a;
            this.b = src.b;
            this.c = src.c;
            this.d = src.d;

            this.data = src.data;
            this.line = src.line;

            this.isConstantA = src.isConstantA;
            this.isConstantB = src.isConstantB;
            this.isConstantC = src.isConstantC;

            this.customData = src.customData;
            this.requiresCustomData = src.requiresCustomData;

            this.isJump = src.isJump;
            this.jumpTo = src.jumpTo;

            this.ignoreInstruction = src.ignoreInstruction;
            this.writtenVIndex = src.writtenVIndex;
            this.writtenA = src.writtenA;
            this.writtenB = src.writtenB;
            this.writtenC = src.writtenC;
            this.registerHandler = src.registerHandler;
            this.customInstructionData = src.customInstructionData;
            return;
        }

        const chunk = chunkOrInstruction;
        this.opCode = opCode;

        const type = InstructionMappings.get(opCode);
        this.instructionType = type !== undefined ? type : InstructionType.ABC;

        this.constantType = InstructionConstantType.NK;

        this.references = [null, null, null, null, null];
        this.backReferences = [];

        this.chunk = chunk;

        this.a = 0;
        this.b = 0;
        this.c = 0;
        this.d = 0;

        this.pc = 0;
        this.data = 0;
        this.line = 0;

        this.isConstantA = false;
        this.isConstantB = false;
        this.isConstantC = false;

        this.requiresCustomData = false;
        this.customData = null;

        this.block = null;

        this.isJump = false;
        this.jumpTo = null;

        this.ignoreInstruction = false;

        this.writtenVIndex = null;

        this.writtenA = null;
        this.writtenB = null;
        this.writtenC = null;

        this.registerHandler = null;

        this.customInstructionData = new CustomInstructionData();

        for (let i = 0; i < references.length; i++) {
            const reference = references[i];
            this.references[i] = reference;
            if (reference && reference.isInstruction) {
                reference.backReferences.push(this);
            }
        }
    }

    // Port of Instruction.UpdateRegisters - recomputes PC and operand encodings
    // from the References list.
    updateRegisters() {
        if (this.instructionType === InstructionType.Data) return;

        this.pc = this.chunk.instructionMap.get(this);

        const refs = this.references;

        switch (this.opCode) {
            case OpCode.OpLoadK:
            case OpCode.OpGetGlobal:
            case OpCode.OpSetGlobal: {
                this.isConstantB = true;
                this.b = this.chunk.constantMap.get(refs[0]);
                break;
            }

            case OpCode.OpJump:
            case OpCode.OpForLoop:
            case OpCode.OpLoadJump:
            case OpCode.OpForPrep: {
                this.b = this.chunk.instructionMap.get(refs[0]);
                break;
            }

            case OpCode.OpClosure: {
                this.b = this.chunk.chunkMap.get(refs[0]);
                break;
            }

            case OpCode.OpGetTable:
            case OpCode.OpSetTable:
            case OpCode.OpAdd:
            case OpCode.OpSub:
            case OpCode.OpMul:
            case OpCode.OpDiv:
            case OpCode.OpMod:
            case OpCode.OpPow:
            case OpCode.OpEq:
            case OpCode.OpLt:
            case OpCode.OpLe:
            case OpCode.OpSelf: {
                if (refs[0] instanceof Constant) { this.isConstantB = true; this.b = this.chunk.constantMap.get(refs[0]); }
                else { this.isConstantB = false; }
                if (refs[1] instanceof Constant) { this.isConstantC = true; this.c = this.chunk.constantMap.get(refs[1]); }
                else { this.isConstantC = false; }
                break;
            }

            case OpCode.Custom: {
                if (refs[0] instanceof Constant) { this.isConstantA = true; this.a = this.chunk.constantMap.get(refs[0]); }
                else { this.isConstantA = false; }
                if (refs[1] instanceof Constant) { this.isConstantB = true; this.b = this.chunk.constantMap.get(refs[1]); }
                else { this.isConstantB = false; }
                if (refs[2] instanceof Constant) { this.isConstantC = true; this.c = this.chunk.constantMap.get(refs[2]); }
                else { this.isConstantC = false; }

                if (refs[0] instanceof Instruction) { this.a = this.chunk.instructionMap.get(refs[0]); }
                if (refs[1] instanceof Instruction) { this.b = this.chunk.instructionMap.get(refs[1]); }
                if (refs[2] instanceof Instruction) { this.c = this.chunk.instructionMap.get(refs[2]); }
                break;
            }
        }
    }

    // Port of Instruction.SetupReferences (used when building chunks from
    // deserialized-style data; our frontend compiler sets references directly).
    setupReferences() {
        switch (this.opCode) {
            case OpCode.OpLoadK:
            case OpCode.OpGetGlobal:
            case OpCode.OpSetGlobal: {
                const reference = this.chunk.constants[this.b];
                this.references[0] = reference;
                if (reference) reference.backReferences.push(this);
                break;
            }

            case OpCode.OpJump:
            case OpCode.OpForLoop:
            case OpCode.OpForPrep: {
                const reference = this.chunk.instructionMap.get(this) + this.b + 1;
                const target = this.chunk.instructions[reference];
                this.references[0] = target;
                if (target) target.backReferences.push(this);
                break;
            }

            case OpCode.OpClosure: {
                this.references[0] = this.chunk.chunks[this.b];
                break;
            }

            case OpCode.OpEq:
            case OpCode.OpLt:
            case OpCode.OpLe: {
                if (this.b > 255) { this.isConstantB = true; const c = this.chunk.constants[this.b -= 256]; this.references[0] = c; if (c) c.backReferences.push(this); }
                if (this.c > 255) { this.isConstantC = true; const c = this.chunk.constants[this.c -= 256]; this.references[1] = c; if (c) c.backReferences.push(this); }

                const idx = this.chunk.instructionMap.get(this);
                const target = this.chunk.instructions[idx + this.chunk.instructions[idx + 1].b + 1 + 1];
                this.references[2] = target;
                if (target) target.backReferences.push(this);
                break;
            }

            case OpCode.OpTest:
            case OpCode.OpTestSet:
            case OpCode.OpTForLoop: {
                const idx = this.chunk.instructionMap.get(this);
                const target = this.chunk.instructions[idx + this.chunk.instructions[idx + 1].b + 1 + 1];
                this.references[2] = target;
                if (target) target.backReferences.push(this);
                break;
            }

            case OpCode.OpGetTable:
            case OpCode.OpSetTable:
            case OpCode.OpAdd:
            case OpCode.OpSub:
            case OpCode.OpMul:
            case OpCode.OpDiv:
            case OpCode.OpMod:
            case OpCode.OpPow:
            case OpCode.OpSelf: {
                if (this.b > 255) { this.isConstantB = true; const c = this.chunk.constants[this.b -= 256]; this.references[0] = c; if (c) c.backReferences.push(this); }
                if (this.c > 255) { this.isConstantC = true; const c = this.chunk.constants[this.c -= 256]; this.references[1] = c; if (c) c.backReferences.push(this); }
                break;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Chunk (Bytecode/IR/Chunk.cs)
// ---------------------------------------------------------------------------

export class Chunk {
    constructor(name = '') {
        this.name = name;

        this.parameterCount = 0;
        this.varArgFlag = 0;
        this.stackSize = 0;

        this.line = 0;
        this.lastLine = 0;

        this.currentOffset = 0;
        this.currentParameterOffset = 0;

        this.upValueCount = 0;
        this.upValues = [];

        this.instructions = [];
        this.instructionMap = new Map();

        this.constants = [];
        this.constantMap = new Map();

        this.chunks = [];
        this.chunkMap = new Map();

        this.xorKey = new Rng().nextInt(0, 256);
    }

    updateMappings() {
        this.instructionMap.clear();
        this.constantMap.clear();
        this.chunkMap.clear();

        for (let i = 0; i < this.instructions.length; i++) this.instructionMap.set(this.instructions[i], i);
        for (let i = 0; i < this.constants.length; i++) this.constantMap.set(this.constants[i], i);
        for (let i = 0; i < this.chunks.length; i++) this.chunkMap.set(this.chunks[i], i);
    }

    // Convenience: append an instruction and keep the map updated lazily.
    emit(instruction) {
        this.instructions.push(instruction);
        return instruction;
    }
}

// ---------------------------------------------------------------------------
// BasicBlock (Bytecode/IR/BasicBlock.cs)
// ---------------------------------------------------------------------------

const BlockTerminators = new Set([
    OpCode.OpEq,
    OpCode.OpLt,
    OpCode.OpLe,
    OpCode.OpTest,
    OpCode.OpTestSet,
    OpCode.OpJump,
    OpCode.OpForLoop,
    OpCode.OpForPrep,
    OpCode.OpTForLoop,
    OpCode.OpReturn,
]);

export class BasicBlock {
    constructor() {
        this.instructions = [];
        this.references = [];
        this.backReferences = [];
    }

    // Port of BasicBlock.GenerateBasicBlocks (whole-chunk variant).
    generateBasicBlocks(chunk) {
        const basicBlocks = [];
        let instructionPoint = 0;

        let block = null;

        const blockMap = new Map();

        while (instructionPoint < chunk.instructions.length) {
            const instruction = chunk.instructions[instructionPoint];

            if (instruction.backReferences.length > 0)
                block = null;

            if (block === null) {
                block = new BasicBlock();
                basicBlocks.push(block);
            }

            block.instructions.push(instruction);
            blockMap.set(instructionPoint, block);

            if (BlockTerminators.has(instruction.opCode)) {
                block = null;
            }

            if (instruction.isJump)
                block = null;

            instructionPoint++;
        }

        if (basicBlocks.length > 0) {
            basicBlocks[0].backReferences.push(new BasicBlock());
        }

        for (const blk of basicBlocks) {
            if (blk.instructions.length === 0) continue;

            const instruction = blk.instructions[blk.instructions.length - 1];
            const pc = chunk.instructionMap.get(instruction);

            switch (instruction.opCode) {
                case OpCode.OpForPrep:
                case OpCode.OpForLoop: {
                    const next = blockMap.get(pc + 1);
                    if (next !== undefined) blk.references.push(next);
                    const target = instruction.references[0];
                    const targetBlock = target !== undefined && target !== null ? blockMap.get(chunk.instructionMap.get(target)) : undefined;
                    if (targetBlock !== undefined) blk.references.push(targetBlock);
                    break;
                }

                case OpCode.OpJump: {
                    const target = instruction.references[0];
                    const targetBlock = target ? blockMap.get(chunk.instructionMap.get(target)) : undefined;
                    if (targetBlock !== undefined) blk.references.push(targetBlock);
                    break;
                }

                case OpCode.OpEq:
                case OpCode.OpLt:
                case OpCode.OpLe:
                case OpCode.OpTest:
                case OpCode.OpTestSet:
                case OpCode.OpTForLoop: {
                    const next = blockMap.get(pc + 1);
                    if (next !== undefined) blk.references.push(next);
                    const target = instruction.references[2];
                    const targetBlock = target ? blockMap.get(chunk.instructionMap.get(target)) : undefined;
                    if (targetBlock !== undefined) blk.references.push(targetBlock);
                    break;
                }

                case OpCode.OpReturn: {
                    break;
                }

                default: {
                    const next = blockMap.get(pc + 1);
                    if (next !== undefined) blk.references.push(next);
                    break;
                }
            }

            for (const reference of blk.references)
                reference.backReferences.push(blk);
        }

        return basicBlocks;
    }

    // Port of BasicBlock.GenerateBasicBlocksFromInstructions (bounded variant
    // used by the security passes; tolerant of out-of-range references).
    generateBasicBlocksFromInstructions(chunk, instructions) {
        const basicBlocks = [];
        let instructionPoint = 0;

        let block = null;

        const blockMap = new Map();

        while (instructionPoint < instructions.length) {
            const instruction = instructions[instructionPoint];

            if (instruction.backReferences.length > 0)
                block = null;

            if (block === null) {
                block = new BasicBlock();
                basicBlocks.push(block);
            }

            block.instructions.push(instruction);
            blockMap.set(instructionPoint, block);

            if (BlockTerminators.has(instruction.opCode)) {
                block = null;
            }

            if (instruction.isJump)
                block = null;

            instructionPoint++;
        }

        for (const blk of basicBlocks) {
            if (blk.instructions.length === 0) continue;

            const instruction = blk.instructions[blk.instructions.length - 1];
            const pc = chunk.instructionMap.get(instruction);

            const tryAdd = (targetInstruction) => {
                if (!targetInstruction) return;
                const targetPc = chunk.instructionMap.get(targetInstruction);
                if (targetPc === undefined) return;
                const targetBlock = blockMap.get(targetPc);
                if (targetBlock !== undefined) blk.references.push(targetBlock);
            };

            switch (instruction.opCode) {
                case OpCode.OpForPrep:
                case OpCode.OpForLoop: {
                    if (pc !== undefined && blockMap.get(pc + 1) !== undefined) blk.references.push(blockMap.get(pc + 1));
                    tryAdd(instruction.references[0]);
                    break;
                }

                case OpCode.OpJump: {
                    tryAdd(instruction.references[0]);
                    break;
                }

                case OpCode.OpEq:
                case OpCode.OpLt:
                case OpCode.OpLe:
                case OpCode.OpTest:
                case OpCode.OpTestSet:
                case OpCode.OpTForLoop: {
                    if (pc !== undefined && blockMap.get(pc + 1) !== undefined) blk.references.push(blockMap.get(pc + 1));
                    tryAdd(instruction.references[2]);
                    break;
                }

                case OpCode.OpReturn: {
                    break;
                }

                default: {
                    if (pc !== undefined && blockMap.get(pc + 1) !== undefined) blk.references.push(blockMap.get(pc + 1));
                    break;
                }
            }

            for (const reference of blk.references)
                reference.backReferences.push(blk);
        }

        return basicBlocks;
    }
}