// opcodes.js - Port of Obfuscator.Obfuscation.OpCodes: every VOpCode variant
// with its exact VM handler template (GetObfuscated) and serializer mutation.
//
// The handler strings are embedded verbatim into the generated VM script, so
// they must match the original C# sources character-for-character.

import { OpCode, InstructionType, InstructionConstantType } from './ir.js';

export class VOpCode {
    constructor() {
        this.vIndex = 0;
    }

    isInstruction(_instruction) { throw new Error('not implemented'); }
    getObfuscated(_ctx) { throw new Error('not implemented'); }
    mutate(_instruction) { /* default: no mutation */ }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function constFlagMutate(flag) {
    return function (instruction) {
        instruction.constantType |= flag;
    };
}



// ---------------------------------------------------------------------------
// OpMove
// ---------------------------------------------------------------------------

class VOpMove extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpMove; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = Stack[Instruction[OP_B]];"; }
}

// ---------------------------------------------------------------------------
// OpLoadK
// ---------------------------------------------------------------------------

class VOpLoadK extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpLoadK; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = Constants[Instruction[OP_B]];"; }
    mutate(i) { i.constantType |= InstructionConstantType.RB; }
}

// ---------------------------------------------------------------------------
// OpLoadBool / OpLoadBoolC
// ---------------------------------------------------------------------------

class VOpLoadBool extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpLoadBool && i.c === 0; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = (Instruction[OP_B] ~= 0);"; }
}

class VOpLoadBoolC extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpLoadBool && i.c !== 0; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = (Instruction[OP_B] ~= 0);"; }
    mutate(i) { i.c = 0; }
}

// ---------------------------------------------------------------------------
// OpLoadNil
// ---------------------------------------------------------------------------

class VOpLoadNil extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpLoadNil; }
    getObfuscated() { return "for Index = Instruction[OP_A], Instruction[OP_B] do Stack[Index] = (nil); end;"; }
}

// ---------------------------------------------------------------------------
// Upvalues
// ---------------------------------------------------------------------------

class VOpGetUpValue extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpGetUpValue; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = UpValues[Instruction[OP_B]];"; }
}

class VOpSetUpValue extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpSetUpValue; }
    getObfuscated() { return "UpValues[Instruction[OP_B]] = Stack[Instruction[OP_A]];"; }
}

// ---------------------------------------------------------------------------
// Globals
// ---------------------------------------------------------------------------

class VOpGetGlobal extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpGetGlobal; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = Environment[Constants[Instruction[OP_B]]];"; }
    mutate(i) { i.constantType |= InstructionConstantType.RB; }
}

class VOpSetGlobal extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpSetGlobal; }
    getObfuscated() { return "Environment[Constants[Instruction[OP_B]]] = Stack[Instruction[OP_A]];"; }
    mutate(i) { i.constantType |= InstructionConstantType.RB; }
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

class VOpGetTable extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpGetTable && !i.isConstantC; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = Stack[Instruction[OP_B]][Stack[Instruction[OP_C]]];"; }
}

class VOpGetTableC extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpGetTable && i.isConstantC; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = Stack[Instruction[OP_B]][Constants[Instruction[OP_C]]];"; }
    mutate(i) { i.constantType |= InstructionConstantType.RC; }
}

class VOpSetTable extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpSetTable && !i.isConstantB && !i.isConstantC; }
    getObfuscated() { return "Stack[Instruction[OP_A]][Stack[Instruction[OP_B]]] = Stack[Instruction[OP_C]];"; }
}

class VOpSetTableB extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpSetTable && i.isConstantB && !i.isConstantC; }
    getObfuscated() { return "Stack[Instruction[OP_A]][Constants[Instruction[OP_B]]] = Stack[Instruction[OP_C]];"; }
    mutate(i) { i.constantType |= InstructionConstantType.RB; }
}

class VOpSetTableC extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpSetTable && !i.isConstantB && i.isConstantC; }
    getObfuscated() { return "Stack[Instruction[OP_A]][Stack[Instruction[OP_B]]] = Constants[Instruction[OP_C]];"; }
    mutate(i) { i.constantType |= InstructionConstantType.RC; }
}

class VOpSetTableBC extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpSetTable && i.isConstantB && i.isConstantC; }
    getObfuscated() { return "Stack[Instruction[OP_A]][Constants[Instruction[OP_B]]] = Constants[Instruction[OP_C]];"; }
    mutate(i) { i.constantType |= InstructionConstantType.RB | InstructionConstantType.RC; }
}

// ---------------------------------------------------------------------------
// NewTable
// ---------------------------------------------------------------------------

class VOpNewTableB0 extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpNewTable && i.b === 0; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = Create(256);"; }
}

class VOpNewTableB1 extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpNewTable && i.b === 1; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = ({(nil)});"; }
}

class VOpNewTable extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpNewTable && i.b > 1; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = Create(Instruction[OP_B]);"; }
}

// ---------------------------------------------------------------------------
// Self (method call sugar)
// ---------------------------------------------------------------------------

