// deserializer.js - Port of Bytecode/Deserializer.cs: reads a Lua 5.1 binary
// chunk (as produced by luac / our luac.js) into the IR Chunk tree, then runs
// the same post-processing steps as the original:
//   RemoveJumps -> EditClosure -> UpdateChunk -> FixJumps -> UpdateChunk

import {
    Chunk, Instruction, Constant,
    OpCode, ConstantType, InstructionType,
} from './ir.js';
import { voidInstruction } from './utils.js';
import { rng } from './rng.js';

// ---------------------------------------------------------------------------
// Binary reader (mirrors Deserializer.cs Read* helpers)
// ---------------------------------------------------------------------------

class Reader {
    constructor(buffer) {
        this.buffer = buffer;
        this.pos = 0;
        this.endian = false; // set from the header endianness byte (C# default)
        this.sizeSizeT = 4;
        this.sizeNumber = 8;
        this.expectingSetListData = false;
    }

    // C#: Read(Size, FactorEndianness) -> reverses bytes when
    // (Endian == BitConverter.IsLittleEndian). On x86 hosts IsLittleEndian is
    // true, so reversal happens iff the file's endianness byte is 0 (LE).
    read(size, factorEndianness = true) {
        const bytes = this.buffer.slice(this.pos, this.pos + size);
        if (bytes.length < size) throw new Error('Obfuscation Error: unexpected end of bytecode');
        this.pos += size;
        if (factorEndianness && this.endian) return Buffer.from(bytes).reverse();
        return Buffer.from(bytes);
    }

    byte() { return this.read(1, false)[0]; }

    // BitConverter.ToInt32 over the (possibly reversed) bytes: little-endian
    // assembly on the host.
    int32(factorEndianness = true) {
        const b = this.read(4, factorEndianness);
        return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) | 0;
    }

    double() {
        const b = this.read(this.sizeNumber, true);
        if (this.sizeNumber === 8) return b.readDoubleLE(0);
        return b.readFloatLE(0);
    }

    sizeT() {
        return this.sizeSizeT === 4 ? this.int32() : this.readInt64();
    }

    readInt64() {
        const b = this.read(8);
        // little-endian assembly (b[0] is the least-significant byte)
        let lo = 0, hi = 0;
        for (let i = 0; i < 4; i++) lo = (lo | (b[i] << (8 * i))) >>> 0;
        for (let i = 0; i < 4; i++) hi = (hi | (b[4 + i] << (8 * i))) >>> 0;
        return hi * 4294967296 + lo;
    }

    // ReadString: count = size_t; if 0 -> ""; otherwise read count bytes and
    // drop the trailing NUL that luac includes.
    luaString() {
        const count = this.sizeT();
        if (count === 0) return '';
        const bytes = this.read(count, false);
        let end = count;
        while (end > 0 && bytes[end - 1] === 0) end--;
        return bytes.slice(0, end).toString('latin1');
    }
}

// ---------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------

function decodeInstruction(reader, chunk) {
    const code = reader.int32();

    const instruction = new Instruction(chunk, code & 0x3f);
    instruction.data = code;

    if (reader.expectingSetListData) {
        reader.expectingSetListData = false;
        instruction.instructionType = InstructionType.Data;
        return instruction;
    }

    instruction.a = (code >> 6) & 0xff;

    switch (instruction.instructionType) {
        case InstructionType.ABC:
            instruction.b = (code >> 23) & 0x1ff;
            instruction.c = (code >> 14) & 0x1ff;
            break;
        case InstructionType.ABx:
            instruction.b = (code >> 14) & 0x3ffff;
            instruction.c = 0;
            break;
        case InstructionType.AsBx:
            instruction.b = ((code >> 14) & 0x3ffff) - 131071;
            instruction.c = 0;
            break;
    }

    if (instruction.opCode === OpCode.OpSetList && instruction.c === 0) {
        reader.expectingSetListData = true;
    }

    return instruction;
}

function decodeInstructions(reader, chunk) {
    const instructions = [];
    const instructionMap = new Map();

    const count = reader.int32();
    for (let i = 0; i < count; i++) {
        const instruction = decodeInstruction(reader, chunk);
        instructions.push(instruction);
        instructionMap.set(instruction, i);
    }

    chunk.instructions = instructions;
    chunk.instructionMap = instructionMap;
}

function decodeConstant(reader) {
    const constant = new Constant();
    const type = reader.byte();

    switch (type) {
        case 0: constant.type = ConstantType.Nil; constant.data = null; break;
        case 1: constant.type = ConstantType.Boolean; constant.data = reader.byte() !== 0; break;
        case 3: constant.type = ConstantType.Number; constant.data = reader.double(); break;
        case 4: constant.type = ConstantType.String; constant.data = reader.luaString(); break;
    }

    return constant;
}

function decodeConstants(reader, chunk) {
    const constants = [];
    const constantMap = new Map();

    const count = reader.int32();
    for (let i = 0; i < count; i++) {
        const constant = decodeConstant(reader);
        constants.push(constant);
        constantMap.set(constant, i);
    }

    chunk.constants = constants;
    chunk.constantMap = constantMap;
}

