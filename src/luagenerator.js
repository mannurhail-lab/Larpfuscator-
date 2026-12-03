// luagenerator.js — faithful port of Obfuscator/Generation/LuaGenerator.cs
// (namespace LuaGeneration, static class LuaGeneration).
//
// Generates random "noise" Lua code used by EnhancedOutput mode. The C# class
// is STATIC: its state (Variables, Source scratch, ValueLock, the Alphabet/
// Alphanumeric overrides and DEFAULT_VARIABLE_NAME_LENGTH) persists across
// calls, and this port preserves that via module-level state.
//
// Faithfulness notes (all mirror the original exactly):
//   - LOWERCASE contains the original's "abcdefghijklmnnopqrstuvwxyz" typo.
//   - GenerateNumber always produces integers (the C# forces Integer=true;
//     the fractional branch is dead code).
//   - GenerateRandomFile sets Alphabet/Alphanumeric to "_" and leaves them
//     that way for the lifetime of the process.
//   - VarArgSpam sets the static ValueLock and never clears it; afterwards
//     every GetRandomValue call takes the "locked" branch.
//   - The GenerationIntensity parameters of GenerateRandomFile/VarArgSpam are
//     unused by the original (the static GenerationIntensity = 10 drives
//     GenerateBody); only OperatorSpam uses its parameter.
//   - GenerateBody appends to the shared Source scratch, so bodies generated
//     from inside value expressions (GenerateFunction/GetEquation) land in the
//     surrounding chunk ahead of the expression that triggered them. The port
//     reproduces this by mutating the same module-level `source'.
//   - GenerateHexadecimal emits `0x...` literals: valid in Luau/LuaJIT (the
//     original's targets) but NOT in vanilla Lua 5.1. Kept as-is.

import { rng } from './rng.js';

const SYMBOLS = '`~!@#$%^&*()_-+={}|;:<,>.?/';
const UPPERCASE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWERCASE = 'abcdefghijklmnnopqrstuvwxyz'; // sic — original typo ('nn', no 'o')
const NUMBERS = '0123456789';
const HEXADECIMAL = 'ABCDEFabcdef0123456789';
// Characters is initialized ONCE in C# (static field initializer) from the
// original alphabet; later Alphabet mutations do not affect it.
const CHARACTERS = (UPPERCASE + LOWERCASE) + NUMBERS + SYMBOLS;

const OPERATORS = [' + ', ' - ', ' * ', ' / ', ' ^ ', ' % ', ' or ', ' and ', ' == ', ' <= ', ' >= ', ' < ', ' > '];

const DEFAULT_NUMBER_LENGTH = 5;
const MAXIMUM_TABLE_LENGTH = 10;
const MAXIMUM_STRING_LENGTH = 100;
const MAXIMUM_DEPTH = 5;
const MAXIMUM_FUNCTION_DEPTH = 2;

// ---- mutable static state (C#: private static fields) ----
let alphabet = UPPERCASE + LOWERCASE;
let alphanumeric = alphabet + NUMBERS;
let variables = [];          // List<string> Variables
let generationIntensity = 10; // double GenerationIntensity (never mutated)
let source = '';             // string Source (scratch)
let valueLock = null;        // dynamic ValueLock (set by VarArgSpam, never cleared)
let defaultVariableNameLength = 10; // int DEFAULT_VARIABLE_NAME_LENGTH

function removeFirstOccurrence(list, value) {
    const i = list.indexOf(value);
    if (i >= 0) list.splice(i, 1);
}

function generateVariableName(length = 0) {
    if (length <= 0) length = defaultVariableNameLength;
    let s = alphabet[rng.nextInt(0, alphabet.length)];
    for (let i = 0; i < (length - 1); i++) {
        s += alphanumeric[rng.nextInt(0, alphanumeric.length)];
    }
    return s;
}

function generateNumber(length = DEFAULT_NUMBER_LENGTH) {
    // Integer is hard-forced to true in the original; dead fractional branch omitted.
    let s = '';
    for (let i = 0; i < length; i++) s += NUMBERS[rng.nextInt(0, NUMBERS.length)];
    return s;
}

function generateHexadecimal(length = DEFAULT_NUMBER_LENGTH) {
    let s = '0x';
    for (let i = 0; i < length; i++) s += HEXADECIMAL[rng.nextInt(0, HEXADECIMAL.length)];
    return s;
}