class VOpSelf extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpSelf && !i.isConstantC; }
    getObfuscated() { return "local A = Instruction[OP_A]; local B = Stack[Instruction[OP_B]]; Stack[A + 1] = B; Stack[A] = B[Stack[Instruction[OP_C]]];"; }
}

class VOpSelfC extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpSelf && i.isConstantC; }
    getObfuscated() { return "local A = Instruction[OP_A]; local B = Stack[Instruction[OP_B]]; Stack[A + 1] = B; Stack[A] = B[Constants[Instruction[OP_C]]];"; }
    mutate(i) { i.constantType |= InstructionConstantType.RC; }
}

// ---------------------------------------------------------------------------
// Arithmetic families (Add, Sub, Mul, Div, Mod, Pow)
// ---------------------------------------------------------------------------

function arithmeticFamily(op, opSym, name) {
    const out = [];

    class Base extends VOpCode {
        isInstruction(i) { return i.opCode === op && !i.isConstantB && !i.isConstantC; }
        getObfuscated() { return `Stack[Instruction[OP_A]] = Stack[Instruction[OP_B]] ${opSym} Stack[Instruction[OP_C]];`; }
    }
    class B extends VOpCode {
        isInstruction(i) { return i.opCode === op && i.isConstantB && !i.isConstantC; }
        getObfuscated() { return `Stack[Instruction[OP_A]] = Constants[Instruction[OP_B]] ${opSym} Stack[Instruction[OP_C]];`; }
        mutate(i) { i.constantType |= InstructionConstantType.RB; }
    }
    class C extends VOpCode {
        isInstruction(i) { return i.opCode === op && !i.isConstantB && i.isConstantC; }
        getObfuscated() { return `Stack[Instruction[OP_A]] = Stack[Instruction[OP_B]] ${opSym} Constants[Instruction[OP_C]];`; }
        mutate(i) { i.constantType |= InstructionConstantType.RC; }
    }
    class BC extends VOpCode {
        isInstruction(i) { return i.opCode === op && i.isConstantB && i.isConstantC; }
        getObfuscated() { return `Stack[Instruction[OP_A]] = Constants[Instruction[OP_B]] ${opSym} Constants[Instruction[OP_C]];`; }
        mutate(i) { i.constantType |= InstructionConstantType.RB | InstructionConstantType.RC; }
    }

    for (const [suffix, cls] of [['', Base], ['B', B], ['C', C], ['BC', BC]]) {
        const inst = new cls();
        Object.defineProperty(inst, 'name', { value: `${name}${suffix}` });
        out.push(inst);
    }
    return out;
}

// ---------------------------------------------------------------------------
// Unary / misc
// ---------------------------------------------------------------------------

class VOpUnm extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpUnm; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = -(Stack[Instruction[OP_B]]);"; }
}

class VOpNot extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpNot; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = (not (Stack[Instruction[OP_B]]));"; }
}

class VOpLen extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpLen; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = #Stack[Instruction[OP_B]];"; }
}

class VOpConcat extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpConcat; }
    getObfuscated() { return "local B = Instruction[OP_B]; local Result = Stack[B]; for Index = B + 1, Instruction[OP_C] do Result = Result .. Stack[Index]; end; Stack[Instruction[OP_A]] = Result;"; }
}

// ---------------------------------------------------------------------------
// Jump
// ---------------------------------------------------------------------------

class VOpJump extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpJump; }
    getObfuscated() { return "InstructionPoint = Instruction[OP_B];"; }
    mutate(i) { i.b = i.chunk.instructionMap.get(i.references[0]); }
}

// ---------------------------------------------------------------------------
// Comparison families: Eq (jump when ~=), Lt (jump when >=), Le (jump when >),
// Gt (OpLt with A != 1 flag: jump when <)
// ---------------------------------------------------------------------------

