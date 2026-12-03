// security.js - Ports of the bytecode security passes:
//   Obfuscator/Security/BytecodeSecurity.cs
//   Obfuscator/Security/Bytecode/RegisterMutation.cs
//   Obfuscator/Security/Bytecode/TestSpam.cs
//   Obfuscator/Security/Bytecode/IMutateCFlow.cs
// These rewrite the IR in place, adding custom (OpCustom) virtual opcodes.

import {
    OpCode, InstructionType,
    Instruction, BasicBlock,
} from './ir.js';
import { VOpCustom } from './opcodes.js';
import { rng } from './rng.js';
import { shuffle, random, voidInstruction, integerToString } from './utils.js';

// ---------------------------------------------------------------------------
// BytecodeSecurity: scans for PSU_MAX_SECURITY_START()/END() globals and wraps
// the enclosed instruction range in RegisterMutation + TestSpam.
// ---------------------------------------------------------------------------

const ByteCodeSecurityMacros = new Set(['PSU_MAX_SECURITY_START', 'PSU_MAX_SECURITY_END']);

export class BytecodeSecurity {
    constructor(headChunk, settings, ctx, additionalVirtuals) {
        this.headChunk = headChunk;
        this.settings = settings;
        this.ctx = ctx;
        this.virtuals = additionalVirtuals;
    }

    doChunk(chunk) {
        for (const subChunk of chunk.chunks) this.doChunk(subChunk);

        let bytecodeSecurity = false;
        let begin = null;

        let instructionPoint = 0;

        while (instructionPoint < chunk.instructions.length) {
            const instruction = chunk.instructions[instructionPoint];
            if (instruction.opCode === OpCode.OpGetGlobal && ByteCodeSecurityMacros.has(instruction.references[0] && instruction.references[0].data)) {
                const a = instruction.a;

                if (instructionPoint + 1 < chunk.instructions.length
                    && chunk.instructions[instructionPoint + 1].opCode === OpCode.OpCall
                    && chunk.instructions[instructionPoint + 1].a === instruction.a) {
                    const global = instruction.references[0].data;

                    voidInstruction(chunk.instructions[instructionPoint + 1]);
                    voidInstruction(instruction);

                    if (global === 'PSU_MAX_SECURITY_START' && !bytecodeSecurity) {
                        begin = chunk.instructions[instructionPoint + 2];
                        bytecodeSecurity = true;
                    } else if (global === 'PSU_MAX_SECURITY_END' && bytecodeSecurity) {
                        chunk.updateMappings();

                        if (begin === instruction) {
                            begin = null;
                            bytecodeSecurity = false;
                            instructionPoint++;
                            continue;
                        }

                        const curInstruction = chunk.instructions[instructionPoint];

                        const start = chunk.instructionMap.get(begin);
                        const end = chunk.instructionMap.get(curInstruction) + 1;
                        const instructionList = chunk.instructions.slice(start, end);

                        new RegisterMutation(this.ctx, chunk, instructionList, this.virtuals, start, end).doInstructions();

                        const start2 = chunk.instructionMap.get(begin);
                        const end2 = chunk.instructionMap.get(curInstruction) + 1;
                        const instructionList2 = chunk.instructions.slice(start2, end2);

                        new TestSpam(this.ctx, chunk, instructionList2, this.virtuals, start2, end2).doInstructions();
                    }
                }
            }
            instructionPoint++;
        }

        chunk.instructions.unshift(new Instruction(chunk, OpCode.None));
        chunk.updateMappings();
    }

    doChunks() { this.doChunk(this.headChunk); }
}

// ---------------------------------------------------------------------------
// RegisterMutation: hides every non-terminator, reference-free instruction
// behind a custom opcode that XOR-decrypts its operands at VM runtime.
// ---------------------------------------------------------------------------

export class RegisterMutation {
    constructor(ctx, chunk, instructions, virtuals, start, end) {
        this.ctx = ctx;
        this.chunk = chunk;
        this.instructions = instructions;
        this.virtuals = virtuals;
        this.start = start;
        this.end = end;
    }

