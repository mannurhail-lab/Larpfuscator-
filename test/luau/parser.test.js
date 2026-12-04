// test/luau/parser.test.js
// Unit test lengkap untuk Tahap 2: Luau Parser & AST

import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, NodeType, LuauParseError } from '../../src/luau/parser/index.js';

test('Local statements, multi-assignment, and Luau compound assignments', () => {
    const ast = parse(`
        local a: number, b = 1, 2
        a, b = b, a
        a += 10
        a //= 2
        local s = "hi"
        s ..= "!"
    `);

    assert.equal(ast.type, NodeType.Chunk);
    assert.equal(ast.body.length, 6);

    const [loc, assign, addAssign, floorAssign, , concatAssign] = ast.body;
    assert.equal(loc.type, NodeType.LocalStatement);
    assert.equal(loc.variables.length, 2);
    assert.equal(loc.variables[0].name, 'a');
    assert.equal(loc.variables[0].typeAnnotation.name, 'number');
    assert.equal(loc.init.length, 2);

    assert.equal(assign.type, NodeType.AssignmentStatement);
    assert.equal(assign.targets.length, 2);
    assert.equal(assign.values.length, 2);

    assert.equal(addAssign.type, NodeType.CompoundAssignmentStatement);
    assert.equal(addAssign.operator, '+=');
    assert.equal(floorAssign.operator, '//=');
    assert.equal(concatAssign.operator, '..=');
});

test('Operator precedence & associativity (-2^3, 2^3^2, a..b..c, -a::T, a::T+b)', () => {
    // -2 ^ 3 -> -(2 ^ 3)
    const powUnary = parse('return -2 ^ 3').body[0].values[0];
    assert.equal(powUnary.type, NodeType.UnaryExpression);
    assert.equal(powUnary.operator, '-');
    assert.equal(powUnary.argument.type, NodeType.BinaryExpression);
    assert.equal(powUnary.argument.operator, '^');

    // 2 ^ 3 ^ 2 -> 2 ^ (3 ^ 2)
    const powAssoc = parse('return 2 ^ 3 ^ 2').body[0].values[0];
    assert.equal(powAssoc.operator, '^');
    assert.equal(powAssoc.left.value, 2);
    assert.equal(powAssoc.right.operator, '^');
    assert.equal(powAssoc.right.left.value, 3);
    assert.equal(powAssoc.right.right.value, 2);

    // a .. b .. c -> a .. (b .. c)
    const concatAssoc = parse('return a .. b .. c').body[0].values[0];
    assert.equal(concatAssoc.operator, '..');
    assert.equal(concatAssoc.left.name, 'a');
    assert.equal(concatAssoc.right.operator, '..');

    // a or b and c -> a or (b and c)
    const logic = parse('return a or b and c').body[0].values[0];
    assert.equal(logic.type, NodeType.LogicalExpression);
    assert.equal(logic.operator, 'or');
    assert.equal(logic.right.operator, 'and');

    // -a :: number -> -(a :: number)
    const castUnary = parse('return -a :: number').body[0].values[0];
    assert.equal(castUnary.type, NodeType.UnaryExpression);
    assert.equal(castUnary.argument.type, NodeType.TypeCastExpression);

    // a :: number + b -> (a :: number) + b
    const castAdd = parse('return a :: number + b').body[0].values[0];
    assert.equal(castAdd.type, NodeType.BinaryExpression);
    assert.equal(castAdd.operator, '+');
    assert.equal(castAdd.left.type, NodeType.TypeCastExpression);
});