function comparisonFamilies() {
    const out = [];

    // --- OpEq: handler jumps when the values are NOT equal ---
    {
        const mutBase = (i) => {
            i.isConstantA = false; i.isConstantB = false; i.isConstantC = false;
            i.a = i.b; i.b = i.chunk.instructionMap.get(i.references[2]);
            i.instructionType = InstructionType.AsBxC;
        };
        const mutB = (i) => {
            i.isConstantA = true; i.isConstantB = false; i.isConstantC = false;
            i.a = i.b; i.b = i.chunk.instructionMap.get(i.references[2]);
            i.instructionType = InstructionType.AsBxC; i.constantType |= InstructionConstantType.RA;
        };
        const mutC = (i) => {
            i.isConstantA = false; i.isConstantB = false; i.isConstantC = true;
            i.a = i.b; i.b = i.chunk.instructionMap.get(i.references[2]);
            i.instructionType = InstructionType.AsBxC; i.constantType |= InstructionConstantType.RC;
        };
        const mutBC = (i) => {
            i.isConstantA = true; i.isConstantB = false; i.isConstantC = true;
            i.a = i.b; i.b = i.chunk.instructionMap.get(i.references[2]);
            i.instructionType = InstructionType.AsBxC; i.constantType |= InstructionConstantType.RA | InstructionConstantType.RC;
        };

        class Eq0 extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpEq && i.a === 0 && !i.isConstantB && !i.isConstantC; }
            getObfuscated() { return "if (Stack[Instruction[OP_A]] ~= Stack[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutBase(i); }
        }
        class EqB extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpEq && i.a === 0 && i.isConstantB && !i.isConstantC; }
            getObfuscated() { return "if (Constants[Instruction[OP_A]] ~= Stack[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutB(i); }
        }
        class EqC extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpEq && i.a === 0 && !i.isConstantB && i.isConstantC; }
            getObfuscated() { return "if (Stack[Instruction[OP_A]] ~= Constants[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutC(i); }
        }
        class EqBC extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpEq && i.a === 0 && i.isConstantB && i.isConstantC; }
            getObfuscated() { return "if (Constants[Instruction[OP_A]] ~= Constants[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutBC(i); }
        }
        out.push(new Eq0(), new EqB(), new EqC(), new EqBC());
    }

    // --- OpLt (A == 0): handler jumps when NOT (a < b), i.e. a >= b ---
    {
        class Lt0 extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLt && i.a === 0 && !i.isConstantB && !i.isConstantC; }
            getObfuscated() { return "if (Stack[Instruction[OP_A]] >= Stack[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutLt(i); }
        }
        class LtB extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLt && i.a === 0 && i.isConstantB && !i.isConstantC; }
            getObfuscated() { return "if (Constants[Instruction[OP_A]] >= Stack[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutLtB(i); }
        }
        class LtC extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLt && i.a === 0 && !i.isConstantB && i.isConstantC; }
            getObfuscated() { return "if (Stack[Instruction[OP_A]] >= Constants[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutLtC(i); }
        }
        class LtBC extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLt && i.a === 0 && i.isConstantB && i.isConstantC; }
            getObfuscated() { return "if (Constants[Instruction[OP_A]] >= Constants[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutLtBC(i); }
        }
        out.push(new Lt0(), new LtB(), new LtC(), new LtBC());
    }

    // --- OpLe (A == 0): handler jumps when NOT (a <= b), i.e. a > b ---
    {
        class Le0 extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLe && i.a === 0 && !i.isConstantB && !i.isConstantC; }
            getObfuscated() { return "if (Stack[Instruction[OP_A]] > Stack[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutLe(i); }
        }
        class LeB extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLe && i.a === 0 && i.isConstantB && !i.isConstantC; }
            getObfuscated() { return "if (Constants[Instruction[OP_A]] > Stack[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutLeB(i); }
        }
        class LeC extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLe && i.a === 0 && !i.isConstantB && i.isConstantC; }
            getObfuscated() { return "if (Stack[Instruction[OP_A]] > Constants[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutLeC(i); }
        }
        class LeBC extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLe && i.a === 0 && i.isConstantB && i.isConstantC; }
            getObfuscated() { return "if (Constants[Instruction[OP_A]] > Constants[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutLeBC(i); }
        }
        out.push(new Le0(), new LeB(), new LeC(), new LeBC());
    }

    // --- OpGt: OpLt with A != 0, handler jumps when a < b ---
    {
        class Gt extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLt && i.a !== 0 && !i.isConstantB && !i.isConstantC; }
            getObfuscated() { return "if (Stack[Instruction[OP_A]] < Stack[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutGt(i, false, false); }
        }
        class GtB extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLt && i.a !== 0 && i.isConstantB && !i.isConstantC; }
            getObfuscated() { return "if (Constants[Instruction[OP_A]] < Stack[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutGt(i, true, false); }
        }
        class GtC extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLt && i.a !== 0 && !i.isConstantB && i.isConstantC; }
            getObfuscated() { return "if (Stack[Instruction[OP_A]] < Constants[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutGt(i, false, true); }
        }
        class GtBC extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLt && i.a !== 0 && i.isConstantB && i.isConstantC; }
            getObfuscated() { return "if (Constants[Instruction[OP_A]] < Constants[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutGt(i, true, true); }
        }
        out.push(new Gt(), new GtB(), new GtC(), new GtBC());
    }

    // --- OpNe: OpEq with A != 0, handler jumps when a == b ---
    {
        class Ne extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpEq && i.a !== 0 && !i.isConstantB && !i.isConstantC; }
            getObfuscated() { return "if (Stack[Instruction[OP_A]] == Stack[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutGt(i, false, false); }
        }
        class NeB extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpEq && i.a !== 0 && i.isConstantB && !i.isConstantC; }
            getObfuscated() { return "if (Constants[Instruction[OP_A]] == Stack[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutGt(i, true, false); }
        }
        class NeC extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpEq && i.a !== 0 && !i.isConstantB && i.isConstantC; }
            getObfuscated() { return "if (Stack[Instruction[OP_A]] == Constants[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutGt(i, false, true); }
        }
        class NeBC extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpEq && i.a !== 0 && i.isConstantB && i.isConstantC; }
            getObfuscated() { return "if (Constants[Instruction[OP_A]] == Constants[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutGt(i, true, true); }
        }
        out.push(new Ne(), new NeB(), new NeC(), new NeBC());
    }

    // --- OpGe: OpLe with A != 0, handler jumps when a <= b ---
    {
        class Ge extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLe && i.a !== 0 && !i.isConstantB && !i.isConstantC; }
            getObfuscated() { return "if (Stack[Instruction[OP_A]] <= Stack[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutGt(i, false, false); }
        }
        class GeB extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLe && i.a !== 0 && i.isConstantB && !i.isConstantC; }
            getObfuscated() { return "if (Constants[Instruction[OP_A]] <= Stack[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutGt(i, true, false); }
        }
        class GeC extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLe && i.a !== 0 && !i.isConstantB && i.isConstantC; }
            getObfuscated() { return "if (Stack[Instruction[OP_A]] <= Constants[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutGt(i, false, true); }
        }
        class GeBC extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpLe && i.a !== 0 && i.isConstantB && i.isConstantC; }
            getObfuscated() { return "if (Constants[Instruction[OP_A]] <= Constants[Instruction[OP_C]]) then InstructionPoint = Instruction[OP_B]; end;"; }
            mutate(i) { mutGt(i, true, true); }
        }
        out.push(new Ge(), new GeB(), new GeC(), new GeBC());
    }

    return out;
}