    doInstructions() {
        const basicBlocks = generateBasicBlocksFromInstructions(this.chunk, this.instructions);

        const enum_ = rng.nextInt(0, 256);

        const a = rng.nextInt(0, 256);
        const b = rng.nextInt(0, 256);
        const c = rng.nextInt(0, 256);

        const equationKeys = [...this.ctx.numberEquations.keys()];
        const nA = random(equationKeys);
        const nB = random(equationKeys);
        const nC = random(equationKeys);

        const iA = rng.nextInt(0, 2);
        const iB = rng.nextInt(0, 2);
        const iC = rng.nextInt(0, 2);

        const virtual = new VOpCustom();
        this.virtuals.push(virtual);

        for (const block of basicBlocks) {
            const instructionList = block.instructions.slice();

            for (const instruction of instructionList) {
                let references = false;
                for (const reference of instruction.references) { if (reference !== null && reference !== undefined) { references = true; } }
                if (references) continue;

                if (instruction.isConstantA) continue;
                if (instruction.isConstantB) continue;
                if (instruction.isConstantC) continue;

                if (instruction.ignoreInstruction) continue;

                if (instruction === block.instructions[0]) continue;

                if (instruction.registerHandler !== null) continue;

                if (rng.nextInt(1, 5) !== 0) continue;

                instruction.ignoreInstruction = true;

                const rInstruction = new Instruction(this.chunk, OpCode.Custom);
                rInstruction.ignoreInstruction = true;
                rInstruction.customInstructionData.opCode = virtual;
                rInstruction.references[1] = instruction;
                rInstruction.requiresCustomData = true;
                rInstruction.instructionType = InstructionType.ABx;

                block.instructions.splice(1, 0, rInstruction);

                const capturedInstruction = instruction;
                const capturedRInstruction = rInstruction;

                rInstruction.registerHandler = () => {
                    capturedRInstruction.b = this.chunk.instructionMap.get(capturedInstruction);

                    const noOpVirtual = this.ctx.instructionMapping ? this.ctx.instructionMapping.get(OpCode.None) : null;

                    capturedRInstruction.requiresCustomData = true;

                    capturedRInstruction.customData = [
                        (capturedInstruction.customInstructionData.opCode.vIndex) ^ enum_,
                        (iA === 0) ? (capturedInstruction.a ^ a) : Math.trunc(this.ctx.numberEquations.get(nA).computeExpression(capturedInstruction.a)),
                        (iB === 0) ? (capturedInstruction.b ^ b) : Math.trunc(this.ctx.numberEquations.get(nB).computeExpression(capturedInstruction.b)),
                        (iC === 0) ? (capturedInstruction.c ^ c) : Math.trunc(this.ctx.numberEquations.get(nC).computeExpression(capturedInstruction.c)),
                    ];

                    virtual.obfuscated = `

                    local oInstruction = Instructions[Instruction[OP_B]];
                    local D = Instruction[OP_D];

                    ${shuffle([
                        `oInstruction[OP_ENUM] = BitXOR(D[${integerToString(1, 2)}], ${integerToString(enum_, 2)});`,
                        `oInstruction[OP_A] = ${iA === 0 ? `BitXOR(D[${integerToString(2, 2)}], ${integerToString(a, 2)});` : `CalculateVM(${nA}, D[${integerToString(2, 2)}])`}`,
                        `oInstruction[OP_B] = ${iB === 0 ? `BitXOR(D[${integerToString(3, 2)}], ${integerToString(b, 2)});` : `CalculateVM(${nB}, D[${integerToString(3, 2)}])`}`,
                        `oInstruction[OP_C] = ${iC === 0 ? `BitXOR(D[${integerToString(4, 2)}], ${integerToString(c, 2)});` : `CalculateVM(${nC}, D[${integerToString(4, 2)}])`}`,
                    ]).join('\n')}

                    Instruction[OP_ENUM] = (${integerToString(0)});

                    `;

                    capturedRInstruction.instructionType = InstructionType.ABx;

                    return capturedRInstruction;
                };

                const capturedTarget = instruction;
                capturedTarget.registerHandler = () => {
                    capturedTarget.writtenVIndex = 0;
                    capturedTarget.a = 0;
                    capturedTarget.b = 0;
                    capturedTarget.c = 0;
                    return capturedTarget;
                };
            }
        }

        const before = this.chunk.instructions.slice(0, this.start);
        const after = this.chunk.instructions.slice(this.end);

        this.chunk.instructions.length = 0;

        for (const instruction of before) this.chunk.instructions.push(instruction);

        for (const block of basicBlocks) {
            for (const instruction of block.instructions) {
                this.chunk.instructions.push(instruction);
            }
        }

        for (const instruction of after) this.chunk.instructions.push(instruction);

        this.chunk.updateMappings();

        const blocksLast = basicBlocks[basicBlocks.length - 1];
        this.end = this.chunk.instructionMap.get(blocksLast.instructions[blocksLast.instructions.length - 1]);
        const list = this.chunk.instructions.slice(this.start, this.end);

        new IMutateCFlow(this.ctx, this.chunk, list, this.virtuals, this.start, this.end).doInstructions();
    }
}

