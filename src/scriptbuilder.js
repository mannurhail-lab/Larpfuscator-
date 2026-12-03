// scriptbuilder.js - Port of Obfuscator/Generation/ScriptBuilder.cs.
//
// Takes the (already mutated) IR head chunk plus the ObfuscationContext and
// emits a self-contained Lua 5.1 / Luau script: a header with the XOR-encrypted
// bytecode blob, a Deserialize() function that mirrors serializer.js byte for
// byte, and a VM dispatch loop built from the virtual opcodes' handler
// templates.
//
// The original also runs the output through LuaSrcDiet for minification; this
// port skips that (optional external tool) and does the placeholder
// substitutions instead.

import {
    ConstantType, InstructionType,
} from './ir.js';
import {
    ByteCodeModes, NumberEquation, ChunkStep, InstructionStep,
} from './context.js';
import { serialize } from './serializer.js';
import { rng } from './rng.js';
import { generateRandomFile, varArgSpam } from './luagenerator.js';
import {
    shuffle, random, getIndexList, getIndexListNoBrackets,
    integerToString, finalReplaceStrings,
} from './utils.js';

const BASE36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const UPPER_BASE36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWER_BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz';

// ---------------------------------------------------------------------------
// Compression: LZW over byte values -> list of ints -> length-prefixed base36
// ---------------------------------------------------------------------------

export function compress(bytes) {
    const dictionary = new Map();
    for (let i = 0; i < 256; i++) dictionary.set(String.fromCharCode(i), i);

    let current = '';
    const compressed = [];

    for (const byte of bytes) {
        const w = current + String.fromCharCode(byte);
        if (dictionary.has(w)) {
            current = w;
        } else {
            compressed.push(dictionary.get(current));
            dictionary.set(w, dictionary.size);
            current = String.fromCharCode(byte);
        }
    }

    if (current.length > 0) compressed.push(dictionary.get(current));

    return compressed;
}

export function toBase36(value) {
    let valueBig = BigInt(value);
    let out = '';
    do {
        const digit = Number(valueBig % 36n);
        if (rng.nextInt(0, 2) === 0) {
            out = UPPER_BASE36[digit] + out;
        } else {
            out = LOWER_BASE36[digit] + out;
        }
        valueBig /= 36n;
    } while (valueBig !== 0n);
    return out;
}

export function compressedToString(compressed) {
    let out = '';
    for (const integer of compressed) {
        let str = toBase36(integer);
        str = toBase36(str.length) + str;
        out += str;
    }
    return out;
}

// ---------------------------------------------------------------------------
// ScriptBuilder
// ---------------------------------------------------------------------------

export class ScriptBuilder {
    constructor(headChunk, ctx, virtuals) {
        this.headChunk = headChunk;
        this.ctx = ctx;
        this.settings = ctx.settings;
        this.virtuals = virtuals;

        this.expressions = [];
        this.expressionMap = new Map();
        this.numberExpressions = [];
        this.usedIndicies = [];

        // Extra number equations used by MaximumSecurityEnabled output.
        this.numberEquations = new Map();
        const count = rng.nextInt(5, 15);
        for (let i = 0; i < count; i++) {
            this.numberEquations.set(rng.nextInt(0, 1000000000), new NumberEquation(rng.nextInt(3, 6)));
        }
    }

    // ---- Expression bookkeeping (constant table entries) ----

    generateIndicies() {
        if (rng.nextInt(0, 2) === 0) {
            let index = rng.nextInt(0, 1000000000);
            while (this.usedIndicies.includes(`[${index}]`)) index = rng.nextInt(0, 1000000000);
            this.usedIndicies.push(`[${index}]`);
            return [`[${index}]`];
        } else {
            let indicies = getIndexList();
            while (this.usedIndicies.includes(indicies[0])) indicies = getIndexList();
            for (const index of indicies) this.usedIndicies.push(indicies[0]);
            return indicies;
        }
    }

    generateNumericIndex() {
        let index = rng.nextInt(0, 1000000000);
        while (this.usedIndicies.includes(`[${index}]`)) index = rng.nextInt(0, 1000000000);
        this.usedIndicies.push(`[${index}]`);
        return index;
    }

    addExpression(value) {
        const key = typeof value;
        const mapKey = key === 'number' ? value : value;
        if (this.expressionMap.has(mapKey)) return this.expressionMap.get(mapKey);

        const expression = { data: value, indicies: this.generateIndicies() };

        if (typeof value === 'number') {
            this.numberExpressions.push(expression);
        }

        this.expressions.push(expression);
        this.expressionMap.set(mapKey, expression);

        return expression;
    }

    toExpression(value, type) {
        if (type === 'String') {
            const bytes = latin1Bytes(value);
            let out = '"';
            let isString = true;

            for (const byte of bytes) {
                if (rng.nextInt(0, 2) === 0) {
                    const chunk = '\\' + byte;
                    if (!isString) { out = out + '.."' + chunk; isString = true; }
                    else { out = out + chunk; isString = true; }
                } else {
                    const escape = '\\' + byte;
                    const expr = this.addExpression('"' + escape + '"');
                    const chunk = 'T' + random(expr.indicies);
                    if (isString) { out = out + '"..' + chunk; isString = false; }
                    else { out = out + '..' + chunk; isString = false; }
                }
            }

            return out + (isString ? '"' : '');
        } else if (type === 'Number' || type === 'Raw String') {
            const expr = this.addExpression(value);
            return 'T' + random(expr.indicies);
        }

        return '';
    }