// Shared mutation helpers for Lt/Le families (identical shape to Eq's).
function mutLt(i) { i.isConstantA = false; i.isConstantB = false; i.isConstantC = false; i.a = i.b; i.b = i.chunk.instructionMap.get(i.references[2]); i.instructionType = InstructionType.AsBxC; }
function mutLtB(i) { i.isConstantA = true; i.isConstantB = false; i.isConstantC = false; i.a = i.b; i.b = i.chunk.instructionMap.get(i.references[2]); i.instructionType = InstructionType.AsBxC; i.constantType |= InstructionConstantType.RA; }
function mutLtC(i) { i.isConstantA = false; i.isConstantB = false; i.isConstantC = true; i.a = i.b; i.b = i.chunk.instructionMap.get(i.references[2]); i.instructionType = InstructionType.AsBxC; i.constantType |= InstructionConstantType.RC; }
function mutLtBC(i) { i.isConstantA = true; i.isConstantB = false; i.isConstantC = true; i.a = i.b; i.b = i.chunk.instructionMap.get(i.references[2]); i.instructionType = InstructionType.AsBxC; i.constantType |= InstructionConstantType.RA | InstructionConstantType.RC; }

function mutLe(i) { mutLt(i); }
function mutLeB(i) { mutLtB(i); }
function mutLeC(i) { mutLtC(i); }
function mutLeBC(i) { mutLtBC(i); }

function mutGt(i, constB, constC) {
    i.isConstantA = constB; i.isConstantB = false; i.isConstantC = constC;
    i.a = i.b; i.b = i.chunk.instructionMap.get(i.references[2]);
    i.instructionType = InstructionType.AsBxC;
    if (constB) i.constantType |= InstructionConstantType.RA;
    if (constC) i.constantType |= InstructionConstantType.RC;
}

// ---------------------------------------------------------------------------
// Test / TestSet
// ---------------------------------------------------------------------------

class VOpTest extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpTest && i.c === 0; }
    getObfuscated() { return "if (not (Stack[Instruction[OP_A]])) then InstructionPoint = Instruction[OP_B]; end;"; }
    mutate(i) { i.b = i.chunk.instructionMap.get(i.references[2]); i.instructionType = InstructionType.AsBxC; }
}

class VOpTestC extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpTest && i.c !== 0; }
    getObfuscated() { return "if (Stack[Instruction[OP_A]]) then InstructionPoint = Instruction[OP_B]; end;"; }
    mutate(i) { i.b = i.chunk.instructionMap.get(i.references[2]); i.instructionType = InstructionType.AsBxC; }
}

class VOpTestSet extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpTestSet && i.c === 0; }
    getObfuscated() { return "local B = Stack[Instruction[OP_C]]; if (not (B)) then Stack[Instruction[OP_A]] = B; InstructionPoint = Instruction[OP_B]; end;"; }
    mutate(i) { i.c = i.b; i.b = i.chunk.instructionMap.get(i.references[2]); i.instructionType = InstructionType.AsBxC; }
}

class VOpTestSetC extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpTestSet && i.c !== 0; }
    getObfuscated() { return "local B = Stack[Instruction[OP_C]]; if (B) then Stack[Instruction[OP_A]] = B; InstructionPoint = Instruction[OP_B]; end;"; }
    mutate(i) { i.c = i.b; i.b = i.chunk.instructionMap.get(i.references[2]); i.instructionType = InstructionType.AsBxC; }
}

// ---------------------------------------------------------------------------
// TForLoop (generic for)
// ---------------------------------------------------------------------------