test('Functions: local, global member/method, anonymous, generics, vararg, and attributes', () => {
    const ast = parse(`
        @native
        @checked
        local function identity<T>(x: T, ...: any): T
            return x
        end

        @[deprecated { use = "newFoo" }]
        function Module.Sub:method(a: number): (boolean, string)
            return true, "ok"
        end

        local f = @native function(x) return x * 2 end
    `);

    const [localFn, methodFn, anonLocal] = ast.body;

    assert.equal(localFn.type, NodeType.FunctionDeclaration);
    assert.equal(localFn.isLocal, true);
    assert.deepEqual(localFn.attributes.map((a) => a.name), ['native', 'checked']);
    assert.equal(localFn.generics.length, 1);
    assert.equal(localFn.generics[0].name, 'T');
    assert.equal(localFn.vararg, true);
    assert.equal(localFn.returnType.name, 'T');

    assert.equal(methodFn.type, NodeType.FunctionDeclaration);
    assert.equal(methodFn.isLocal, false);
    assert.equal(methodFn.isMethod, true);
    assert.equal(methodFn.attributes[0].name, 'deprecated');
    assert.equal(methodFn.identifier.type, NodeType.MemberExpression);
    assert.equal(methodFn.identifier.indexer, ':');
    assert.equal(methodFn.identifier.identifier.name, 'method');
    assert.equal(methodFn.returnType.type, NodeType.TypePack);
    assert.equal(methodFn.returnType.types.length, 2);

    const fnExpr = anonLocal.init[0];
    assert.equal(fnExpr.type, NodeType.FunctionExpression);
    assert.equal(fnExpr.attributes[0].name, 'native');
});

test('Control flow & contextual `continue` disambiguation', () => {
    const ast = parse(`
        for i: number = 1, 10, 2 do
            if i == 3 then
                continue
            elseif i == 7 then
                break
            else
                print(i)
            end
        end

        for k, v in items do
            while v > 0 do
                v -= 1
            end
        end

        repeat
            x += 1
        until x >= 5

        do
            local continue = 1
            continue += 2
            continue(123)
        end
    `);

    assert.equal(ast.body[0].type, NodeType.ForNumericStatement);
    const ifStmt = ast.body[0].body[0];
    assert.equal(ifStmt.consequent[0].type, NodeType.ContinueStatement);
    assert.equal(ifStmt.elseifs[0].body[0].type, NodeType.BreakStatement);

    assert.equal(ast.body[1].type, NodeType.ForGenericStatement);
    assert.equal(ast.body[1].iterators[0].name, 'items');
    assert.equal(ast.body[1].body[0].type, NodeType.WhileStatement);

    assert.equal(ast.body[2].type, NodeType.RepeatStatement);

    // `continue` sebagai variabel & panggilan fungsi di dalam blok `do`
    const doBlock = ast.body[3].body;
    assert.equal(doBlock[0].type, NodeType.LocalStatement);
    assert.equal(doBlock[0].variables[0].name, 'continue');
    assert.equal(doBlock[1].type, NodeType.CompoundAssignmentStatement);
    assert.equal(doBlock[1].target.name, 'continue');
    assert.equal(doBlock[2].type, NodeType.CallStatement);
    assert.equal(doBlock[2].expression.base.name, 'continue');
});

test('Luau expressions: if-expression, interpolated strings, tables, calls, GroupExpression', () => {
    const ast = parse(`
        local status = if hp > 50 then "healthy" elseif hp > 0 then "hurt" else "dead"
        local msg = \`HP: {hp} ({status})\`
        local plain = \`no expr\`
        local t = { 10, name = "hero", [1 + 1] = true; }
        print "hello"
        obj:run { 1, 2, 3 }
        return (multi())
    `);

    const ifExpr = ast.body[0].init[0];
    assert.equal(ifExpr.type, NodeType.IfExpression);
    assert.equal(ifExpr.elseifs.length, 1);
    assert.equal(ifExpr.alternate.value, 'dead');

    const interp = ast.body[1].init[0];
    assert.equal(interp.type, NodeType.InterpolatedStringExpression);
    assert.deepEqual(interp.parts, ['HP: ', ' (', ')']);
    assert.equal(interp.expressions.length, 2);

    const plain = ast.body[2].init[0];
    assert.equal(plain.type, NodeType.InterpolatedStringExpression);
    assert.deepEqual(plain.parts, ['no expr']);
    assert.equal(plain.expressions.length, 0);

    const tbl = ast.body[3].init[0];
    assert.equal(tbl.type, NodeType.TableConstructorExpression);
    assert.deepEqual(tbl.fields.map((f) => f.type), [
        NodeType.TableValue,
        NodeType.TableKeyString,
        NodeType.TableKey,
    ]);

    assert.equal(ast.body[4].type, NodeType.CallStatement);
    assert.equal(ast.body[5].expression.type, NodeType.MethodCallExpression);

    const retVal = ast.body[6].values[0];
    assert.equal(retVal.type, NodeType.GroupExpression);
    assert.equal(retVal.expression.type, NodeType.CallExpression);
});