    getLuaGeneration() {
        if (!this.settings.enhancedOutput) return '';
        return 'PSU_LUA_GENERATION';
    }

    // ---- Number randomization ----

    basicRandomizeNumberStatement(number) {
        let replacement = '';

        if (rng.nextInt(0, 2) === 0) {
            const xor = rng.nextInt(0, 1000000000);
            const result = (number ^ xor);
            replacement = `BitXOR(${xor}, ${result})`;
        } else if ((this.numberExpressions.length > 0) && (rng.nextInt(0, 2) === 0)) {
            const expression = random(this.numberExpressions);
            const result = (number ^ Math.trunc(expression.data));
            replacement = `BitXOR(${result}, T${random(expression.indicies)})`;
        } else {
            const xor = rng.nextInt(0, 1000000000);
            const expression = this.addExpression(xor);
            const result = (number ^ xor);
            replacement = `BitXOR(${result}, T${random(expression.indicies)})`;
        }

        return replacement;
    }

    randomizeNumberStatement(number) {
        let replacement = String(number);

        if (this.settings.maximumSecurityEnabled) {
            switch (rng.nextInt(0, 7)) {
                case 0: {
                    const keys = [...this.numberEquations.keys()];
                    const index = random(keys);
                    const equation = this.numberEquations.get(index);
                    replacement = `Calculate(${index}, ${equation.computeExpression(number)})`;
                    break;
                }
                case 1: {
                    const keys = [...this.numberEquations.keys()];
                    const index = random(keys);
                    const equation = this.numberEquations.get(index);
                    replacement = `Calculate(${this.basicRandomizeNumberStatement(index)}, ${equation.computeExpression(number)})`;
                    break;
                }
                case 2: {
                    const keys = [...this.numberEquations.keys()];
                    const index = random(keys);
                    const equation = this.numberEquations.get(index);
                    replacement = `Calculate(${this.basicRandomizeNumberStatement(index)}, ${this.basicRandomizeNumberStatement(equation.computeExpression(number))})`;
                    break;
                }
                case 3: {
                    const equation = new NumberEquation(rng.nextInt(3, 6));
                    const index = this.generateNumericIndex();
                    const funcBody = `(function(Value) Storage[${index}] = ${equation.writeStatement()}; return (Storage[${index}]); end)`;
                    replacement = `((Storage[${index}]) or (${funcBody}(${this.basicRandomizeNumberStatement(equation.computeExpression(number))})))`;
                    break;
                }
                case 4: {
                    replacement = this.basicRandomizeNumberStatement(number);
                    break;
                }
                case 5: {
                    const equation = new NumberEquation(rng.nextInt(3, 6));
                    const index = this.generateNumericIndex();
                    const func = `(function(Value, BitXOR, Storage, Index) Storage[Index] = ${equation.writeStatement()}; return (Storage[Index]); end)`;
                    replacement = `((Storage[${index}]) or (` + this.toExpression(func, 'Raw String') + `(${this.basicRandomizeNumberStatement(equation.computeExpression(number))}, BitXOR, Storage, ${index})))`;
                    break;
                }
            }
        }

        return replacement;
    }