function generateString(maximumLength = MAXIMUM_STRING_LENGTH) {
    let s = '';
    for (let i = 0; i < rng.nextInt(1, maximumLength); i++) {
        s += CHARACTERS[rng.nextInt(0, CHARACTERS.length)];
    }
    switch (rng.nextInt(0, 3)) {
        case 0: return '"' + s + '"';
        case 1: return "'" + s + "'";
        case 2: {
            const chunk = '='.repeat(rng.nextInt(0, 10));
            return '[' + chunk + '[' + s + ']' + chunk + ']';
        }
    }
    return s;
}

function generateTable(depth = 0) {
    if (depth > MAXIMUM_DEPTH) return '{}';
    let s = '{';
    for (let i = 0; i < rng.nextInt(0, MAXIMUM_TABLE_LENGTH); i++) {
        switch (rng.nextInt(0, 2)) {
            case 0: s += `${getRandomValue(depth + 1)};`; break;
            case 1: s += `[(${getRandomValue(depth + 1)})] = ${getRandomValue(depth + 1)};`; break;
        }
    }
    return s + '}';
}

function getEquation(depth = 0) {
    let s = getRandomValue(depth + 1) + OPERATORS[rng.nextInt(0, OPERATORS.length)] + getRandomValue(depth + 1);
    if (depth <= MAXIMUM_DEPTH) {
        s += OPERATORS[rng.nextInt(0, OPERATORS.length)] + getEquation(depth + 1);
    }
    return s;
}

function generateFunction(depth = 0) {
    if (depth > MAXIMUM_DEPTH) return '(function(...) return; end)';
    const variableCount = variables.length;
    let s = '(function(';
    const parameters = rng.nextInt(0, 10);
    for (let i = 0; i < parameters; i++) {
        const parameter = generateVariableName();
        s += parameter + ', ';
        variables.push(parameter);
    }
    s += '...)';
    generateBody(depth + 1);
    s += 'return ';
    const r = rng.nextInt(0, 10);
    for (let i = 0; i < r; i++) {
        s += getRandomValue(depth + 1) + (i < (r - 1) ? ', ' : '');
    }
    variables.splice(variableCount, variables.length - variableCount);
    return s + '; end)';
}

// getRandomValue — the C# `lock' parameter is unused; the static ValueLock
// selects the branch. C# switch-with-guards semantics: a case whose `when'
// guard fails falls through to `default' (it does NOT try later cases).
function getRandomValue(depth = 0) {
    let s;
    if (valueLock !== null) {
        const roll = rng.nextInt(0, 11);
        if (roll === 0 && variables.length > 0) s = variables[rng.nextInt(0, variables.length)];
        else if (roll === 7 && depth < MAXIMUM_DEPTH) s = generateTable(depth + 1);
        else if (roll === 8 && depth < MAXIMUM_DEPTH) s = getEquation(depth + 1);
        else if (roll === 9 && depth < MAXIMUM_DEPTH) s = generateFunction(depth + 1);
        else s = alphabet[rng.nextInt(0, alphabet.length)];
    } else if (depth > MAXIMUM_DEPTH) {
        const roll = rng.nextInt(0, 7);
        if (roll === 0 && variables.length > 0) s = variables[rng.nextInt(0, variables.length)];
        else if (roll === 1) s = generateString();
        else if (roll === 2) s = generateNumber();
        else if (roll === 3) s = generateHexadecimal();
        else if (roll === 4) s = '...';
        else if (roll === 5) s = (rng.nextInt(0, 2) === 0) ? 'false' : 'true';
        else if (roll === 6) s = 'nil';
        else s = generateString();
    } else {
        const roll = rng.nextInt(0, 11);
        if (roll === 0 && variables.length > 0) s = variables[rng.nextInt(0, variables.length)];
        else if (roll === 1) s = generateString();
        else if (roll === 2) s = generateNumber();
        else if (roll === 3) s = generateHexadecimal();
        else if (roll === 4) s = '...';
        else if (roll === 5) s = (rng.nextInt(0, 2) === 0) ? 'false' : 'true';
        else if (roll === 6) s = 'nil';
        else if (roll === 7 && depth < MAXIMUM_DEPTH) s = generateTable(depth + 1);
        else if (roll === 8 && depth < MAXIMUM_DEPTH) s = getEquation(depth + 1);
        else if (roll === 9 && depth < MAXIMUM_DEPTH) s = generateFunction(depth + 1);
        else s = generateString();
    }

    if (rng.nextInt(0, 2) === 0) s = '(not ' + s + ')';
    if (rng.nextInt(0, 2) === 0) s = '#' + s + '';
    if (rng.nextInt(0, 2) === 0) s = '(-' + s + ')';
    if (rng.nextInt(0, 2) === 0) s = '(' + s + ')' + '.' + generateVariableName();
    if (rng.nextInt(0, 2) === 0) s = '(' + s + ')' + '()';

    return s;
}