// ---------------------------------------------------------------------------
// TestSpam: pads comparison blocks with extra jump chains.
// ---------------------------------------------------------------------------

export class TestSpam {
    constructor(ctx, chunk, instructions, virtuals, start, end) {
        this.ctx = ctx;
        this.chunk = chunk;
        this.instructions = instructions;
        this.virtuals = virtuals;
        this.start = start;
        this.end = end;
    }

    doInstructions() {
        const basicBlocks = generateBasicBlocksFromInstructions(this.chunk, this.instructions);
        const additions = [];

        for (const block of basicBlocks) {
            const last = block.instructions[block.instructions.length - 1];

            switch (last.opCode) {
                case OpCode.OpEq:
                case OpCode.OpTest:
                case OpCode.OpLe:
                case OpCode.OpLt: {
                    let previousTrue = last;
                    let previousFalse = last;

                    const t = last.jumpTo;
                    const f = last.references[2];

                    for (let i = 0; i < rng.nextInt(5, 10); i++) {
                        const isTrue = new Instruction(previousTrue);
                        const isFalse = new Instruction(previousFalse);

                        previousTrue.jumpTo = isTrue;
                        previousTrue.isJump = true;
                        additions.push(isTrue);
                        previousTrue = isTrue;

                        isTrue.isJump = true;
                        isTrue.jumpTo = t;
                        isTrue.references[2] = isTrue;

                        previousFalse.references[2] = isFalse;
                        additions.push(isFalse);
                        previousFalse = isFalse;

                        isFalse.isJump = true;
                        isFalse.jumpTo = isFalse;
                        isFalse.references[2] = f;
                    }

                    const jumpTrue = new Instruction(this.chunk, OpCode.OpJump, t);
                    previousTrue.jumpTo = jumpTrue;
                    previousTrue.isJump = true;
                    additions.push(jumpTrue);

                    const jumpFalse = new Instruction(this.chunk, OpCode.OpJump, f);
                    previousFalse.references[2] = jumpFalse;
                    additions.push(jumpFalse);

                    for (let i = 0; i < rng.nextInt(5, 10); i++) {
                        const nextJumpTrue = new Instruction(this.chunk, OpCode.OpJump, t);
                        const nextJumpFalse = new Instruction(this.chunk, OpCode.OpJump, f);

                        jumpTrue.references[0] = nextJumpTrue;
                        jumpFalse.references[0] = nextJumpFalse;

                        jumpTrue = nextJumpTrue;
                        jumpFalse = nextJumpFalse;

                        additions.push(jumpTrue);
                        additions.push(jumpFalse);
                    }

                    break;
                }
            }
        }

        const allowedBlocks = [];
        for (const block of basicBlocks) {
            const last = block.instructions[block.instructions.length - 1];
            switch (last.opCode) {
                case OpCode.OpEq:
                case OpCode.OpLt:
                case OpCode.OpLe:
                case OpCode.OpTest:
                case OpCode.OpTestSet:
                case OpCode.OpReturn:
                case OpCode.OpJump:
                case OpCode.OpForLoop:
                case OpCode.OpForPrep:
                case OpCode.OpTForLoop:
                    allowedBlocks.push(block);
                    break;
            }
        }

        shuffle(additions);

        for (const addition of additions) {
            const block = random(allowedBlocks);
            block.instructions.push(addition);
        }

        const before = this.chunk.instructions.slice(0, this.start);
        const after = this.chunk.instructions.slice(this.end);

        this.chunk.instructions.length = 0;

        for (const instruction of before) this.chunk.instructions.push(instruction);

        for (const block of basicBlocks) {
            for (const instruction of block.instructions) {
                this.chunk.instructions.push(instruction);
            }
        }

        for (const instruction of after) this.chunk.instructions.push(instruction);

        this.chunk.updateMappings();
    }
}

