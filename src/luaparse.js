// luaparse.js - Lua 5.1 lexer + recursive-descent parser producing an AST
// compatible with the bytecode generator. This replaces the C# pipeline's
// external LuaC.exe dependency (the original shells out to a Lua 5.1 luac).
//
// Supported: all standard Lua 5.1 syntax (functions, closures, varargs,
// tables, methods, goto-free), multiple assignment, numeric/strings, long
// strings/comments, \z escapes, hex escapes, \u{XXXXX} escapes.

// ---------------------------------------------------------------------------
// Lexer
// ---------------------------------------------------------------------------

const KEYWORDS = new Set(['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'goto', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while']);

export class LuaSyntaxError extends Error {
    constructor(message, line) {
        super(`${message} (line ${line})`);
        this.line = line;
    }
}

export function lex(source) {
    const tokens = [];
    let pos = 0;
    let line = 1;
    const len = source.length;

    const ch = () => (pos < len ? source[pos] : null);
    const next = () => source[pos++];

    function addToken(type, value, extra) {
        tokens.push({ type, value, line, ...(extra || {}) });
    }

    function readLongBracket(openPos) {
        // source[openPos] === '['
        let p = openPos + 1;
        let level = 0;
        while (p < len && source[p] === '=') { level++; p++; }
        if (source[p] !== '[') return null;
        p++;
        // content starts after optional first newline
        if (source[p] === '\r') p++;
        if (source[p] === '\n') p++;
        const close = ']' + '='.repeat(level) + ']';
        const idx = source.indexOf(close, p);
        if (idx === -1) throw new LuaSyntaxError('unfinished long string/comment', line);
        const body = source.slice(p, idx);
        for (let i = p; i < idx; i++) if (source[i] === '\n') line++;
        pos = idx + close.length;
        return body;
    }

    function readString(quote) {
        next(); // opening quote
        let value = '';
        while (true) {
            if (pos >= len) throw new LuaSyntaxError('unfinished string', line);
            const c = next();
            if (c === quote) break;
            if (c === '\n') throw new LuaSyntaxError('unfinished string', line);
            if (c !== '\\') { value += c; continue; }
            const e = next();
            switch (e) {
                case 'n': value += '\n'; break;
                case 't': value += '\t'; break;
                case 'r': value += '\r'; break;
                case 'a': value += '\x07'; break;
                case 'b': value += '\b'; break;
                case 'f': value += '\f'; break;
                case 'v': value += '\v'; break;
                case 'x': {
                    const h1 = next(); const h2 = next();
                    value += String.fromCharCode(parseInt(h1 + h2, 16));
                    break;
                }
                case 'z': {
                    // skip whitespace (including newlines)
                    while (pos < len && /\s/.test(source[pos])) {
                        if (source[pos] === '\n') line++;
                        pos++;
                    }
                    break;
                }
                case 'u': {
                    // \u{XXX} unicode escape
                    if (next() !== '{') throw new LuaSyntaxError('malformed escape sequence', line);
                    let hex = '';
                    while (ch() !== '}') hex += next();
                    next(); // }
                    value += String.fromCodePoint(parseInt(hex, 16));
                    break;
                }
                case '\n': line++; value += '\n'; break; // \<newline>
                default:
                    if (e >= '0' && e <= '9') {
                        let num = e;
                        while (num.length < 3 && ch() !== null && ch() >= '0' && ch() <= '9') num += next();
                        value += String.fromCharCode(parseInt(num, 8));
                    } else {
                        value += e;
                    }
            }
        }
        return value;
    }

    function readNumber() {
        let num = '';
        if (ch() === '0' && (source[pos + 1] === 'x' || source[pos + 1] === 'X')) {
            num = next() + next();
            while (pos < len && /[0-9a-fA-F.]/.test(ch())) num += next();
            // remove trailing dots beyond the first (luac handles hex floats; keep simple: valid only when a '.' exists once)
            return finalizeNumber(num, true);
        }
        while (pos < len && /[0-9]/.test(ch())) num += next();
        if (ch() === '.') { num += next(); while (pos < len && /[0-9]/.test(ch())) num += next(); }
        if (ch() === 'e' || ch() === 'E') {
            num += next();
            if (ch() === '+' || ch() === '-') num += next();
            while (pos < len && /[0-9]/.test(ch())) num += next();
        }
        return finalizeNumber(num, false);
    }

    function finalizeNumber(text, isHex) {
        if (isHex) {
            // Lua 5.1 does not officially support hex, but luac-style tools accept; use Number()
            return { type: 'number', value: Number(text), line };
        }
        return { type: 'number', value: Number(text), line };
    }

    function readName() {
        let name = '';
        while (pos < len && /[A-Za-z0-9_]/.test(source[pos])) name += next();
        return name;
    }

    while (pos < len) {
        const c = ch();

        // whitespace
        if (c === ' ' || c === '\t' || c === '\r') { pos++; continue; }
        if (c === '\n') { pos++; line++; continue; }

        // comments
        if (c === '-' && source[pos + 1] === '-') {
            pos += 2;
            if (ch() === '[') {
                const save = pos;
                const body = readLongBracket(save);
                if (body !== null) {
                    if (body.includes('\n')) line++;
                    continue;
                }
                pos = save;
            }
            while (pos < len && ch() !== '\n') pos++;
            continue;
        }

        // long strings / long brackets
        if (c === '[') {
            const body = readLongBracket(pos);
            if (body !== null) {
                addToken('string', body);
                continue;
            }
            pos++;
            addToken('[', '[');
            continue;
        }

        if (c === '"' || c === "'") {
            addToken('string', readString(c));
            continue;
        }

        if (/[0-9]/.test(c)) {
            addToken('number', finalizeNumber(readNumberRaw(), c === '0' && (source[pos] === 'x' || source[pos] === 'X')).value);
            continue;
        }

        if (/[A-Za-z_]/.test(c)) {
            const name = readName();
            if (KEYWORDS.has(name)) addToken(name, name);
            else addToken('name', name);
            continue;
        }

        // operators
        const two = source.substr(pos, 2);
        const three = source.substr(pos, 3);
        if (three === '...') { pos += 3; addToken('...', '...'); continue; }
        if (['==', '~=', '<=', '>=', '::', '//', '>>', '<<'].includes(two)) {
            // :: only valid in Lua 5.2+ goto labels; keep for tolerance
            pos += 2; addToken(two, two); continue;
        }
        if (two === '..') { pos += 2; addToken('..', '..'); continue; }
        if ('+-*/%^#<>=(){}[];:.,'.includes(c)) { pos++; addToken(c, c); continue; }

        throw new LuaSyntaxError(`unexpected symbol near '${c}'`, line);
    }

    function readNumberRaw() {
        let start = pos;
        if (ch() === '0' && (source[pos + 1] === 'x' || source[pos + 1] === 'X')) {
            pos += 2;
            while (pos < len && /[0-9a-fA-F.]/.test(ch())) pos++;
            return source.slice(start, pos);
        }
        while (pos < len && /[0-9]/.test(ch())) pos++;
        if (ch() === '.') { pos++; while (pos < len && /[0-9]/.test(ch())) pos++; }
        if (ch() === 'e' || ch() === 'E') {
            pos++;
            if (ch() === '+' || ch() === '-') pos++;
            while (pos < len && /[0-9]/.test(ch())) pos++;
        }
        return source.slice(start, pos);
    }

    tokens.push({ type: 'eof', value: null, line });
    return tokens;
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

export function parse(source) {
    const tokens = lex(source);
    let p = 0;

    const peek = (offset = 0) => tokens[Math.min(p + offset, tokens.length - 1)];
    const at = (type, value) => peek().type === type && (value === undefined || peek().value === value);
    const nextTok = () => tokens[p++];
    const expect = (type, value) => {
        if (!at(type, value)) {
            throw new LuaSyntaxError(`unexpected near '${peek().value}' (expected ${value || type})`, peek().line);
        }
        return nextTok();
    };

    function parseBlock() {
        const stats = [];
        while (!at('eof') && !at('end') && !at('else') && !at('elseif') && !at('until')) {
            if (at(';')) { nextTok(); continue; }
            const stat = parseStatement();
            if (stat) stats.push(stat);
        }
        return stats;
    }

    function parseStatement() {
        const line = peek().line;

        if (at('local')) {
            nextTok();
            if (at('function')) {
                // local function Name
                nextTok();
                const name = expect('name').value;
                const body = parseFunctionBody();
                return { type: 'localfunction', name, line, body };
            }
            const names = [expect('name').value];
            while (at(',')) { nextTok(); names.push(expect('name').value); }
            let exprs = null;
            if (at('=')) {
                nextTok();
                exprs = parseExprList();
            }
            return { type: 'local', names, exprs, line };
        }

        if (at('function')) {
            nextTok();
            // funcname: Name {'.' Name} [':' Name]
            const parts = [{ type: 'name', name: expect('name').value }];
            while (at('.')) { nextTok(); parts.push({ type: 'name', name: expect('name').value }); }
            let isMethod = false;
            if (at(':')) { nextTok(); parts.push({ type: 'name', name: expect('name').value }); isMethod = true; }
            const body = parseFunctionBody();
            return { type: 'function', parts, isMethod, body, line };
        }

        if (at('return')) {
            nextTok();
            let exprs = null;
            if (!at(';') && !at('end') && !at('else') && !at('elseif') && !at('eof') && !at('until')) {
                exprs = parseExprList();
            }
            if (at(';')) nextTok();
            return { type: 'return', exprs, line };
        }

        if (at(';')) { nextTok(); return null; }

        if (at('break')) { nextTok(); if (at(';')) nextTok(); return { type: 'break', line }; }

        if (at('goto')) {
            nextTok();
            const label = expect('name').value;
            return { type: 'goto', label, line };
        }

        if (at('do')) {
            nextTok();
            const block = parseBlock();
            expect('end');
            return { type: 'do', block, line };
        }

        if (at('while')) {
            nextTok();
            const cond = parseExpr();
            expect('do');
            const block = parseBlock();
            expect('end');
            return { type: 'while', cond, block, line };
        }

        if (at('repeat')) {
            nextTok();
            const block = parseBlock();
            expect('until');
            const cond = parseExpr();
            return { type: 'repeat', block, cond, line };
        }

        if (at('if')) {
            const ifLine = peek().line;
            nextTok();
            const clauses = [];
            const cond = parseExpr();
            expect('then');
            clauses.push({ cond, block: parseBlock(), line: ifLine });
            while (at('elseif')) {
                const eiLine = peek().line;
                nextTok();
                const c = parseExpr();
                expect('then');
                clauses.push({ cond: c, block: parseBlock(), line: eiLine });
            }
            let elseBlock = null;
            if (at('else')) { nextTok(); elseBlock = parseBlock(); }
            expect('end');
            return { type: 'if', clauses, elseBlock, line };
        }

        if (at('for')) {
            nextTok();
            const name = expect('name').value;
            if (at('=')) {
                nextTok();
                const start = parseExpr();
                expect(',');
                const limit = parseExpr();
                let step = null;
                if (at(',')) { nextTok(); step = parseExpr(); }
                expect('do');
                const block = parseBlock();
                expect('end');
                return { type: 'fornum', name, start, limit, step, block, line };
            }
            const names = [name];
            while (at(',')) { nextTok(); names.push(expect('name').value); }
            expect('in');
            const exprs = parseExprList();
            expect('do');
            const block = parseBlock();
            expect('end');
            return { type: 'forin', names, exprs, block, line };
        }

        // expression statement (Lua 5.1 grammar: `varlist = explist` or a call;
        // comma-separated call lists are accepted leniently here)
        const exprs = [parseExpr()];
        while (at(',')) { nextTok(); exprs.push(parseExpr()); }
        if (at('=')) {
            nextTok(); // =
            const rhs = parseExprList();
            return { type: 'assign', targets: exprs, exprs: rhs, line };
        }
        return { type: 'exprstmt', exprs, line };
    }

    function parseFunctionBody() {
        expect('(');
        const params = [];
        let isVarArg = false;
        if (!at(')')) {
            do {
                if (at('...')) { nextTok(); isVarArg = true; params.push('...'); break; }
                params.push(expect('name').value);
            } while (at(',') && (nextTok(), true));
        }
        expect(')');
        const block = parseBlock();
        const endTok = expect('end');
        return { params, isVarArg, block, endTok, endLine: endTok.line };
    }

    function parseExprList() {
        const exprs = [parseExpr()];
        while (at(',')) { nextTok(); exprs.push(parseExpr()); }
        return exprs;
    }

    const BINARY_PRECEDENCE = {
        '+': [6, 6], '-': [6, 6], '*': [7, 7], '/': [7, 7], '%': [7, 7],
        '^': [10, 9], '..': [5, 4],
        '==': [3, 3], '~=': [3, 3], '<': [3, 3], '<=': [3, 3], '>': [3, 3], '>=': [3, 3],
        and: [2, 2], or: [1, 1],
        '|': [4, 4], '~': [4, 4], '&': [5, 5], '<<': [6, 6], '>>': [6, 6], '//': [7, 7],
    };

    function parseSubExpr(limit) {
        const line = peek().line;
        let left;

        // unary operators
        if (at('not') || at('-') || at('#') || at('~')) {
            const op = nextTok().value;
            const operand = parseSubExpr(8);
            left = { type: 'unop', op, operand, line };
        } else {
            left = parseSimpleExpr();
        }

        while (true) {
            let op = null;
            const t = peek();
            if (BINARY_PRECEDENCE[t.type] !== undefined) {
                op = t.type;
            } else if (t.type === 'and' || t.type === 'or') {
                op = t.type;
            }
            if (op === null) break;

            const [leftPrec, rightPrec] = BINARY_PRECEDENCE[op];
            if (leftPrec <= limit) break;

            nextTok();
            const right = parseSubExpr(rightPrec);
            left = { type: 'binop', op, left, right, line };
        }

        return left;
    }

    function parseExpr() {
        return parseSubExpr(0);
    }

    function parseSimpleExpr() {
        if (at('nil')) { nextTok(); return { type: 'nil' }; }
        if (at('true')) { nextTok(); return { type: 'true' }; }
        if (at('false')) { nextTok(); return { type: 'false' }; }
        if (at('number')) { const t = nextTok(); return { type: 'number', value: t.value }; }
        if (at('string')) { const t = nextTok(); return { type: 'string', value: t.value }; }
        if (at('...')) { nextTok(); return { type: 'vararg' }; }
        if (at('{')) return parseTable();
        if (at('function')) {
            nextTok();
            const body = parseFunctionBody();
            return { type: 'function', body };
        }
        return parsePrefixExpr();
    }

    function parsePrefixExpr() {
        let exp;
        if (at('(')) {
            nextTok();
            exp = parseExpr();
            expect(')');
            exp = { type: 'paren', exp };
        } else if (at('name')) {
            exp = { type: 'name', name: nextTok().value };
        } else if (at('{')) {
            // table literal used as prefix is invalid Lua but harmless here
            exp = parseTable();
        } else {
            throw new LuaSyntaxError(`unexpected symbol '${peek().value}'`, peek().line);
        }

        while (true) {
            if (at('.')) {
                // Lua 5.1 `.' NAME is a constant string key (checkname -> codestring)
                nextTok();
                if (!at('name')) {
                    throw new LuaSyntaxError(`unexpected symbol '${peek().value}' (expected field name)`, peek().line);
                }
                const key = { type: 'string', value: nextTok().value };
                exp = { type: 'index', exp, key };
            } else if (at('[')) {
                nextTok();
                const key = parseExpr();
                expect(']');
                exp = { type: 'index', exp, key };
            } else if (at(':')) {
                nextTok();
                const method = expect('name').value;
                const args = parseCallArgs();
                exp = { type: 'methodcall', exp, method, args };
            } else if (at('(') || at('string') || at('{')) {
                const args = parseCallArgs();
                exp = { type: 'call', exp, args };
            } else {
                break;
            }
        }

        return exp;
    }

    function parseCallArgs() {
        if (at('string')) { return [{ type: 'string', value: nextTok().value }]; }
        if (at('{')) { return [parseTable()]; }
        expect('(');
        const args = [];
        if (!at(')')) {
            do { args.push(parseExpr()); } while (at(',') && (nextTok(), true));
        }
        expect(')');
        return args;
    }

    function parseTable() {
        expect('{');
        const items = []; // { key, value, explicit }
        let arrayIndex = 1;
        while (!at('}')) {
            if (at('[')) {
                nextTok();
                const key = parseExpr();
                expect(']');
                expect('=');
                const value = parseExpr();
                items.push({ key, value, explicit: true });
            } else if (at('name') && peek(1).type === '=') {
                // Lua 5.1 recfield with a NAME key compiles to a constant string key
                const key = { type: 'string', value: nextTok().value };
                nextTok(); // =
                const value = parseExpr();
                items.push({ key, value, explicit: true });
            } else {
                const value = parseExpr();
                items.push({ key: { type: 'number', value: arrayIndex++ }, value, explicit: false });
            }
            if (at(',') || at(';')) { nextTok(); continue; }
            break;
        }
        expect('}');
        return { type: 'table', items };
    }

    const block = parseBlock();
    expect('eof');
    return { type: 'chunk', block };
}