class VOpTForLoop extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpTForLoop; }
    getObfuscated() { return "local A = Instruction[OP_A]; local C = Instruction[OP_C]; local D = A + 2; local Result = ({ Stack[A](Stack[A + 1], Stack[D]); }); for Index = 1, C do Stack[D + Index] = Result[Index]; end; local R = Result[1]; if (R) then Stack[D] = R; InstructionPoint = Instruction[OP_B]; end;"; }
    mutate(i) { i.b = i.chunk.instructionMap.get(i.references[2]); i.instructionType = InstructionType.AsBxC; }
}

// ---------------------------------------------------------------------------
// Call (16 operand-shape variants)
// ---------------------------------------------------------------------------

const CALL_VARIANTS = [
    // [name, match(b,c), handler, mutate]
    ['OpCall', (b, c) => b > 2 && c > 2,
        "local A = Instruction[OP_A]; local Results = ({ Stack[A](UnPack(Stack, A + 1, Instruction[OP_B])) }); local Limit = Instruction[OP_C]; local K = 0; for I = A, Limit, 1 do K = K + 1; Stack[I] = Results[K]; end; for I = Limit + 1, StackSize do Stack[I] = nil; end;",
        (i) => { i.b += i.a - 1; i.c += i.a - 2; }],

    ['OpCallB2', (b, c) => b === 2 && c > 2,
        "local A = Instruction[OP_A]; local Results = { Stack[A](Stack[A + 1]) }; local Limit = Instruction[OP_C]; local K = 0; for I = A, Limit do K = K + 1; Stack[I] = Results[K]; end; for I = Limit + 1, StackSize do Stack[I] = nil; end;",
        (i) => { i.c += i.a - 2; i.b = 0; }],

    ['OpCallB0', (b, c) => b === 0 && c > 2,
        "local A = Instruction[OP_A]; local Results = ({ Stack[A](UnPack(Stack, A + 1, Top)) }); local Limit = Instruction[OP_C]; local K = 0; for I = A, Limit do K = K + 1; Stack[I] = Results[K]; end; for I = Limit + 1, StackSize do Stack[I] = nil; end;",
        (i) => { i.c += i.a - 2; i.b = 0; }],

    ['OpCallB1', (b, c) => b === 1 && c > 2,
        "local A = Instruction[OP_A]; local Results = { Stack[A]() }; local Limit = Instruction[OP_C]; local K = 0; for I = A, Limit do K = K + 1; Stack[I] = Results[K]; end; for I = Limit + 1, StackSize do Stack[I] = nil; end;",
        (i) => { i.c += i.a - 2; i.b = 0; }],

    ['OpCallC0', (b, c) => b > 2 && c === 0,
        "local A = Instruction[OP_A]; local Results, Limit = _R(Stack[A](UnPack(Stack, A + 1, Instruction[OP_B]))); Top = Limit + A - 1; local K = 0; for I = A, Top do K = K + 1; Stack[I] = Results[K]; end;",
        (i) => { i.b += i.a - 1; i.c = 0; }],

    ['OpCallC0B2', (b, c) => b === 2 && c === 0,
        "local A = Instruction[OP_A]; local Results, Limit = _R(Stack[A](Stack[A + 1])); Top = Limit + A - 1; local K = 0; for I = A, Top do K = K + 1; Stack[I] = Results[K]; end;",
        (i) => { i.b = 0; i.c = 0; }],

    ['OpCallC1', (b, c) => b > 2 && c === 1,
        "local A = Instruction[OP_A]; Stack[A](UnPack(Stack, A + 1, Instruction[OP_B])); for I = A + 1, StackSize do Stack[I] = nil; end;",
        (i) => { i.b += i.a - 1; i.c = 0; }],

    ['OpCallC1B2', (b, c) => b === 2 && c === 1,
        "local A = Instruction[OP_A]; Stack[A](Stack[A + 1]); for I = A, StackSize do Stack[I] = nil; end;",
        (i) => { i.b = 0; i.c = 0; }],

    ['OpCallB0C0', (b, c) => b === 0 && c === 0,
        "local A = Instruction[OP_A]; local Results, Limit = _R(Stack[A](UnPack(Stack, A + 1, Top))); Top = Limit + A - 1; local K = 0; for I = A, Top do K = K + 1; Stack[I] = Results[K]; end; for I = Top + 1, StackSize do Stack[I] = nil; end;",
        (i) => { i.b = 0; i.c = 0; }],

    ['OpCallB0C1', (b, c) => b === 0 && c === 1,
        "local A = Instruction[OP_A]; Stack[A](UnPack(Stack, A + 1, Top)); for I = A + 1, Top do Stack[I] = nil; end;",
        (i) => { i.b = 0; i.c = 0; }],

    ['OpCallB1C0', (b, c) => b === 1 && c === 0,
        "local A = Instruction[OP_A]; local Results, Limit = _R(Stack[A]()); Top = Limit + A - 1; local K = 0; for I = A, Top do K = K + 1; Stack[I] = Results[K]; end; for I = Top + 1, StackSize do Stack[I] = nil; end;",
        (i) => { i.b = 0; i.c = 0; }],

    ['OpCallB1C1', (b, c) => b === 1 && c === 1,
        "Stack[Instruction[OP_A]]();",
        (i) => { i.b = 0; i.c = 0; }],

    ['OpCallC2', (b, c) => b > 2 && c === 2,
        "local A = Instruction[OP_A]; Stack[A] = Stack[A](UnPack(Stack, A + 1, Instruction[OP_B])); for I = A + 1, StackSize do Stack[I] = nil; end;",
        (i) => { i.b += i.a - 1; i.c = 0; }],

    ['OpCallC2B2', (b, c) => b === 2 && c === 2,
        "local A = Instruction[OP_A]; Stack[A] = Stack[A](Stack[A + 1]); for I = A + 1, StackSize do Stack[I] = nil; end;",
        (i) => { i.b = 0; i.c = 0; }],

    ['OpCallB0C2', (b, c) => b === 0 && c === 2,
        "local A = Instruction[OP_A]; Stack[A] = Stack[A](UnPack(Stack, A + 1, Top)); for I = A + 1, Top do Stack[I] = nil; end;",
        (i) => { i.b = 0; i.c = 0; }],

    ['OpCallB1C2', (b, c) => b === 1 && c === 2,
        "local A = Instruction[OP_A]; Stack[A] = Stack[A]();",
        (i) => { i.b = 0; i.c = 0; }],
];

