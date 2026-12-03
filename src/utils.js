// utils.js - Port of Obfuscator.Utility / IEnumerableExtensions and shared helpers.

import { rng } from './rng.js';
import { Constant, ConstantType, OpCode, InstructionType, InstructionConstantType } from './ir.js';

// ---------------------------------------------------------------------------
// List extensions (IEnumerableExtensions.cs)
// ---------------------------------------------------------------------------

export function shuffle(list) {
    for (let i = 0; i < list.length; i++) {
        swap(list, i, rng.nextInt(i, list.length));
    }
    return list;
}

export function swap(list, i, j) {
    const tmp = list[i];
    list[i] = list[j];
    list[j] = tmp;
}

export function random(list) {
    return list[rng.nextInt(0, list.length)];
}

// ---------------------------------------------------------------------------
// Character pools (Utility)
// ---------------------------------------------------------------------------

export const HexDecimal = 'abcdefABCDEF0123456789'.split('');
export const Decimal = '0123456789'.split('');
export const Characters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJLMNOPQRSTUVWXYZ'.split(''); // note: same pool as original (no 'K')
export const AlphaNumeric = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJLMNOPQRSTUVWXYZ01234567890'.split('');

// ---------------------------------------------------------------------------
// Extra strings feature ("--[[strings]]" header comment support)
// ---------------------------------------------------------------------------

export const extraStringsState = {
    overrideStrings: false,
    noExtraString: false,
    extra: [],
};

// Port of Utility.GetExtraStrings: parses a leading --[[ strings ... ]] block.
export function getExtraStrings(source) {
    extraStringsState.noExtraString = false;
    extraStringsState.overrideStrings = false;
    extraStringsState.extra = [];

    const match = /^\s*--\[(=*)\[([\S\s]*?)\]\1\]/.exec(source);
    if (!match) return;

    const comment = match[2].trim();
    const lines = comment.split('\n');
    if (lines.length === 0) return;

    const line1 = lines[0].trim().toLowerCase();
    if (line1 !== 'strings' && line1 !== 'strings-override') return;
    if (line1 === 'strings-override') extraStringsState.overrideStrings = true;

    for (let i = 1; i < lines.length; i++) {
        extraStringsState.extra.push(lines[i].trim());
    }
}

// UTF-8 byte length of a string (what Lua/Luau `#` reports at runtime).
export function compatLength(str) {
    return Buffer.byteLength(str, 'utf8');
}

// Port of Utility.FinalReplaceStrings: replaces EXTRASTRING<n> placeholders.
export function finalReplaceStrings(source) {
    return source.replace(/EXTRASTRING(\d+)/g, (m, idx) => {
        const s = extraStringsState.extra[parseInt(idx, 10)];
        if (s === undefined) return m;
        return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    });
}

// ---------------------------------------------------------------------------
// Junk strings used to hide integer constants (VMStrings)
// ---------------------------------------------------------------------------

export const VMStrings = [
    'larpfuscator was here',
    'psu == femboy hangout',
    'port to javascript goes brrr',
    'obfuscation complete, have a wonderful day',
    'you found the junk strings, congratulations~',
    'concat was here',
    'this string exists only to hide numbers',
    'luau and lua 5.1 compatible',
    'no bit library needed, fallbacks included',
    'the quick brown fox jumps over the lazy dog',
    'if you can read this, the obfuscator did its job',
    'larpfuscator 1.0 (js port of psu obfuscator 4.0)',
    'stand clear, we have a genius in the building',
    'shhh, the constants are watching',
    'beep boop, interpreted by the embedded VM',
    'this file was NOT obfuscated by hand',
    'random junk string number fourteen',
    'hello from the other side',
    'the answer is 42 but this is not it',
    'definitely not an evil corporation string',
    'please do not deobfuscate this, thank you',
    'another one bites the dust',
    'IIiIIiillIiiIIIiiii :troll:',
    'PSU|161027525v21222B11273172751L275102731327523d27f22I27f21o26o24Y21J1827F1X27f1r27F23823a26w1... oh wait',
];

// ---------------------------------------------------------------------------
// Integer randomization (Utility.IntegerToString & friends)
// ---------------------------------------------------------------------------

export function integerToHex(integer) {
    return '0x' + integer.toString(16).toUpperCase().padStart(3, '0');
}