function generateBody(depth = 1) {
    if (depth > MAXIMUM_FUNCTION_DEPTH) return;

    const variableCount = variables.length;

    for (let i = 0; i < generationIntensity - depth; i++) {
        switch (rng.nextInt(0, 6)) {
            case 0: {
                const variableName = generateVariableName();
                source += `local ${variableName} = ${getRandomValue(depth + 1)};`;
                variables.push(variableName);
                break;
            }
            case 1: {
                source += `if (${getEquation(depth + 1)}) then `;
                generateBody(depth + 1);
                source += ' end;';
                break;
            }
            case 2: {
                source += `while (${getEquation(depth + 1)}) do `;
                generateBody(depth + 1);
                source += ' end;';
                break;
            }
            case 3: {
                const variableName = generateVariableName();
                source += `for ${variableName} = ${getEquation(depth + 1)}, ${getEquation(depth + 1)}, ${getEquation(depth + 1)} do `;
                variables.push(variableName);
                generateBody(depth + 1);
                source += ' end;';
                removeFirstOccurrence(variables, variableName); // C# List.Remove(value): first match
                break;
            }
            case 4: {
                const variableName = generateVariableName();
                source += `local function ${variableName}(...) `;
                variables.push(variableName);
                generateBody(depth + 1);
                source += ' end;';
                break;
            }
            // case 5: no-op (C# switch has no case 5)
        }
    }

    variables.splice(variableCount, variables.length - variableCount);
}

export function generateSingleVariable() {
    switch (rng.nextInt(0, 4)) {
        case 0: return `local _ = ${generateNumber()};`;
        case 1: return `local _ = ${generateString()};`;
        case 2: return `local _ = ${generateHexadecimal()};`;
        case 3: return 'local _ = ({});';
    }
    return `local _ = ${generateString()};`;
}

// One shared chunk-generator body (GenerateRandomFile and VarArgSpam are
// identical except for the ValueLock/Alphabet prelude and the trailing Clear).
function spamChunks(iterations) {
    const chunks = [];
    source = '';
    for (let i = 0; i < iterations; i++) {
        source = '';
        switch (rng.nextInt(0, 5)) {
            case 0: {
                const variableName = generateVariableName();
                source += `local ${variableName} = ${getEquation(1)};`;
                variables.push(variableName);
                break;
            }
            case 1: {
                source += `if (${getEquation(1)}) then `;
                generateBody(1);
                source += ' end;';
                break;
            }
            case 2: {
                source += `while (${getEquation(1)}) do `;
                generateBody(1);
                source += ' end;';
                break;
            }
            case 3: {
                const variableName = generateVariableName();
                source += `for ${variableName} = ${getEquation(1)}, ${getEquation(1)}, ${getEquation(1)} do `;
                variables.push(variableName);
                generateBody(1);
                source += ' end;';
                removeFirstOccurrence(variables, variableName);
                break;
            }
            case 4: {
                const variableName = generateVariableName();
                source += `local function ${variableName}(...) `;
                variables.push(variableName);
                generateBody(1);
                source += ' end;';
                break;
            }
        }
        source += '\n';
        chunks.push(source);
    }
    source = '';
    source = chunks.join('');
    return source;
}

export function generateRandomFile(iterations, generationIntensityParam) {
    void generationIntensityParam; // unused by the original; static intensity rules

    alphabet = '_';
    alphanumeric = '_';
    defaultVariableNameLength = 1;

    return spamChunks(iterations);
}

export function varArgSpam(iterations, generationIntensityParam) {
    void generationIntensityParam; // unused by the original

    valueLock = ['...'];           // static; the original never resets it
    // NOTE: Alphabet/Alphanumeric are deliberately NOT reset here (the
    // assignments are commented out in the C# source).
    defaultVariableNameLength = 1;

    const result = spamChunks(iterations);

    variables.length = 0;          // Variables.Clear()

    return result;
}

export function operatorSpam(iterations, intensity) {
    defaultVariableNameLength = 1;

    source = '';

    const chunks = [];

    for (let i = 0; i < iterations; i++) {
        let chunk = '';
        chunk += `local ${generateVariableName(2)} = ${generateVariableName()}`;

        for (let k = 0; k < intensity; k++) {
            chunk += `${OPERATORS[rng.nextInt(0, OPERATORS.length)]}${generateVariableName()}`;
        }

        chunk += ';\n';

        chunks.push(chunk);
    }

    source = chunks.join('');

    variables.length = 0;

    return source;
}