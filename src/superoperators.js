// superoperators.js - Port of Obfuscator/Generation/SuperOperators.cs:
// merges runs of consecutive straight-line instructions into one SuperOperator
// virtual whose handler inlines all of them.

import { OpCode } from './ir.js';
import { VOpSuperOperator } from './opcodes.js';
import { MaximumSuperOperators, MaximumSuperOperatorLength } from './context.js';

export class SuperOperators {
    constructor() {
        this.ignoredInstructions = new Map();
    }

    processInstructions(chunk, virtuals, instructionPoint = 0) {
        if (virtuals.length > MaximumSuperOperators) return;

        const virtual = new VOpSuperOperator();
        virtuals.push(virtual);

        while (instructionPoint < (chunk.instructions.length - 1)) {
            const instruction = chunk.instructions[instructionPoint];

            if (this.ignoredInstructions.has(instruction)) {
                if (virtual.instructions.length < 5) {
                    const idx = virtuals.indexOf(virtual);
                    if (idx >= 0) virtuals.splice(idx, 1);
                }

                while ((instructionPoint + 1) < chunk.instructions.length) {
                    instructionPoint++;
                    if (!this.ignoredInstructions.has(chunk.instructions[instructionPoint])) break;
                }

                if ((instructionPoint + 2) < chunk.instructions.length) {
                    this.processInstructions(chunk, virtuals, instructionPoint + 1);
                }

                break;
            }

            virtual.instructions.push(instruction);
            virtual.virtuals.push(instruction.customInstructionData.opCode);
            instructionPoint++;

            if (instructionPoint >= (chunk.instructions.length - 1)) break;

            if (virtual.instructions.length >= MaximumSuperOperatorLength) {
                this.processInstructions(chunk, virtuals, instructionPoint);
                break;
            }
        }
    }

    optimizeInstructions(chunk, virtuals) {
        this.ignoredInstructions = new Map();

        let instructionPoint = 0;

        while (instructionPoint < (chunk.instructions.length - 1)) {
            const instruction = chunk.instructions[instructionPoint];

            switch (instruction.opCode) {
                case OpCode.OpClosure:
                case OpCode.OpEq:
                case OpCode.OpLt:
                case OpCode.OpLe:
                case OpCode.OpTest:
                case OpCode.OpTestSet:
                case OpCode.OpTForLoop:
                case OpCode.OpSetList:
                    this.ignoredInstructions.set(instruction, true);
                    break;

                case OpCode.OpLoadBool:
                    if (instruction.c !== 0) this.ignoredInstructions.set(instruction, true);
                    break;

                case OpCode.OpForLoop:
                case OpCode.OpForPrep:
                case OpCode.OpJump:
                    this.ignoredInstructions.set(instruction, true);
                    if (instruction.references[0]) this.ignoredInstructions.set(instruction.references[0], true);
                    break;

                case OpCode.OpDynamicJump:
                    this.ignoredInstructions.set(instruction, true);
                    break;

                case OpCode.Custom:
                    this.ignoredInstructions.set(instruction, true);
                    break;
            }

            if (instruction.backReferences.length > 0) this.ignoredInstructions.set(instruction, true);
            if (instruction.ignoreInstruction) this.ignoredInstructions.set(instruction, true);

            instructionPoint++;
        }

        this.processInstructions(chunk, virtuals);
    }

    doChunk(chunk, virtuals) {
        for (const subChunk of chunk.chunks) this.doChunk(subChunk, virtuals);

        this.optimizeInstructions(chunk, virtuals);
    }
}