    expandNumberStatements(source) {
        let searchPosition = 0;

        while (searchPosition < source.length) {
            const substring = source.substring(searchPosition);

            const match = substring.match(/[^\\0-9a-zA-Z."'](\d+)[^0-9a-zA-Z."']/);
            if (!match) break;

            const number = parseInt(match[1], 10);
            if (isNaN(number)) { searchPosition += match.index + match[0].length; continue; }

            const replacement = '(' + integerToString(number) + ')';
            source = source.substring(0, searchPosition + match.index + 1) + replacement + source.substring(searchPosition + match.index + match[0].length - 1);
            searchPosition += match.index + replacement.length;
        }

        return source;
    }

    replaceNumbers(source) {
        const variables = [];

        let searchPosition = 0;

        while (searchPosition < source.length) {
            const substring = source.substring(searchPosition);

            const match = substring.match(/[^\\0-9a-zA-Z_.](\d+)[^0-9a-zA-Z_.]/);
            if (!match) break;

            const number = parseInt(match[1], 10);
            if (isNaN(number)) { searchPosition = match.index + match[0].length; continue; }

            const replacement = this.toExpression(number, 'Number');
            if (!variables.includes(number)) {
                if (variables.length > 32) { searchPosition = searchPosition + match.index + match[0].length; continue; }
                variables.push(number);
            }

            source = source.substring(0, searchPosition + match.index + 1) + 'V' + number + source.substring(searchPosition + match.index + match[0].length - 1);
            searchPosition = match.index + replacement.length;
        }

        shuffle(variables);

        for (const number of variables) {
            const expr = this.expressionMap.get(number);
            source = `local V${number} = T${random(expr.indicies)}; \n` + source;
        }

        return source;
    }

    // -----------------------------------------------------------------------
    // GenerateDeserializer: emits the Lua Deserialize() function.
    // -----------------------------------------------------------------------

    generateDeserializer() {
        const ctx = this.ctx;

        let out = `

${this.getLuaGeneration()}

${this.settings.maximumSecurityEnabled ? 'PSU_MAX_SECURITY_START()' : ''}

local function Deserialize(...)

${shuffle([
            '\tlocal Instructions = ({});',
            '\tlocal Constants = ({});',
            '\tlocal Functions = ({});',
        ]).join('\n')}

            `;

        const inlineGetBits32 = '';
        const inlineGetBits16 = '';
        const inlineGetBits8 = '';

        const getInlinedOrDefault = (toInline, inlined, _function) => {
            // The original randomly inlines the bit-reader bodies; that is a
            // no-op difference for correctness, so keep the function calls.
            void inlineGetBits32; void inlineGetBits16; void inlineGetBits8;
            return toInline;
        };

        for (const chunkStep of ctx.chunkSteps) {
            switch (chunkStep) {
                case ChunkStep.StackSize: {
                    out += `\n\t${getInlinedOrDefault('local StackSize = gBits16(PrimaryXORKey);', 'local StackSize = Value;')}\n`;
                    break;
                }
                case ChunkStep.ParameterCount: {
                    out += `\n\t${getInlinedOrDefault('local ParameterCount = gBits8(PrimaryXORKey);', 'local ParameterCount = Value;')}\n`;
                    break;
                }
                case ChunkStep.Chunks: {
                    out += `\n\t${getInlinedOrDefault('for Index = 0, gBits32(PrimaryXORKey) - 1, 1 do', 'for Index = 0, Value - 1, 1 do')} Functions[Index] = Deserialize(); end;\n`;
                    break;
                }
                // ChunkStep.Constants writes/reads nothing (the Instructions
                // step carries both constants and instructions, as in C#).
                case ChunkStep.Instructions: {
                    out += `

                        ${getInlinedOrDefault('for Index = 0, gBits32(PrimaryXORKey) - 1, 1 do', 'for Index = 0, Value - 1, 1 do')}
                            ${getInlinedOrDefault('local Type = gBits8(PrimaryXORKey);', 'local Type = Value;')}

                            if (Type == ${ctx.constantMapping[ConstantType.Boolean]}) then

                                ${getInlinedOrDefault('local Bool = gBits8(PrimaryXORKey);', 'local Bool = Value;')}
                                Constants[Index] = (Bool ~= 0);

                                ${shuffle([
                                    `elseif (Type == ${ctx.constantMapping[ConstantType.Number]}) then

                                    while (true) do
                                        ${getInlinedOrDefault('local Left = gBits32(PrimaryXORKey);', 'local Left = Value;')}
                                        ${getInlinedOrDefault('local Right = gBits32(PrimaryXORKey);', 'local Right = Value;')}
                                        local IsNormal = 1;
                                        local Mantissa = (gBit(Right, 1, 20) * (2 ^ 32)) + Left;
                                        local Exponent = gBit(Right, 21, 31);
                                        local Sign = ((-1) ^ gBit(Right, 32));
                                        if (Exponent == 0) then
                                            if (Mantissa == 0) then
                                                Constants[Index] = (Sign * 0);
                                                break;
                                            else
                                                Exponent = 1;
                                                IsNormal = 0;
                                            end;
                                        elseif(Exponent == 2047) then
                                            Constants[Index] = (Mantissa == 0) and (Sign * (1 / 0)) or (Sign * (0 / 0));
                                            break;
                                        end;
                                        Constants[Index] = LDExp(Sign, Exponent - 1023) * (IsNormal + (Mantissa / (2 ^ 52)));
                                        break;
                                    end;`,
                                    `elseif (Type == ${ctx.constantMapping[ConstantType.String]}) then

                                    while (true) do
                                        ${getInlinedOrDefault('local Length = gBits32(PrimaryXORKey);', 'local Length = Value;')}
                                        if (Length == 0) then Constants[Index] = (''); break; end;

                                        if (Length > 5000) then
                                            local Constant, ByteString = (''), (SubString(ByteString, Position, Position + Length - 1));
                                            Position = Position + Length;
                                            for Index = 1, #ByteString, 1 do local Byte = BitXOR(Byte(SubString(ByteString, Index, Index)), PrimaryXORKey); PrimaryXORKey = Byte % 256; Constant = Constant .. Dictionary[Byte]; end;
                                            Constants[Index] = Constant;
                                        else
                                            local Constant, Bytes = (''), ({Byte(ByteString, Position, Position + Length - 1)});
                                            Position = Position + Length;
                                            for Index, Byte in Pairs(Bytes) do local Byte = BitXOR(Byte, PrimaryXORKey); PrimaryXORKey = Byte % 256; Constant = Constant .. Dictionary[Byte]; end;
                                            Constants[Index] = Constant;
                                        end;

                                        break;
                                    end;`,
                                    `elseif (Type == ${ctx.constantMapping[ConstantType.FastString]}) then
                                    while (true) do
                                        ${getInlinedOrDefault('local Length = gBits32(PrimaryXORKey);', 'local Length = Value;')}
                                        Constants[Index] = SubString(ByteString, Position, Position + Length - 1);
                                        Position = Position + Length;

                                        break;
                                    end;`,
                                ]).join(' ')}
                            else
                                Constants[Index] = nil
                            end;
                        end;`;

                    out += `

                        ${getInlinedOrDefault('local Count = gBits32(PrimaryXORKey);', 'local Count = Value;')}
                        for Index = 0, Count - 1, 1 do Instructions[Index] = ({}); end;

                        for Index = 0, Count - 1, 1 do
                            ${getInlinedOrDefault('local InstructionData = gBits8(PrimaryXORKey);', 'local InstructionData = Value;')}
                            if (InstructionData ~= 0) then
                                InstructionData = InstructionData - 1;
                                local ${shuffle(['Enum', 'A', 'B', 'C', 'D', 'E']).join(', ')} = 0, 0, 0, 0, 0, 0;
                                local InstructionType = gBit(InstructionData, 1, 3);

                                `;

                    const instructionTypes = shuffle([
                        InstructionType.ABC, InstructionType.ABx, InstructionType.AsBx,
                        InstructionType.AsBxC, InstructionType.Closure, InstructionType.Compressed,
                    ]);

                    for (const instructionType of instructionTypes) {
                        out += `if (InstructionType == ${instructionType}) then `;

                        if (instructionType === InstructionType.Closure) {
                            for (const instructionStep of ctx.instructionSteps) {
                                switch (instructionStep) {
                                    case 0: out += ' Enum = (gBits8(PrimaryXORKey));'; break;
                                    case 1: out += ' A = (gBits16(PrimaryXORKey));'; break;
                                    case 2: out += ' B = (gBits32(PrimaryXORKey));'; break;
                                    case 3: out += ' C = (gBits16(PrimaryXORKey));'; break;
                                }
                            }

                            out += ` D = ({}); for Index = 1, C, 1 do D[Index] = ({[0] = gBits8(PrimaryXORKey), [1] = gBits16(PrimaryXORKey)}); end; `;
                        } else if (instructionType === InstructionType.AsBx) {
                            for (const instructionStep of ctx.instructionSteps) {
                                switch (instructionStep) {
                                    case 0: out += ' Enum = (gBits8(PrimaryXORKey));'; break;
                                    case 1: out += ' A = (gBits16(PrimaryXORKey));'; break;
                                    case 2: out += ' B = Instructions[(gBits32(PrimaryXORKey))];'; break;
                                }
                            }
                        } else if (instructionType === InstructionType.AsBxC) {
                            for (const instructionStep of ctx.instructionSteps) {
                                switch (instructionStep) {
                                    case 0: out += ' Enum = (gBits8(PrimaryXORKey));'; break;
                                    case 1: out += ' A = (gBits16(PrimaryXORKey));'; break;
                                    case 2: out += ' B = Instructions[(gBits32(PrimaryXORKey))];'; break;
                                    case 3: out += ' C = (gBits16(PrimaryXORKey));'; break;
                                }
                            }
                        } else if (instructionType === InstructionType.Compressed) {
                            // C# emits no field reads for Compressed.
                        } else {
                            // ABC, ABx
                            for (const instructionStep of ctx.instructionSteps) {
                                switch (instructionStep) {
                                    case InstructionStep.Enum: out += ' Enum = (gBits8(PrimaryXORKey));'; break;
                                    case InstructionStep.A: out += ' A = (gBits16(PrimaryXORKey));'; break;
                                    case InstructionStep.B:
                                        out += instructionType === InstructionType.ABx
                                            ? ' B = (gBits32(PrimaryXORKey));'
                                            : ' B = (gBits16(PrimaryXORKey));';
                                        break;
                                    case InstructionStep.C:
                                        if (instructionType === InstructionType.ABC) out += ' C = (gBits16(PrimaryXORKey));';
                                        break;
                                }
                            }
                        }

                        if (instructionType !== instructionTypes[instructionTypes.length - 1]) out += ' else';
                    }

                    out += ` end;

                        ${shuffle([
                            'if (gBit(InstructionData, 4, 4) == 1) then A = Constants[A]; end;',
                            'if (gBit(InstructionData, 5, 5) == 1) then B = Constants[B]; end;',
                            'if (gBit(InstructionData, 6, 6) == 1) then C = Constants[C]; end;',
                            'if (gBit(InstructionData, 8, 8) == 1) then E = Instructions[gBits32(PrimaryXORKey)]; else E = Instructions[Index + 1]; end;',
                        ]).join(' ')}

                        if (gBit(InstructionData, 7, 7) == 1) then D = ({}); for Index = 1, gBits8(), 1 do D[Index] = gBits32(); end; end;

                        local Instruction = Instructions[Index];

                        ${shuffle([
                            `Instruction[${ctx.instruction.enum[rng.nextInt(0, ctx.instruction.enum.length)]}] = Enum;`,
                            `Instruction[${ctx.instruction.A[rng.nextInt(0, ctx.instruction.A.length)]}] = A;`,
                            `Instruction[${ctx.instruction.B[rng.nextInt(0, ctx.instruction.B.length)]}] = B;`,
                            `Instruction[${ctx.instruction.C[rng.nextInt(0, ctx.instruction.C.length)]}] = C;`,
                            `Instruction[${ctx.instruction.D[rng.nextInt(0, ctx.instruction.D.length)]}] = D;`,
                            `Instruction[${ctx.instruction.E[rng.nextInt(0, ctx.instruction.E.length)]}] = E;`,
                        ]).join(' ')} end; end;`;

                    break;
                }
            }
        }

        out += `

    return ({
${shuffle([
            `\t[${ctx.chunk.instructionPoint[rng.nextInt(0, ctx.chunk.instructionPoint.length)]}] = 0;`,
            `\t[${ctx.chunk.instructions[rng.nextInt(0, ctx.chunk.instructions.length)]}] = Instructions;`,
            `\t[${ctx.chunk.constants[rng.nextInt(0, ctx.chunk.constants.length)]}] = Constants;`,
            `\t[${ctx.chunk.chunks[rng.nextInt(0, ctx.chunk.chunks.length)]}] = Functions;`,
            `\t[${ctx.chunk.stackSize[rng.nextInt(0, ctx.chunk.stackSize.length)]}] = StackSize;`,
            `\t[${ctx.chunk.parameterCount[rng.nextInt(0, ctx.chunk.parameterCount.length)]}] = ParameterCount;`,
        ]).join('\n')}
    });

end;

${this.settings.maximumSecurityEnabled ? 'PSU_MAX_SECURITY_END()' : ''}` + '\n';

        this.deserializer = out;
    }

    // -----------------------------------------------------------------------
    // GenerateVM: emits the Wrap() dispatch function.
    // -----------------------------------------------------------------------

    generateVM() {
        const ctx = this.ctx;

        const formatVMHandle = (virtual) => {
            let obfuscated = virtual.getObfuscated(ctx);

            if ((!this.settings.constantEncryption) || (this.settings.enhancedConstantEncryption)) {
                obfuscated = obfuscated
                    .split('Constants[Instruction[OP_A]]').join('Instruction[OP_A]')
                    .split('Constants[Instruction[OP_B]]').join('Instruction[OP_B]')
                    .split('Constants[Instruction[OP_C]]').join('Instruction[OP_C]');
            }

            return obfuscated;
        };

        const formatEnum = (enum_) => this.randomizeNumberStatement(enum_);

        const getString = (opCodes) => {
            let out = '';

            if (opCodes.length === 1) {
                out += formatVMHandle(this.virtuals[opCodes[0]]);
            } else if (opCodes.length === 2) {
                if (rng.nextInt(0, 2) === 0) {
                    out += `if (Enum > ${formatEnum(this.virtuals[opCodes[0]].vIndex)}) then\n${formatVMHandle(this.virtuals[opCodes[1]])}`;
                    out += `elseif (Enum < ${formatEnum(this.virtuals[opCodes[1]].vIndex)}) then\n\n${formatVMHandle(this.virtuals[opCodes[0]])}`;
                    out += 'end;';
                } else {
                    out += `if (Enum == ${formatEnum(this.virtuals[opCodes[0]].vIndex)}) then\n${formatVMHandle(this.virtuals[opCodes[0]])}`;
                    out += `elseif (Enum <= ${formatEnum(this.virtuals[opCodes[1]].vIndex)}) then\n${formatVMHandle(this.virtuals[opCodes[1]])}`;
                    out += 'end;';
                }
            } else {
                const ordered = opCodes.slice().sort((a, b) => a - b);
                const sorted = [ordered.slice(0, Math.floor(ordered.length / 2)), ordered.slice(Math.floor(ordered.length / 2))];

                out += 'if (Enum <= ' + formatEnum(this.virtuals[sorted[0][sorted[0].length - 1]].vIndex) + ') then ';
                out += getString(sorted[0]);
                out += 'else';
                out += getString(sorted[1]);
            }

            return out;
        };

        const allIndices = shuffle(rangeEnd(0, this.virtuals.length));

        let vm = `

${this.getLuaGeneration()}

local function Wrap(Chunk, UpValues, Environment, ...)

    ${shuffle([
            `\tlocal Instructions = Chunk[${ctx.chunk.instructions[rng.nextInt(0, ctx.chunk.instructions.length)]}];`,
            `\tlocal Functions = Chunk[${ctx.chunk.chunks[rng.nextInt(0, ctx.chunk.chunks.length)]}];`,
            `\tlocal ParameterCount = Chunk[${ctx.chunk.parameterCount[rng.nextInt(0, ctx.chunk.parameterCount.length)]}];`,
            `\tlocal Constants = Chunk[${ctx.chunk.constants[rng.nextInt(0, ctx.chunk.constants.length)]}];`,
            '\tlocal InitialInstructionPoint = 0;',
            `\tlocal StackSize = Chunk[${ctx.chunk.stackSize[rng.nextInt(0, ctx.chunk.stackSize.length)]}];`,
        ]).join('\n')}

    return (function(...)

        ${shuffle([
            `\t\tlocal OP_A = ${ctx.instruction.A[rng.nextInt(0, ctx.instruction.A.length)]};`,
            `\t\tlocal OP_B = ${ctx.instruction.B[rng.nextInt(0, ctx.instruction.B.length)]};`,
            `\t\tlocal OP_C = ${ctx.instruction.C[rng.nextInt(0, ctx.instruction.C.length)]};`,
            `\t\tlocal OP_D = ${ctx.instruction.D[rng.nextInt(0, ctx.instruction.D.length)]};`,
            `\t\tlocal OP_E = ${ctx.instruction.E[rng.nextInt(0, ctx.instruction.E.length)]};`,
            `\t\tlocal OP_ENUM = ${ctx.instruction.enum[rng.nextInt(0, ctx.instruction.enum.length)]};`,

            '\t\tlocal Stack = {};',
            '\t\tlocal Top = -(1);',
            '\t\tlocal VarArg = {};',
            '\t\tlocal Arguments = {...};',
            '\t\tlocal PCount = (Select(Mode, ...) - 1);',
            '\t\tlocal InstructionPoint = Instructions[InitialInstructionPoint];',
            '\t\tlocal lUpValues = ({});',
            `\t\tlocal VMKey = (${rng.nextInt(0, 1000000000)});`,
            '\t\tlocal DecryptConstants = (true);',
        ]).join('\n')}

        for Index = 0, PCount, 1 do
            if (Index >= ParameterCount) then
                VarArg[Index - ParameterCount] = Arguments[Index + 1];
            else
                Stack[Index] = Arguments[Index + 1];
            end;
        end;

        local VarArgs = PCount - ParameterCount + 1;

        while (true) do
            local Instruction = InstructionPoint;
            local Enum = Instruction[OP_ENUM];
            InstructionPoint = Instruction[OP_E];`;

        vm += getString(allIndices);

        vm += `

                    end;
                end);
            end;

            ${this.getLuaGeneration()}

            return Wrap(Deserialize(), {}, GetFEnv())(...);`;

        this.vm = vm;
    }

    // -----------------------------------------------------------------------
    // GenerateHeader: serializes the chunk, compresses, encodes, and emits the
    // Variables/Functions preamble.
    // -----------------------------------------------------------------------

    generateHeader() {
        const ctx = this.ctx;

        const bytes = serialize(this.headChunk, ctx);
        const byteString0 = compressedToString(compress(bytes));

        let byteCodeFormattingTable = '{';
        let pattern = '';
        let byteString = byteString0;

        const mode = this.settings.byteCodeMode;

        if (mode === 'Default' || !ByteCodeModes[mode] || !ByteCodeModes[mode].glyph) {
            byteString = '"PSU|' + byteString + '"';
        } else {
            const modeDef = ByteCodeModes[mode];
            pattern = modeDef.pattern;

            // The original walks the glyph string in code points of the
            // pattern's unit length (2 for most CJK ranges, 1 for BMP, etc.);
            // using [...str] handles surrogate pairs uniformly.
            const glyphs = [...modeDef.glyph];
            for (let i = 0; i < BASE36.length; i++) {
                const glyph = glyphs[i % glyphs.length];
                byteString = byteString.split(BASE36[i]).join(glyph);
                byteCodeFormattingTable += `["${glyph}"]="${BASE36[i]}";`;
            }
            byteString = '[=[PSU|' + byteString + ']=]';
        }

        ctx.byteCode = byteString;

        byteCodeFormattingTable += '}';

        if (mode !== 'Default' && pattern) {
            ctx.formatTable = byteCodeFormattingTable;
            byteCodeFormattingTable = `ByteString = GSub(ByteString, "${pattern}", PSU_FORMAT_TABLE);`;
        } else {
            byteCodeFormattingTable = '';
        }

        // ---- Variables preamble ----

        const toExpr = (value) => this.toExpression(value, 'String');

        this.variables = `

local GetFEnv = ((getfenv) or (function(...) return (_ENV); end));
local Storage, _, Environment = ({}), (""), (GetFEnv(1));

local bit32 = ((Environment[${toExpr('bit32')}]) or (Environment[${toExpr('bit')}]) or ({}));
local BitXOR = (((bit32) and (bit32[${toExpr('bxor')}])) or (function(A, B) local P, C = 1, 0; while ((A > 0) and (B > 0)) do local X, Y = A % 2, B % 2; if X ~= Y then C = C + P; end; A, B, P = (A - X) / 2, (B - Y) / 2, P * 2; end; if A < B then A = B; end; while A > 0 do local X = A % 2; if X > 0 then C = C + P; end; A, P =(A - X) / 2, P * 2; end; return (C); end));

local MOD = (2 ^ 32);
local MODM = (MOD - 1);
local BitSHL, BitSHR, BitAND;

${this.getLuaGeneration()}

${shuffle([
            `local Byte = (_[${toExpr('byte')}]);`,
            `local Character = (_[${toExpr('char')}]);`,
            `local SubString = (_[${toExpr('sub')}]);`,
            `local GSub = (_[${toExpr('gsub')}]);`,
        ]).join('\n')}

${this.getLuaGeneration()}

${shuffle([
            `local RawSet = (Environment[${toExpr('rawset')}]);`,
            `local Pairs = (Environment[${toExpr('pairs')}]);`,
            `local ToNumber = (Environment[${toExpr('tonumber')}]);`,
            `local SetMetaTable = (Environment[${toExpr('setmetatable')}]);`,
            `local Select = (Environment[${toExpr('select')}]);`,
            `local Type = (Environment[${toExpr('type')}]);`,
            `local UnPack = ((Environment[${toExpr('unpack')}]) or (Environment[${toExpr('table')}][${toExpr('unpack')}]));`,
            `local LDExp = ((Environment[${toExpr('math')}][${toExpr('ldexp')}]) or (function(Value, Exponent, ...) return ((Value * 2) ^ Exponent); end));`,
            `local Floor = (Environment[${toExpr('math')}][${toExpr('floor')}]);`,
        ]).join('\n')}

${this.getLuaGeneration()}

${shuffle([
            `BitAND = (bit32[${toExpr('band')}]) or (function(A, B, ...) return (((A + B) - BitXOR(A, B)) / 2); end);`,
            `local BitOR = (bit32[${toExpr('bor')}]) or (function(A, B, ...) return (MODM - BitAND(MODM - A, MODM - B)); end);`,
            `local BitNOT = (bit32[${toExpr('bnot')}]) or (function(A, ...) return (MODM - A); end);`,
            `BitSHL = ((bit32[${toExpr('lshift')}]) or (function(A, B, ...) if (B < 0) then return (BitSHR(A, -(B))); end; return ((A * 2 ^ B) % 2 ^ 32); end));`,
            `BitSHR = ((bit32[${toExpr('rshift')}]) or (function(A, B, ...) if (B < 0) then return (BitSHL(A, -(B))); end; return (Floor(A % 2 ^ 32 / 2 ^ B)); end));`,
        ]).join('\n')}

if ((not (Environment[${toExpr('bit32')}])) and (not (Environment[${toExpr('bit')}])) ) then

${shuffle([
            `bit32[${toExpr('bxor')}] = BitXOR;`,
            `bit32[${toExpr('band')}] = BitAND;`,
            `bit32[${toExpr('bor')}] = BitOR;`,
            `bit32[${toExpr('bnot')}] = BitNOT;`,
            `bit32[${toExpr('lshift')}] = BitSHL;`,
            `bit32[${toExpr('rshift')}] = BitSHR;`,
        ]).join('\n')}

end;

${this.getLuaGeneration()}

${shuffle([
            `local Remove = (Environment[${toExpr('table')}][${toExpr('remove')}]);`,
            `local Insert = (Environment[${toExpr('table')}][${toExpr('insert')}]);`,
            `local Concatenate = (Environment[${toExpr('table')}][${toExpr('concat')}]);`,
            `local Create = (((Environment[${toExpr('table')}][${toExpr('create')}])) or ((function(Size, ...) return ({ UnPack({}, 0, Size); }); end)));`,
        ]).join('\n')}

Environment[${toExpr('bit32')}] = bit32;

local PrimaryXORKey = (${ctx.initialPrimaryXORKey});

${this.getLuaGeneration()}

local F = (#TEXT + 165); local G, Dictionary = ({}), ({}); for H = 0, F - 1 do local Value = Character(H); G[H] = Value; Dictionary[H] = Value; Dictionary[Value] = H; end;
local ByteString, Position = (function(ByteString) local X, Y, Z = Byte(ByteString, 1, 3); if ((X + Y + Z) ~= 248) then PrimaryXORKey = PrimaryXORKey + ${rng.nextInt(0, 256)}; F = F + ${rng.nextInt(0, 256)}; end; ByteString = SubString(ByteString, 5); ${byteCodeFormattingTable} local C, D, E = (""), (""), ({}); local I = 1; local function K() local L = ToNumber(SubString(ByteString, I, I), 36); I = I + 1; local M = ToNumber(SubString(ByteString, I, I + L - 1), 36); I = I + L; return (M); end; C = Dictionary[K()]; E[1] = C; while (I < #ByteString) do local N = K(); if G[N] then D = G[N]; else D = C .. SubString(C, 1, 1); end; G[F] = C .. SubString(D, 1, 1); E[#E + 1], C, F = D, D, F + 1; end; return (Concatenate(E)); end)(PSU_BYTECODE), (#TEXT - 90);`;

        // ---- Functions preamble (bit readers) ----

        this.functions = `

${this.getLuaGeneration()}

${shuffle([
            'local function gBits32() local W, X, Y, Z = Byte(ByteString, Position, Position + 3); W = BitXOR(W, PrimaryXORKey); PrimaryXORKey = W % 256; X = BitXOR(X, PrimaryXORKey); PrimaryXORKey = X % 256; Y = BitXOR(Y, PrimaryXORKey); PrimaryXORKey = Y % 256; Z = BitXOR(Z, PrimaryXORKey); PrimaryXORKey = Z % 256; Position = Position + 4; return ((Z * 16777216) + (Y * 65536) + (X * 256) + W); end;',
            'local function gBits16() local W, X = Byte(ByteString, Position, Position + 2); W = BitXOR(W, PrimaryXORKey); PrimaryXORKey = W % 256; X = BitXOR(X, PrimaryXORKey); PrimaryXORKey = X % 256; Position = Position + 2; return ((X * 256) + W); end;',
            'local function gBits8() local F = BitXOR(Byte(ByteString, Position, Position), PrimaryXORKey); PrimaryXORKey = F % 256; Position = (Position + 1); return (F); end;',
            'local function gBit(Bit, Start, End) if (End) then local R = (Bit / 2 ^ (Start - 1)) % 2 ^ ((End - 1) - (Start - 1) + 1); return (R - (R % 1)); else local P = 2 ^ (Start - 1); return (((Bit % (P + P) >= P) and (1)) or(0)); end; end;',
        ]).join('\n')}

local Mode = ${toExpr('#')}; local function _R(...) return ({...}), Select(Mode, ...); end;`;
    }

    // -----------------------------------------------------------------------
    // BuildScript
    // -----------------------------------------------------------------------

    buildScript() {
        this.generateHeader();
        this.generateDeserializer();
        this.generateVM();

        const ctx = this.ctx;

        if (!this.settings.compressedOutput) {
            this.deserializer = this.replaceNumbers(this.deserializer);
            this.deserializer = this.expandNumberStatements(this.deserializer);
            this.deserializer = 'local function Deserialize(...) ' + this.deserializer + ' return (Deserialize(...)); end;';

            this.variables = this.replaceNumbers(this.variables);
            this.variables = this.expandNumberStatements(this.variables);

            if (this.settings.maximumSecurityEnabled) {
                this.variables += 'local function Calculate(Index, Value, ...)';
                const pairs = [...this.numberEquations.entries()];
                pairs.forEach((pair, i) => {
                    this.variables += `if (Index == ${pair[0]}) then return (${pair[1].writeStatement()});`;
                    if (i < pairs.length - 1) this.variables += 'else';
                });
                this.variables += ' end; end;';
            }

            this.functions = this.replaceNumbers(this.functions);
            this.functions = this.expandNumberStatements(this.functions);
        }

        // C# defines `Calculate' only inside the !CompressedOutput branch, but
        // GenerateVM's FormatEnum emits Calculate(...) calls in BOTH modes when
        // maximum security is on — the original's compressed+maximum output dies
        // at runtime with "attempt to call global 'Calculate' (a nil value)".
        // Emit the definition in compressed mode too (from the same builder-level
        // NumberEquations the call sites use) so --maximum works in default mode.
        if (this.settings.maximumSecurityEnabled && this.settings.compressedOutput) {
            this.variables += 'local function Calculate(Index, Value, ...)';
            const calcPairs = [...this.numberEquations.entries()];
            calcPairs.forEach((pair, i) => {
                this.variables += `if (Index == ${pair[0]}) then return (${pair[1].writeStatement()});`;
                if (i < calcPairs.length - 1) this.variables += 'else';
            });
            this.variables += ' end; end;';
        }

        // CalculateVM is always emitted (RegisterMutation handlers reference it).
        this.variables += 'local function CalculateVM(Index, Value, ...)';
        const ctxPairs = [...ctx.numberEquations.entries()];
        ctxPairs.forEach((pair, i) => {
            this.variables += `if (Index == ${pair[0]}) then return (${pair[1].writeStatement()});`;
            if (i < ctxPairs.length - 1) this.variables += 'else';
        });
        this.variables += ' end; end;';

        // ---- Constant table ----

        let vmTable = '';

        shuffle(this.expressions);

        for (const expression of this.expressions) {
            let index = random(expression.indicies);
            if (index.startsWith('.')) index = index.substring(1);
            // C# writes Expression.Data RAW into the table: string expressions
            // already hold Lua source (e.g. "\109" literals, function sources),
            // numbers are written as-is.
            const data = typeof expression.data === 'number' ? String(expression.data) : expression.data;
            vmTable += `${index}=(${data});`;
        }

        if (!this.settings.compressedOutput) vmTable = this.expandNumberStatements(vmTable);

        let source = 'return (function(T, ...) local TEXT = "This file was obfuscated using PSU Obfuscator 4.0.A | https://www.psu.dev/ & discord.gg/psu"; '
            + this.variables + this.functions + this.deserializer + this.vm;
        source += ` \nend)(({${vmTable}}), ...);`;

        // ---- Placeholder substitution (the LuaSrcDiet step is skipped) ----

        source = source.replace('[.', '[0.');
        source = finalReplaceStrings(source);
        source = source.replace('PSU_BYTECODE', ctx.byteCode).replace('PSU_FORMAT_TABLE', ctx.formatTable || '');

        // ---- Enhanced noise substitution (PremiumScriptBuilder.GenerateCode) ----
        // Each PSU_LUA_GENERATION placeholder is replaced by a randomly chosen
        // noise wrapper (or nothing), exactly like the C# regex loop.
        if (this.settings.enhancedOutput) {
            let searchPosition = 0;
            const placeholder = 'PSU_LUA_GENERATION';
            while (searchPosition < source.length) {
                const idx = source.indexOf(placeholder, searchPosition);
                if (idx === -1) break;
                const replacement = this.generateCode();
                source = source.slice(0, idx) + replacement + source.slice(idx + placeholder.length);
                searchPosition = idx + replacement.length;
            }
        }

        // ---- Maximum-security marker stripping ----
        // The original runs the assembled source through Loretta's
        // VMFormattedLuaCodeSerializer, whose VisitFunctionCall drops calls to
        // PSU_MAX_SECURITY_START/END entirely (it also wraps ~1/3 of calls in
        // PSU_CALL(...) and rewrites operators via the PSU_* helper defs).
        // Porting that whole AST formatter is out of scope; the marker-drop —
        // the part that decides whether the output even loads — is reproduced
        // with an exact-substring removal (the markers only ever appear as the
        // standalone calls this builder emits). The PSU_CALL/operator-wrapper
        // layer is intentionally skipped.
        if (this.settings.maximumSecurityEnabled) {
            source = source.split('PSU_MAX_SECURITY_START()').join('');
            source = source.split('PSU_MAX_SECURITY_END()').join('');
        }

        return source;
    }

    // PremiumScriptBuilder.GenerateCode(): random noise wrapper substituted
    // for each PSU_LUA_GENERATION placeholder in enhanced mode.
    generateCode() {
        if (!this.settings.enhancedOutput) return '';
        switch (rng.nextInt(0, 3)) {
            case 1: return ` do local function _(...) ${generateRandomFile(1, 1)} end; end; `;
            case 0: return ` do local function _(...) ${varArgSpam(1, 1)} end; end; `;
            case 2: return '';
        }
        return '';
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function latin1Bytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
        const cp = str.charCodeAt(i);
        out.push(cp <= 0xff ? cp : 0x3f);
    }
    return out;
}

function formatLuaValue(value) {
    if (value === null || value === undefined) return 'nil';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'number') {
        if (Number.isInteger(value)) return String(value);
        return String(value);
    }
    // String: quote it, escaping quotes/backslashes/newlines.
    let out = '"';
    for (const ch of String(value)) {
        const code = ch.charCodeAt(0);
        if (ch === '"' || ch === '\\') out += '\\' + ch;
        else if (ch === '\n') out += '\\n';
        else if (ch === '\r') out += '\\r';
        else if (code < 32) out += '\\' + code;
        else out += ch;
    }
    return out + '"';
}

function rangeEnd(start, endExclusive) {
    const out = [];
    for (let i = start; i < endExclusive; i++) out.push(i);
    return out;
}