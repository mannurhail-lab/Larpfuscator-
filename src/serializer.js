// serializer.js - Port of Bytecode/Serializer.cs: converts the IR chunk tree
// into the XOR-stream-encrypted custom bytecode format consumed by the
// generated VM's Deserialize() routine.
//
// Format (all integers little-endian, as BitConverter.GetBytes produces on
// any real host - C#'s Write() only reverses on big-endian machines; every
// byte is XOR'd with the running PrimaryXORKey; the key becomes the LAST
// raw byte written, mod 256):
//
//   chunk := instructions constants chunks   (order shuffled by ChunkSteps)
//   instructions := Int32 count, then per instruction:
//       WriteByte(InstructionData)   // type+1 | flags
//       fields in shuffled InstructionSteps order:
//           Enum: WriteByte(virtual opcode index)
//           A: Int16
//           B: Int16 (ABC) / Int32 (ABx/AsBx/AsBxC/Closure)
//           C: Int16 (ABC/AsBxC/Closure)
//       Closure: per upvalue [byte, Int16]
//       IsJump: Int32 absolute target index
//       RequiresCustomData: WriteByte(count) + Int32 values
//       Data instructions: single WriteByte(0)
//   constants := Int32 count, then per constant:
//       WriteByte(ConstantMapping[type])
//       Nil: nothing; Boolean: 1 byte; Number: 8-byte double; String: Int32
//       length + bytes (XOR-streamed; long non-URL strings written raw and
//       tagged as FastString)
//   chunks := Int32 count + recursive chunk data

import {
    ChunkStep, InstructionStep,
} from './context.js';
import {
    InstructionType, ConstantType,
} from './ir.js';
import { rng } from './rng.js';

// ---------------------------------------------------------------------------
// Byte stream writer with the C#-compatible XOR key stream.
// ---------------------------------------------------------------------------

class ByteWriter {
    constructor(key) {
        this.bytes = [];
        this.key = key;
    }

    writeByte(byte) {
        byte &= 0xff;
        const out = byte ^ this.key;
        this.key = byte % 256;
        this.bytes.push(out & 0xff);
    }

    writeRaw(bytes) {
        for (let i = 0; i < bytes.length; i++) this.writeByte(bytes[i]);
    }

    // BitConverter.GetBytes(int/short/double) on any real (little-endian) host
    // yields little-endian bytes, and C#'s Write() only reverses them on
    // big-endian hosts - so the stream is little-endian, matching the
    // generated gBits32/gBits16 readers (first byte = least significant).
    writeInt32(value) {
        this.writeRaw([
            value & 0xff,
            (value >>> 8) & 0xff,
            (value >>> 16) & 0xff,
            (value >>> 24) & 0xff,
        ]);
    }

    writeInt16(value) {
        this.writeRaw([
            value & 0xff,
            (value >>> 8) & 0xff,
        ]);
    }

    writeNumber(number) {
        const buf = Buffer.alloc(8);
        buf.writeDoubleLE(number, 0);
        this.writeRaw(Array.from(buf));
    }

    writeBool(value) {
        this.writeRaw([value ? 1 : 0]);
    }

    // WriteString: Int32 length (NOT including the NUL that luac appends...
    // actually the C# code writes the latin-1 byte count of the string, which
    // for the IR constants equals the raw length) + XOR-streamed bytes.
    writeString(str) {
        const bytes = latin1Bytes(str);
        this.writeInt32(bytes.length);
        this.writeRaw(bytes);
    }

    writeStringRaw(str) {
        const bytes = latin1Bytes(str);
        this.writeInt32(bytes.length);
        for (let i = 0; i < bytes.length; i++) this.bytes.push(bytes[i]);
    }
}

export function latin1Bytes(str) {
    // Encoding.GetEncoding(28591): maps code points <= 0xFF to single bytes;
    // others become '?'. Matches the original for typical identifier/string
    // content and keeps the stream self-consistent.
    const out = [];
    for (let i = 0; i < str.length; i++) {
        const cp = str.charCodeAt(i);
        out.push(cp <= 0xff ? cp : 0x3f);
    }
    return out;
}

// ---------------------------------------------------------------------------
// Serializer
// ---------------------------------------------------------------------------