function decodeChunk(reader) {
    const chunk = new Chunk(reader.luaString());
    chunk.line = reader.int32();
    chunk.lastLine = reader.int32();
    chunk.upValueCount = reader.byte();
    chunk.parameterCount = reader.byte();
    chunk.varArgFlag = reader.byte();
    chunk.stackSize = reader.byte();
    chunk.upValues = [];

    decodeInstructions(reader, chunk);
    decodeConstants(reader, chunk);
    decodeChunks(reader, chunk);

    let count = reader.int32();
    for (let i = 0; i < count; i++) chunk.instructions[i].line = reader.int32();

    count = reader.int32();
    for (let i = 0; i < count; i++) {
        reader.luaString(); reader.int32(); reader.int32();
    }

    count = reader.int32();
    for (let i = 0; i < count; i++) chunk.upValues.push(reader.luaString());

    for (const instruction of chunk.instructions) instruction.setupReferences();

    return chunk;
}

function decodeChunks(reader, chunk) {
    const chunks = [];
    const chunkMap = new Map();

    const count = reader.int32();
    for (let i = 0; i < count; i++) {
        const sub = decodeChunk(reader);
        chunks.push(sub);
        chunkMap.set(sub, i);
    }

    chunk.chunks = chunks;
    chunk.chunkMap = chunkMap;
}

// ---------------------------------------------------------------------------
// Post-processing (ported 1:1 from Deserializer.DecodeFile)
// ---------------------------------------------------------------------------

function removeJumps(chunk) {
    let ip = 0;
    while (ip < chunk.instructions.length) {
        const instruction = chunk.instructions[ip];
        switch (instruction.opCode) {
            case OpCode.OpEq:
            case OpCode.OpLt:
            case OpCode.OpLe:
            case OpCode.OpTest:
            case OpCode.OpTestSet:
            case OpCode.OpTForLoop: {
                voidInstruction(chunk.instructions[ip + 1]);
                chunk.instructions.splice(ip + 1, 1);
                break;
            }
        }
        ip++;
    }

    for (const sub of chunk.chunks) removeJumps(sub);
    chunk.updateMappings();
}

function editClosure(chunk) {
    let ip = 0;
    while (ip < chunk.instructions.length) {
        const instruction = chunk.instructions[ip];

        if (instruction.opCode === OpCode.OpClosure &&
            instruction.references[0] &&
            instruction.references[0].upValueCount > 0) {
            instruction.customData = [];
            for (let i = 1; i <= instruction.references[0].upValueCount; i++) {
                const upValue = chunk.instructions[ip + i];
                instruction.customData.push([upValue.opCode === OpCode.OpMove ? 0 : 1, upValue.b]);
            }
            for (let i = 1; i <= instruction.references[0].upValueCount; i++) {
                chunk.instructions.splice(ip + 1, 1);
            }
        }

        ip++;
    }

    for (const sub of chunk.chunks) editClosure(sub);
    chunk.updateMappings();
}

function shuffleConstants(chunk) {
    for (let i = 0; i < chunk.constants.length; i++) {
        const j = rng.nextInt(i, chunk.constants.length);
        const tmp = chunk.constants[i];
        chunk.constants[i] = chunk.constants[j];
        chunk.constants[j] = tmp;
    }
}

function updateChunk(chunk) {
    for (const sub of chunk.chunks) updateChunk(sub);

    shuffleConstants(chunk);
    chunk.updateMappings();

    for (const instruction of chunk.instructions) instruction.updateRegisters();
}

function fixJumps(chunk) {
    let ip = 0;
    while (ip < chunk.instructions.length) {
        const instruction = chunk.instructions[ip];

        switch (instruction.opCode) {
            case OpCode.OpEq:
            case OpCode.OpLt:
            case OpCode.OpLe:
            case OpCode.OpTest:
            case OpCode.OpTestSet:
            case OpCode.OpTForLoop:
            case OpCode.OpForLoop:
            case OpCode.OpForPrep: {
                instruction.isJump = true;
                instruction.jumpTo = chunk.instructions[ip + 1];
                if (instruction.jumpTo) instruction.jumpTo.backReferences.push(instruction);
                break;
            }
            case OpCode.OpLoadBool: {
                if (instruction.c === 1) {
                    instruction.isJump = true;
                    instruction.jumpTo = chunk.instructions[ip + 2];
                    if (instruction.jumpTo) instruction.jumpTo.backReferences.push(instruction);
                }
                break;
            }
        }

        ip++;
    }

    for (const sub of chunk.chunks) fixJumps(sub);
    chunk.updateMappings();
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function deserialize(buffer) {
    const reader = new Reader(buffer);

    const header = reader.int32();
    if (header !== 0x1b4c7561 && header !== 0x61754c1b) {
        throw new Error('Obfuscation Error: Invalid LuaC File.');
    }
    if (reader.byte() !== 0x51) {
        throw new Error('Obfuscation Error: Only Lua 5.1 is Supported.');
    }

    reader.byte();               // format
    reader.endian = reader.byte() === 0;

    reader.byte();               // (skipped slot in the C# read sequence)
    reader.sizeSizeT = reader.byte();
    reader.byte();               // (skipped slot)
    reader.sizeNumber = reader.byte();
    reader.byte();               // (skipped slot)

    const headChunk = decodeChunk(reader);

    removeJumps(headChunk);
    editClosure(headChunk);
    updateChunk(headChunk);
    fixJumps(headChunk);
    updateChunk(headChunk);

    return headChunk;
}