test('Luau Type System: export type, unions, intersections, table/func types, typeof, contextual `type`', () => {
    const ast = parse(`
        export type Result<T, E = string> =
            | { ok: true, read value: T }
            | { ok: false, error: E }

        type Callback = <T>(input: T, ...number) -> (boolean, T?)
        type Dict = { [string]: number } & BaseEntity
        type Arr = { string }
        type Service = typeof(game:GetService("Players"))

        local function makeAdder(): () -> number
            return function() return 1 end
        end

        -- Contextual keyword 'type' tetap bekerja sebagai fungsi / variabel
        local t = type(123)
        type = "custom"
    `);

    const [resAlias, cbAlias, dictAlias, arrAlias, svcAlias, makeAdder, callType, assignType] = ast.body;

    assert.equal(resAlias.type, NodeType.TypeAliasStatement);
    assert.equal(resAlias.exported, true);
    assert.equal(resAlias.name, 'Result');
    assert.equal(resAlias.generics.length, 2);
    assert.equal(resAlias.generics[1].defaultType.name, 'string');
    assert.equal(resAlias.typeAnnotation.type, NodeType.TypeUnion);
    assert.equal(resAlias.typeAnnotation.types[0].properties[1].access, 'read');

    assert.equal(cbAlias.typeAnnotation.type, NodeType.TypeFunction);
    assert.equal(cbAlias.typeAnnotation.generics[0].name, 'T');
    assert.equal(cbAlias.typeAnnotation.tail.type, NodeType.TypeVariadic);

    assert.equal(dictAlias.typeAnnotation.type, NodeType.TypeIntersection);
    assert.equal(arrAlias.typeAnnotation.type, NodeType.TypeTable);
    assert.equal(arrAlias.typeAnnotation.indexer.keyType.name, 'number');

    assert.equal(svcAlias.typeAnnotation.type, NodeType.TypeTypeof);
    assert.equal(makeAdder.returnType.type, NodeType.TypeFunction);

    assert.equal(callType.type, NodeType.LocalStatement);
    assert.equal(callType.init[0].type, NodeType.CallExpression);
    assert.equal(callType.init[0].base.name, 'type');

    assert.equal(assignType.type, NodeType.AssignmentStatement);
    assert.equal(assignType.targets[0].name, 'type');
});

test('Error cases throw LuauParseError with accurate line/column & format()', () => {
    const badInputs = [
        ['local = 1', /expected variable name/],
        ['if a then return 1', /expected 'end'/],
        ['local x = if a then 1', /expected 'else'/],
        ['return 1\nlocal dead = 2', /expected end of block after 'return'/],
        ['f() = 1', /invalid left-hand side/],
        ['f() += 1', /invalid left-hand side/],
        ['1 + 2', /expected expression|expected assignment/],
        ['@native local x = 1', /attributes can only be applied to functions/],
    ];

    for (const [src, pattern] of badInputs) {
        assert.throws(
            () => parse(src),
            (err) => {
                assert.ok(err instanceof LuauParseError);
                assert.match(err.message, pattern);
                assert.ok(err.format().includes('^'));
                return true;
            },
            `Expected LuauParseError for: ${src}`
        );
    }
});