export function serializeChunk(writer, chunk, ctx) {
    const steps = ctx.chunkSteps;

    // Pass 1 (mirrors SerializeLChunk's pre-loop): mutate instructions so the
    // serialized operands are final.
    for (const instruction of chunk.instructions) {
        if (!instruction.customInstructionData.serialize || instruction.instructionType === InstructionType.Data) continue;
        if (!instruction.customInstructionData.mutated) {
            const virtualOpcode = instruction.customInstructionData.opCode;
            if (virtualOpcode) virtualOpcode.mutate(instruction);
        }
        instruction.customInstructionData.mutated = true;
    }

    for (const step of steps) {
        switch (step) {
            case ChunkStep.StackSize:
                writer.writeInt16(chunk.stackSize);
                break;

            case ChunkStep.ParameterCount:
                writer.writeByte(chunk.parameterCount & 0xff);
                break;

            case ChunkStep.Instructions: {
                // ---- constants ----
                writer.writeInt32(chunk.constants.length);
                for (const constant of chunk.constants) {
                    let optimizeString = false;
                    if (constant.type === ConstantType.String) {
                        const str = constant.data;
                        if (str.length >= 100 && !str.includes('https://') && !str.includes('http://')) {
                            optimizeString = true;
                        }
                    }

                    const typeIndex = optimizeString ? ConstantType.FastString : constant.type;
                    writer.writeByte(ctx.constantMapping[typeIndex] & 0xff);

                    switch (constant.type) {
                        case ConstantType.Int32:
                            writer.writeInt32(toShort(constant.data + (1 << 16)));
                            break;
                        case ConstantType.Int16:
                            writer.writeInt16(toShort(constant.data + (1 << 8)));
                            break;
                        case ConstantType.Boolean:
                            writer.writeBool(constant.data);
                            break;
                        case ConstantType.Number:
                            writer.writeNumber(constant.data);
                            break;
                        case ConstantType.String:
                            if (optimizeString) writer.writeStringRaw(constant.data);
                            else writer.writeString(constant.data);
                            break;
                    }
                }

                // ---- instructions ----
                writer.writeInt32(chunk.instructions.length);
                for (const instruction of chunk.instructions) {
                    serializeInstruction(writer, chunk, instruction, ctx);
                }
                break;
            }

            case ChunkStep.Chunks:
                writer.writeInt32(chunk.chunks.length);
                for (const subChunk of chunk.chunks) serializeChunk(writer, subChunk, ctx);
                break;
        }
    }
}

function toShort(value) {
    return ((value << 16) >> 16); // C# (short) cast semantics
}

function serializeInstruction(writer, chunk, instruction, ctx) {
    if (!instruction.customInstructionData.serialize || instruction.instructionType === InstructionType.Data) {
        writer.writeByte(0);
        return;
    }

    let inst = instruction;

    if (!inst.customInstructionData.mutated) {
        const virtualOpcode = inst.customInstructionData.opCode;
        if (virtualOpcode) virtualOpcode.mutate(inst);
        inst.customInstructionData.mutated = true;
    }

    if (inst.registerHandler) inst = inst.registerHandler(inst);

    let instructionData = inst.instructionType + 1;

    if (!ctx.settings.constantEncryption) {
        instructionData |= inst.isConstantA ? 0b001000 : 0;
        instructionData |= inst.isConstantB ? 0b010000 : 0;
        instructionData |= inst.isConstantC ? 0b100000 : 0;
    }

    if (inst.requiresCustomData) instructionData |= 0b01000000;
    if (inst.isJump) instructionData |= 0b10000000;

    let opCode = inst.writtenVIndex !== null && inst.writtenVIndex !== undefined
        ? inst.writtenVIndex
        : (inst.customInstructionData.opCode ? inst.customInstructionData.opCode.vIndex : 0);

    const A = inst.writtenA !== null && inst.writtenA !== undefined ? inst.writtenA : inst.a;
    const B = inst.writtenB !== null && inst.writtenB !== undefined ? inst.writtenB : inst.b;
    const C = inst.writtenC !== null && inst.writtenC !== undefined ? inst.writtenC : inst.c;

    writer.writeByte(instructionData);

    for (const step of ctx.instructionSteps) {
        switch (step) {
            case InstructionStep.Enum:
                writer.writeByte(opCode & 0xff);
                break;

            case InstructionStep.A:
                if ([InstructionType.ABC, InstructionType.ABx, InstructionType.AsBx, InstructionType.AsBxC, InstructionType.Closure].includes(inst.instructionType)) {
                    writer.writeInt16(A);
                }
                break;

            case InstructionStep.B:
                switch (inst.instructionType) {
                    case InstructionType.ABC: writer.writeInt16(B); break;
                    case InstructionType.ABx:
                    case InstructionType.AsBx:
                    case InstructionType.AsBxC:
                    case InstructionType.Closure: writer.writeInt32(B); break;
                }
                break;

            case InstructionStep.C:
                switch (inst.instructionType) {
                    case InstructionType.ABC:
                    case InstructionType.AsBxC:
                    case InstructionType.Closure: writer.writeInt16(C); break;
                }
                break;
        }
    }

    if (inst.instructionType === InstructionType.Closure) {
        for (const upValue of inst.customData || []) {
            writer.writeByte(upValue[0] & 0xff);
            writer.writeInt16(upValue[1]);
        }
    }

    if (inst.isJump) {
        writer.writeInt32(chunk.instructionMap.get(inst.jumpTo));
    }

    if (inst.requiresCustomData) {
        const customData = inst.customData || [];
        writer.writeByte(customData.length & 0xff);
        for (const value of customData) writer.writeInt32(value);
    }
}

export function serialize(headChunk, ctx) {
    // Mirror Serialize(): shuffle constants, update mappings, mutate all
    // instructions, then write.
    shuffleConstants(headChunk);
    const writer = new ByteWriter(ctx.primaryXORKey);
    serializeChunk(writer, headChunk, ctx);
    return writer.bytes;
}

function shuffleConstants(chunk) {
    for (const sub of chunk.chunks) shuffleConstants(sub);
    // Chunk.Constants.Shuffle() uses the shared global RNG.
    for (let i = 0; i < chunk.constants.length; i++) {
        const j = rng.nextInt(i, chunk.constants.length);
        const tmp = chunk.constants[i];
        chunk.constants[i] = chunk.constants[j];
        chunk.constants[j] = tmp;
    }
    chunk.updateMappings();
    for (const instruction of chunk.instructions) instruction.updateRegisters();
}