export function integerToTable(value) {
    let table = '(#{';
    let values = rng.nextInt(0, 5);
    value -= values;
    let count = 0;
    while (count < values) {
        table += integerToStringBasic(rng.nextInt(0, 1000)) + ';';
        count += 1;
    }
    if (rng.nextInt(0, 2) === 0) {
        const returnValues = rng.nextInt(0, 5);
        let returnCount = 0;
        value -= returnValues;
        table += '(function(...)return ';
        while (returnCount < returnValues) {
            table += integerToStringBasic(rng.nextInt(0, 1000));
            if (returnCount < returnValues - 1) table += ',';
            returnCount += 1;
        }
        const hasVarArg = rng.nextInt(0, 3) === 0;
        if (hasVarArg) {
            if (returnValues > 0) table += ',';
            table += '...';
        }
        table += ';end)(';
        if (hasVarArg) {
            const varArgValues = rng.nextInt(0, 5);
            let varArgCount = 0;
            value -= varArgValues;
            while (varArgCount < varArgValues) {
                table += integerToStringBasic(rng.nextInt(0, 1000));
                if (varArgCount < varArgValues - 1) table += ',';
                varArgCount += 1;
            }
        }
        table += ')';
    }
    table += '}' + (Math.sign(value) < 0 ? ' - ' : ' + ') + integerToStringBasic(Math.abs(value)) + ')';
    return table;
}

export function integerToStringBasic(integer) {
    switch (rng.nextInt(0, 2)) {
        case 0: return String(integer);
        case 1: return integerToHex(integer);
    }
    return String(integer);
}

// Port of Utility.IntegerToString. `minimum` biases the format selection
// (matching Random.Next(Minimum, 4) in the original).
export function integerToString(integer, minimum = 0) {
    if (minimum > 3) minimum = 0;
    switch (rng.nextInt(minimum, 4)) {
        case 0:
            return String(integer);

        case 1:
            return integerToHex(integer);

        case 2:
            return integerToTable(integer);

        case 3: {
            const st = extraStringsState;
            if (st.extra.length === 0 || (st.extra.length === 1 && st.overrideStrings) || st.noExtraString) {
                const s = random(VMStrings);
                return `(${integer + compatLength(s)} - #("${s}"))`;
            } else if (st.overrideStrings) {
                const idx = rng.nextInt(0, st.extra.length);
                const s = st.extra[idx];
                return `(${integer + compatLength(s)} - #("EXTRASTRING${idx}"))`;
            } else {
                if (rng.nextInt(0, 2) === 0) {
                    const idx = rng.nextInt(0, st.extra.length);
                    const s = st.extra[idx];
                    return `(${integer + compatLength(s)} - #("EXTRASTRING${idx}"))`;
                } else {
                    const s = random(VMStrings);
                    return `(${integer + compatLength(s)} - #("${s}"))`;
                }
            }
        }
    }
    return String(integer);
}

// ---------------------------------------------------------------------------
// Randomized table index spellings (Utility.GetIndexList / NoBrackets)
// ---------------------------------------------------------------------------

function randomIdentifier(length) {
    let id = random(Characters);
    for (let i = 0; i < length; i++) id += random(AlphaNumeric);
    return id;
}

export function getIndexList() {
    const indicies = [];
    switch (rng.nextInt(0, 2)) {
        case 0: {
            const index = rng.nextInt(0, 1000000000);
            indicies.push(`[${index}]`);
            break;
        }
        case 1: {
            const length = rng.nextInt(4, 10);
            const index = randomIdentifier(length);
            indicies.push(`.${index}`);
            indicies.push(`["${index}"]`);
            indicies.push(`['${index}']`);
            break;
        }
    }
    return indicies;
}

export function getIndexListNoBrackets() {
    const indicies = [];
    switch (rng.nextInt(0, 2)) {
        case 0: {
            let index = rng.nextInt(0, 1000000);
            if (rng.nextInt(0, 4) === 0) index += rng.nextFloat();
            if (rng.nextInt(0, 2) === 0) index = -index;
            indicies.push(String(index));
            break;
        }
        case 1: {
            const length = rng.nextInt(2, 10);
            const index = randomIdentifier(length);
            indicies.push(`"${index}"`);
            indicies.push(`'${index}'`);
            break;
        }
    }
    return indicies;
}