// ---------------------------------------------------------------------------
// TailCall
// ---------------------------------------------------------------------------

const TAILCALL_VARIANTS = [
    ['OpTailCall', (b) => b > 1,
        "local A = Instruction[OP_A]; do return Stack[A](UnPack(Stack, A + 1, Instruction[OP_B])) end;",
        (i) => { i.b += i.a - 1; }],

    ['OpTailCallB0', (b) => b === 0,
        "local A = Instruction[OP_A]; do return Stack[A](UnPack(Stack, A + 1, Top)) end;",
        (i) => { i.b = 0; }],

    ['OpTailCallB1', (b) => b === 1,
        "do return Stack[Instruction[OP_A]](); end;",
        (i) => { i.b = 0; }],
];

// ---------------------------------------------------------------------------
// Return
// ---------------------------------------------------------------------------

const RETURN_VARIANTS = [
    ['OpReturn', (b) => b > 3,
        "local A = Instruction[OP_A]; do return UnPack(Stack, A, A + Instruction[OP_B]) end;",
        (i) => { i.b -= 2; }],

    ['OpReturnB2', (b) => b === 2,
        "do return (Stack[Instruction[OP_A]]); end;",
        (i) => { i.b = 0; }],

    ['OpReturnB3', (b) => b === 3,
        "local A = Instruction[OP_A]; do return (Stack[A]), (Stack[A + 1]); end;",
        (i) => { i.b = 0; }],

    ['OpReturnB0', (b) => b === 0,
        "local A = Instruction[OP_A]; do return UnPack(Stack, A, Top); end;",
        (i) => { i.b = 0; }],

    ['OpReturnB1', (b) => b === 1,
        "do return; end;",
        (i) => { i.b = 0; }],
];

// ---------------------------------------------------------------------------
// For loops
// ---------------------------------------------------------------------------

class VOpForLoop extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpForLoop; }
    getObfuscated() { return "local A = Instruction[OP_A]; local Step = Stack[A + 2]; local Index = Stack[A] + Step; Stack[A] = Index; if (Step > 0) then if (Index <= Stack[A + 1]) then InstructionPoint = Instruction[OP_B]; Stack[A + 3] = Index; end; elseif (Index >= Stack[A+1]) then InstructionPoint = Instruction[OP_B]; Stack[A + 3] = Index; end;"; }
    mutate(i) { i.b = i.chunk.instructionMap.get(i.references[0]); }
}

class VOpForPrep extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpForPrep; }
    getObfuscated() { return "local A = Instruction[OP_A]; Stack[A] = 0 + (Stack[A]); Stack[A + 1] = 0 + (Stack[A + 1]); Stack[A + 2] = 0 + (Stack[A + 2]); local Index = Stack[A]; local Step = Stack[A + 2]; if (Step > 0) then if (Index > Stack[A + 1]) then InstructionPoint = Instruction[OP_B]; else Stack[A + 3] = Index; end; elseif (Index < Stack[A + 1]) then InstructionPoint = Instruction[OP_B]; else Stack[A + 3] = Index; end;"; }
    mutate(i) { i.b = i.chunk.instructionMap.get(i.references[0]); }
}

// ---------------------------------------------------------------------------
// SetList
// ---------------------------------------------------------------------------

class VOpSetList extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpSetList && i.b !== 0 && i.c !== 0; }
    getObfuscated() { return "local A = Instruction[OP_A]; local B = Instruction[OP_B]; local Offset = 50 * (Instruction[OP_C] - 1); local T = Stack[A]; local Count = 0; for Index = A + 1, B do T[Offset + Count + 1] = Stack[A + (Index - A)]; Count = Count + 1; end;"; }
    mutate(i) { i.b += i.a; }
}