// ---------------------------------------------------------------------------
// IMutateCFlow: hides instructions behind VMKey-gated custom opcodes.
// ---------------------------------------------------------------------------

export class IMutateCFlow {
    constructor(ctx, chunk, instructions, virtuals, start, end) {
        this.ctx = ctx;
        this.chunk = chunk;
        this.instructions = instructions;
        this.virtuals = virtuals;
        this.start = start;
        this.end = end;
    }

    doInstructions() {
        const setVMKey = new VOpCustom();
        setVMKey.obfuscated = "VMKey = Instruction[OP_A];";
        this.virtuals.push(setVMKey);

        const virtual = new VOpCustom();
        this.virtuals.push(virtual);

        const basicBlocks = generateBasicBlocksFromInstructions(this.chunk, this.instructions);

        const processedBlocks = [];

        for (const block of basicBlocks) {
            if (block.references.length > 0) {
                let cont = true;

                for (const reference of block.references) {
                    if (reference.backReferences.length !== 1) cont = false;
                }

                if (!cont) continue;

                const key = rng.nextInt(0, 256);

                const setter = new Instruction(this.chunk, OpCode.Custom);
                setter.a = key;
                setter.customInstructionData.opCode = setVMKey;
                block.instructions.splice(block.instructions.length - 1, 0, setter);

                for (const reference of block.references) {
                    const instructionList = reference.instructions.slice();

                    for (const instruction of instructionList) {
                        let references = false;
                        for (const iReference of instruction.references) { if (iReference !== null && iReference !== undefined) { references = true; } }
                        if (references) continue;

                        if (instruction.isConstantA) continue;
                        if (instruction.isConstantB) continue;
                        if (instruction.isConstantC) continue;

                        if (instruction.ignoreInstruction) continue;

                        if (instruction === reference.instructions[0]) continue;

                        if (instruction.registerHandler !== null) continue;

                        instruction.ignoreInstruction = true;

                        const rInstruction = new Instruction(this.chunk, OpCode.Custom);
                        rInstruction.ignoreInstruction = true;
                        rInstruction.customInstructionData.opCode = virtual;
                        rInstruction.references[1] = instruction;
                        rInstruction.instructionType = InstructionType.ABx;

                        reference.instructions.splice(1, 0, rInstruction);

                        const capturedInstruction = instruction;
                        const capturedR = rInstruction;

                        rInstruction.registerHandler = () => {
                            capturedR.b = this.chunk.instructionMap.get(capturedInstruction);

                            virtual.obfuscated = `local oInstruction = Instructions[Instruction[OP_B]]; oInstruction[OP_ENUM] = BitXOR(oInstruction[OP_ENUM], VMKey); Instruction[OP_ENUM] = (${integerToString(0)});`;

                            capturedR.instructionType = InstructionType.ABx;

                            return capturedR;
                        };

                        const capturedTarget = instruction;
                        capturedTarget.registerHandler = () => {
                            capturedTarget.writtenVIndex = capturedTarget.customInstructionData.opCode.vIndex ^ key;
                            return capturedTarget;
                        };
                    }
                }
            }
        }

        const before = this.chunk.instructions.slice(0, this.start);
        const after = this.chunk.instructions.slice(this.end);

        this.chunk.instructions.length = 0;

        for (const instruction of before) this.chunk.instructions.push(instruction);

        for (const block of processedBlocks.length ? processedBlocks : basicBlocks) {
            for (const instruction of block.instructions) {
                this.chunk.instructions.push(instruction);
            }
        }

        for (const instruction of after) this.chunk.instructions.push(instruction);

        this.chunk.updateMappings();
    }
}

// ---------------------------------------------------------------------------
// Shared helper: BasicBlock.GenerateBasicBlocksFromInstructions
// ---------------------------------------------------------------------------

const TERMINATORS = new Set([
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

function generateBasicBlocksFromInstructions(_chunk, instructions) {
    const basicBlocks = [];

    let block = null;

    for (const instruction of instructions) {
        if (block === null) {
            block = new BasicBlock();
            basicBlocks.push(block);
        }

        block.instructions.push(instruction);

        if (TERMINATORS.has(instruction.opCode)) {
            block = null;
        }

        if (instruction.isJump) {
            block = null;
        }
    }

    return basicBlocks;
}