// ---------------------------------------------------------------------------
// Instruction helpers (Utility.VoidInstruction / SwapBackReferences)
// ---------------------------------------------------------------------------

export function voidInstruction(instruction) {
    instruction.opCode = OpCode.None;
    instruction.a = 0;
    instruction.b = 0;
    instruction.c = 0;

    instruction.constantType = InstructionConstantType.NK;
    instruction.instructionType = InstructionType.ABC;

    for (const reference of instruction.references) {
        if (reference && reference.isInstruction) {
            const idx = reference.backReferences.indexOf(instruction);
            if (idx >= 0) reference.backReferences.splice(idx, 1);
        } else if (reference && reference.isConstant) {
            const idx = reference.backReferences.indexOf(instruction);
            if (idx >= 0) reference.backReferences.splice(idx, 1);
        }
    }

    instruction.references = [null, null, null, null, null];
}

export function swapBackReferences(original, replacement) {
    for (const backReference of [...original.backReferences]) {
        replacement.backReferences.push(backReference);

        if (backReference.jumpTo === original) {
            backReference.jumpTo = replacement;
        } else {
            const idx = backReference.references.indexOf(original);
            if (idx >= 0) backReference.references[idx] = replacement;
        }
    }

    original.backReferences.length = 0;
}

// ---------------------------------------------------------------------------
// Constant pool helper (Utility.GetOrAddConstant)
// ---------------------------------------------------------------------------

export function constantEquals(a, b) {
    if (a.type !== b.type) return false;
    if (a.type === ConstantType.Number) {
        // NaN never equals itself (matching the == semantics used by the original)
        if (Number.isNaN(a.data) && Number.isNaN(b.data)) return false;
        return a.data === b.data;
    }
    return a.data === b.data;
}

export function getOrAddConstant(chunk, type, data) {
    const probe = { type, data };
    for (let i = 0; i < chunk.constants.length; i++) {
        if (constantEquals(chunk.constants[i], probe)) return { constant: chunk.constants[i], index: i };
    }
    const nConstant = new Constant(type, data);
    const index = chunk.constants.length;
    chunk.constants.push(nConstant);
    chunk.constantMap.set(nConstant, index);
    return { constant: nConstant, index };
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

export function range(start, endInclusive) {
    const out = [];
    for (let i = start; i <= endInclusive; i++) out.push(i);
    return out;
}

export function rangeEnd(start, endExclusive) {
    const out = [];
    for (let i = start; i < endExclusive; i++) out.push(i);
    return out;
}

// ---------------------------------------------------------------------------
// Lua serialization helpers (ported from Serializer.cs WriteString)
// ---------------------------------------------------------------------------

// Writes a Lua 5.1 serialized string: length-prefixed (including NUL), each
// byte XOR-encrypted with the running key stream.
export function writeSerializedString(bytes, keyState) {
    // bytes: array of byte values (latin-1 semantics)
    const length = bytes.length; // includes NUL terminator
    writeInt32(bytes2buf([length & 0xff, (length >> 8) & 0xff, (length >> 16) & 0xff, (length >> 24) & 0xff]), keyState);
    writeBytes(bytes, keyState);
}

export function buf2bytes(buf) {
    const out = [];
    for (let i = 0; i < buf.length; i++) out.push(buf[i]);
    return out;
}

export function bytes2buf(bytes) {
    return Buffer.from(bytes);
}

export function writeInt32(buf, keyState) {
    // buf is little-endian 4 bytes (BitConverter.GetBytes order); the writer
    // reverses to big-endian before XOR-encrypting.
    const b = [buf[0], buf[1], buf[2], buf[3]];
    writeBytes([b[3], b[2], b[1], b[0]], keyState);
}

export function writeInt16(buf, keyState) {
    const b = [buf[0], buf[1]];
    writeBytes([b[1], b[0]], keyState);
}

export function writeByte(value, keyState) {
    value = value & 0xff;
    value = value ^ keyState.key;
    keyState.key = keyState.key % 256;
    keyState.out.push(value & 0xff);
}

export function writeBytes(bytes, keyState) {
    for (let i = 0; i < bytes.length; i++) {
        writeByte(bytes[i], keyState);
    }
}

export function makeKeyState(key) {
    return { key, out: [] };
}