class VOpSetListB0 extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpSetList && i.b === 0 && i.c !== 0; }
    getObfuscated() { return "local A = Instruction[OP_A]; local Table = Stack[A]; local Count, Offset = 0, 50 * (Instruction[OP_C] - 1); for Index = A + 1, Top, 1 do Table[Offset + Count + 1] = Stack[Index]; Count = Count + 1; end;"; }
}

class VOpSetListC0 extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpSetList && i.c === 0; }
    getObfuscated() { return "local A = Instruction[OP_A]; local Table = Stack[A]; local Count, Offset = 0, 50 * (Instruction[OP_C] - 1); for Index = A + 1, Instruction[OP_B], 1 do Table[Offset + Count + 1] = Stack[Index]; Count = Count + 1; end;"; }
}

// ---------------------------------------------------------------------------
// Close
// ---------------------------------------------------------------------------

class VOpClose extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpClose; }
    getObfuscated() { return "local A = Instruction[OP_A]; local Close = {}; for Index = 1, #lUpValues, 1 do local List = lUpValues[Index]; for Index = 0, #List, 1 do local UpValue = List[Index]; local oStack = UpValue[1]; local Position = UpValue[2]; if ((oStack == Stack) and (Position >= A)) then Close[Position] = oStack[Position]; UpValue[1] = Close; end; end; end;"; }
}

// ---------------------------------------------------------------------------
// Closure
// ---------------------------------------------------------------------------

class VOpClosure extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpClosure && i.references[0] && i.references[0].upValueCount > 0; }
    getObfuscated() { return "local Function = Functions[Instruction[OP_B]]; local fUpValues = Instruction[OP_D]; local Indexes = {}; local nUpValues = SetMetaTable({}, { __index = function(_, Key) local UpValue = Indexes[Key]; return (UpValue[1][UpValue[2]]); end, __newindex = function(_, Key, Value) local UpValue = Indexes[Key]; UpValue[1][UpValue[2]] = Value; end; }); for Index = 1, Instruction[OP_C], 1 do local UpValue = fUpValues[Index]; if (UpValue[0] == 0) then Indexes[Index - 1] = ({ Stack, UpValue[1] }); else Indexes[Index - 1] = ({ UpValues, UpValue[1] }); end; lUpValues[#lUpValues + 1] = Indexes; end; Stack[Instruction[OP_A]] = Wrap(Function, nUpValues, Environment);"; }
    mutate(i) { i.instructionType = InstructionType.Closure; i.c = i.chunk.chunks[i.b].upValueCount; }
}

class VOpClosureNU extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpClosure && (!i.references[0] || i.references[0].upValueCount === 0); }
    getObfuscated() { return "Stack[Instruction[OP_A]] = Wrap(Functions[Instruction[OP_B]], (nil), Environment);"; }
}

// ---------------------------------------------------------------------------
// VarArg
// ---------------------------------------------------------------------------

class VOpVarArg extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpVarArg && i.b !== 0; }
    getObfuscated() { return "local A = Instruction[OP_A]; local B = Instruction[OP_B]; for Index = 1, B, 1 do Stack[A + Index - 1] = VarArg[Index - 1]; end;"; }
}

class VOpVarArgB0 extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpVarArg && i.b === 0; }
    getObfuscated() { return "local A = Instruction[OP_A]; Top = A + VarArgs - 1; for Index = 0, VarArgs do Stack[A + Index] = VarArg[Index]; end; for I = Top + 1, StackSize do Stack[I] = nil; end;"; }
}

// ---------------------------------------------------------------------------
// Custom opcodes
// ---------------------------------------------------------------------------

// C# NoOpCode.IsInstruction => OpCode == OpCode.None (the void instruction)
class VNoOpCode extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.None; }
    getObfuscated() { return ""; }
}

class VOpCustom extends VOpCode {
    constructor() {
        super();
        this.obfuscated = "";
    }
    isInstruction() { return false; }
    getObfuscated() { return this.obfuscated; }
}

class VOpDynamicJump extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpDynamicJump; }
    getObfuscated() { return "InstructionPoint = Stack[Instruction[OP_A]];"; }
}

class VOpGetStack extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpGetStack; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = Stack;"; }
}

class VOpLoadJump extends VOpCode {
    isInstruction(i) { return i.opCode === OpCode.OpLoadJump; }
    getObfuscated() { return "Stack[Instruction[OP_A]] = Instruction[OP_B];"; }
    mutate(i) { i.b = i.chunk.instructionMap.get(i.references[0]); i.instructionType = InstructionType.AsBx; }
}

// ---------------------------------------------------------------------------
// OpSuperOperator
//
// NOTE: The original C# version of this class was non-functional (constituent
// instructions were serialized individually with their own dispatch enums
// while the combined handler was never reached). This port implements the
// intended behavior: the SuperOperators pass merges consecutive
// straight-line instructions into ONE record whose operands live in the
// custom data list (D), and this handler inlines every constituent's code
// with operand references substituted to D slots.
// ---------------------------------------------------------------------------

class VOpSuperOperator extends VOpCode {
    constructor() {
        super();
        this.instructions = [];   // constituent instructions
        this.virtuals = [];       // their virtual opcodes
        this.isWritten = false;
    }

    isInstruction() { return false; }

    // Builds the merged handler text.
    buildObfuscated() {
        let out = "";
        for (let i = 0; i < this.instructions.length; i++) {
            const instruction = this.instructions[i];
            const virtual = this.virtuals[i];

            instruction.updateRegisters();
            if (!instruction.customInstructionData.mutated) {
                if (virtual) virtual.mutate(instruction);
            }
            instruction.customInstructionData.mutated = true;

            out += formatVMHandleString(virtual.getObfuscated(null)) + ' Instruction = Instruction[OP_E]; ';

            // C# sets WrittenVIndex = 0 for each constituent instruction so
            // the serializer emits it as the (now meaningless) vanilla None
            // opcode with operands cleared by the super operator.
            instruction.writtenVIndex = 0;
        }
        return out + " Instruction = Instruction[OP_E]; ";
    }

    getObfuscated() { return this.buildObfuscated(); }
}

// Strips the redundant Constants[] wrapper from handler templates: the VM
// deserializer already replaces flagged operands with their constant values.
export function formatVMHandleString(obfuscated) {
    return obfuscated
        .split('Constants[Instruction[OP_A]]').join('Instruction[OP_A]')
        .split('Constants[Instruction[OP_B]]').join('Instruction[OP_B]')
        .split('Constants[Instruction[OP_C]]').join('Instruction[OP_C]');
}

// ---------------------------------------------------------------------------
// Factory: all virtual opcodes in a deterministic order
// ---------------------------------------------------------------------------

export function createAllVirtuals() {
    const virtuals = [
        new VOpMove(),
        new VOpLoadK(),
        new VOpLoadBool(),
        new VOpLoadBoolC(),
        new VOpLoadNil(),
        new VOpGetUpValue(),
        new VOpSetUpValue(),
        new VOpGetGlobal(),
        new VOpSetGlobal(),
        new VOpGetTable(),
        new VOpGetTableC(),
        new VOpSetTable(),
        new VOpSetTableB(),
        new VOpSetTableC(),
        new VOpSetTableBC(),
        new VOpNewTableB0(),
        new VOpNewTableB1(),
        new VOpNewTable(),
        new VOpSelf(),
        new VOpSelfC(),
        ...arithmeticFamily(OpCode.OpAdd, '+', 'OpAdd'),
        ...arithmeticFamily(OpCode.OpSub, '-', 'OpSub'),
        ...arithmeticFamily(OpCode.OpMul, '*', 'OpMul'),
        ...arithmeticFamily(OpCode.OpDiv, '/', 'OpDiv'),
        ...arithmeticFamily(OpCode.OpMod, '%', 'OpMod'),
        ...arithmeticFamily(OpCode.OpPow, '^', 'OpPow'),
        new VOpUnm(),
        new VOpNot(),
        new VOpLen(),
        new VOpConcat(),
        new VOpJump(),
        ...comparisonFamilies(),
        new VOpTest(),
        new VOpTestC(),
        new VOpTestSet(),
        new VOpTestSetC(),
        new VOpTForLoop(),
    ];

    for (const [name, match, handler, mutate] of CALL_VARIANTS) {
        const inst = new (class extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpCall && match(i.b, i.c); }
            getObfuscated() { return handler; }
            mutate(i) { mutate(i); }
        })();
        Object.defineProperty(inst, 'name', { value: name });
        virtuals.push(inst);
    }

    for (const [name, match, handler, mutate] of TAILCALL_VARIANTS) {
        const inst = new (class extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpTailCall && match(i.b); }
            getObfuscated() { return handler; }
            mutate(i) { mutate(i); }
        })();
        Object.defineProperty(inst, 'name', { value: name });
        virtuals.push(inst);
    }

    for (const [name, match, handler, mutate] of RETURN_VARIANTS) {
        const inst = new (class extends VOpCode {
            isInstruction(i) { return i.opCode === OpCode.OpReturn && match(i.b); }
            getObfuscated() { return handler; }
            mutate(i) { mutate(i); }
        })();
        Object.defineProperty(inst, 'name', { value: name });
        virtuals.push(inst);
    }

    virtuals.push(
        new VOpForLoop(),
        new VOpForPrep(),
        new VOpSetList(),
        new VOpSetListB0(),
        new VOpSetListC0(),
        new VOpClose(),
        new VOpClosure(),
        new VOpClosureNU(),
        new VOpVarArg(),
        new VOpVarArgB0(),
        new VNoOpCode(),
        new VOpDynamicJump(),
        new VOpGetStack(),
        new VOpLoadJump(),
        // C# reflection instantiates every VOpCode subclass, incl. SuperOperator
        new VOpSuperOperator(),
    );

    return virtuals;
}

export {
    VOpCustom,
    VOpSuperOperator,
    VOpGetStack,
    VOpDynamicJump,
    VOpLoadJump,
    VNoOpCode,
};