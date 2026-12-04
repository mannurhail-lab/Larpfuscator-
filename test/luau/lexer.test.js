// test/luau/lexer.test.js
// Unit test lengkap untuk Tahap 1: Luau Lexer

import test from 'node:test';
import assert from 'node:assert/strict';
import {
    LuauLexer,
    tokenize,
    TokenType,
    KEYWORDS,
    CONTEXTUAL_KEYWORDS,
    LuauLexerError,
} from '../../src/luau/lexer/index.js';

function stripLoc(tokens) {
    return tokens.map(({ type, value }) => ({ type, value }));
}

test('Keywords, contextual keywords, literals (true/false/nil), identifiers', () => {
    const src = 'local x = true false nil continue type export typeof goto _var123';
    const tokens = stripLoc(tokenize(src));

    assert.deepEqual(tokens, [
        { type: TokenType.Keyword, value: 'local' },
        { type: TokenType.Identifier, value: 'x' },
        { type: TokenType.Equal, value: '=' },
        { type: TokenType.Boolean, value: true },
        { type: TokenType.Boolean, value: false },
        { type: TokenType.Nil, value: null },
        // Contextual keywords di Luau tetap di-lex sebagai Identifier
        { type: TokenType.Identifier, value: 'continue' },
        { type: TokenType.Identifier, value: 'type' },
        { type: TokenType.Identifier, value: 'export' },
        { type: TokenType.Identifier, value: 'typeof' },
        { type: TokenType.Identifier, value: 'goto' },
        { type: TokenType.Identifier, value: '_var123' },
        { type: TokenType.EOF, value: null },
    ]);

    assert.equal(KEYWORDS.has('local'), true);
    assert.equal(KEYWORDS.has('continue'), false);
    assert.equal(CONTEXTUAL_KEYWORDS.has('continue'), true);
});

test('Numbers: decimal, float, scientific, underscore, hex, hex float, binary', () => {
    const src = [
        '42',
        '1_000_000',
        '3.14',
        '.5',
        '5.',
        '1e10',
        '2.5E-3',
        '1_2.3_4e+1_0',
        '0xDEAD_BEEF',
        '0Xff',
        '0x1.8p2',
        '0x1p-3',
        '0b1010_0101',
        '0B1111',
    ].join(' ');

    const tokens = tokenize(src).filter((t) => t.type !== TokenType.EOF);
    assert.equal(tokens.length, 14);
    assert.deepEqual(
        tokens.map((t) => t.value),
        [
            42,
            1000000,
            3.14,
            0.5,
            5,
            1e10,
            2.5e-3,
            12.34e10,
            0xdeadbeef,
            0xff,
            6,      // 0x1.8p2 = 1.5 * 4 = 6
            0.125,  // 0x1p-3 = 1 * 2^-3 = 0.125
            0b10100101,
            15,
        ]
    );
});

test('Number followed by concat (..) or vararg (...) is tokenized properly', () => {
    const tokens = stripLoc(tokenize('1..2 3...'));
    assert.deepEqual(tokens, [
        { type: TokenType.Number, value: 1 },
        { type: TokenType.Concat, value: '..' },
        { type: TokenType.Number, value: 2 },
        { type: TokenType.Number, value: 3 },
        { type: TokenType.Vararg, value: '...' },
        { type: TokenType.EOF, value: null },
    ]);
});

test('Operators: arithmetic, compound assignments, relational, Luau type & attribute punctuators', () => {
    const src = '+ - * / // % ^ # += -= *= /= //= %= ^= ..= = == ~= < <= > >= . .. ... : :: -> | & ? @ ( ) { } [ ] ; ,';
    const types = tokenize(src).map((t) => t.type);

    assert.deepEqual(types, [
        TokenType.Plus,
        TokenType.Minus,
        TokenType.Star,
        TokenType.Slash,
        TokenType.FloorDiv,
        TokenType.Percent,
        TokenType.Caret,
        TokenType.Hash,
        TokenType.PlusEqual,
        TokenType.MinusEqual,
        TokenType.StarEqual,
        TokenType.SlashEqual,
        TokenType.FloorDivEqual,
        TokenType.PercentEqual,
        TokenType.CaretEqual,
        TokenType.ConcatEqual,
        TokenType.Equal,
        TokenType.EqualEqual,
        TokenType.NotEqual,
        TokenType.Less,
        TokenType.LessEqual,
        TokenType.Greater,
        TokenType.GreaterEqual,
        TokenType.Dot,
        TokenType.Concat,
        TokenType.Vararg,
        TokenType.Colon,
        TokenType.DoubleColon,
        TokenType.Arrow,
        TokenType.Pipe,
        TokenType.Ampersand,
        TokenType.Question,
        TokenType.At,
        TokenType.LParen,
        TokenType.RParen,
        TokenType.LBrace,
        TokenType.RBrace,
        TokenType.LBracket,
        TokenType.RBracket,
        TokenType.Semicolon,
        TokenType.Comma,
        TokenType.EOF,
    ]);
});

test('Short strings & all escape sequences (\\n, \\xHH, \\u{}, \\ddd, \\z, \\<newline>)', () => {
    const src = [
        `"hello\\nworld\\t!"`,
        `'\\a\\b\\f\\r\\v\\\\\\"\\''`,
        `"\\x41\\x62"`,
        `"\\u{1F680}"`,
        `"\\65\\066\\9"`,
        `"foo\\z   \n   bar"`,
        `"line1\\\nline2"`,
    ].join(' ');

    const tokens = tokenize(src).filter((t) => t.type !== TokenType.EOF);
    assert.deepEqual(
        tokens.map((t) => t.value),
        [
            'hello\nworld\t!',
            '\x07\b\f\r\x0B\\"\'',
            'Ab',
            '🚀',
            'AB\t',
            'foobar',
            'line1\nline2',
        ]
    );
});

test('Long bracket strings ([[...]], [=[...]=]) with leading newline strip & CRLF normalization', () => {
    const src = '[[hello]] [==[\r\nline1\r\n[=[nested]=]\rline2]==]';
    const tokens = tokenize(src).filter((t) => t.type !== TokenType.EOF);
    assert.deepEqual(
        tokens.map((t) => t.value),
        [
            'hello',
            'line1\n[=[nested]=]\nline2',
        ]
    );
});

test('Comments: single-line, multi-line, fallback --[foo, and includeComments option', () => {
    const src = [
        '-- single line',
        '--[not long bracket',
        '--[=[ multi\nline ]=] local a = 1',
    ].join('\n');

    const withoutComments = stripLoc(tokenize(src));
    assert.deepEqual(withoutComments, [
        { type: TokenType.Keyword, value: 'local' },
        { type: TokenType.Identifier, value: 'a' },
        { type: TokenType.Equal, value: '=' },
        { type: TokenType.Number, value: 1 },
        { type: TokenType.EOF, value: null },
    ]);

    const withComments = stripLoc(tokenize(src, { includeComments: true }));
    assert.deepEqual(withComments.slice(0, 3), [
        { type: TokenType.Comment, value: ' single line' },
        { type: TokenType.Comment, value: '[not long bracket' },
        { type: TokenType.Comment, value: ' multi\nline ' },
    ]);
});

test('Interpolated strings: simple, multiple expressions, tables inside, and nested interpolation', () => {
    // Simple (dengan escape \{ dan \`)
    assert.deepEqual(stripLoc(tokenize('`plain \\{text} \\`ok\\``')), [
        { type: TokenType.InterpStringSimple, value: 'plain {text} `ok`' },
        { type: TokenType.EOF, value: null },
    ]);

    // Multiple expressions + table literal inside interpolation
    const src = '`hello {name}, tbl = { { a = 1 } }!`';
    assert.deepEqual(stripLoc(tokenize(src)), [
        { type: TokenType.InterpStringBegin, value: 'hello ' },
        { type: TokenType.Identifier, value: 'name' },
        { type: TokenType.InterpStringMid, value: ', tbl = ' },
        { type: TokenType.LBrace, value: '{' },
        { type: TokenType.Identifier, value: 'a' },
        { type: TokenType.Equal, value: '=' },
        { type: TokenType.Number, value: 1 },
        { type: TokenType.RBrace, value: '}' },
        { type: TokenType.InterpStringEnd, value: '!' },
        { type: TokenType.EOF, value: null },
    ]);

    // Nested interpolated strings
    const nested = '`outer {`inner {x}`}`';
    assert.deepEqual(stripLoc(tokenize(nested)), [
        { type: TokenType.InterpStringBegin, value: 'outer ' },
        { type: TokenType.InterpStringBegin, value: 'inner ' },
        { type: TokenType.Identifier, value: 'x' },
        { type: TokenType.InterpStringEnd, value: '' },
        { type: TokenType.InterpStringEnd, value: '' },
        { type: TokenType.EOF, value: null },
    ]);
});

test('Realistic Luau script with @native, type annotations, cast, compound ops, and if-expression', () => {
    const src = `\uFEFF#!/usr/bin/env luau
@native
local function add(a: number, b: number?): number
    local res: number = a + (b or 0)
    res //= 1
    return if res > 0 then res :: number else 0
end
`;
    const tokens = tokenize(src);
    assert.equal(tokens[0].type, TokenType.At);
    assert.equal(tokens[0].loc.start.line, 2);
    assert.equal(tokens[0].loc.start.column, 1);
    assert.equal(tokens[1].type, TokenType.Identifier);
    assert.equal(tokens[1].value, 'native');
    assert.equal(tokens.some((t) => t.type === TokenType.FloorDivEqual), true);
    assert.equal(tokens.some((t) => t.type === TokenType.DoubleColon), true);
    assert.equal(tokens.some((t) => t.type === TokenType.Question), true);
    assert.equal(tokens[tokens.length - 1].type, TokenType.EOF);
});

test('Streaming API (nextToken) produces identical output to tokenize()', () => {
    const src = 'local x = 10 + 20';
    const lexer = new LuauLexer(src);
    const streamed = [];
    while (true) {
        const tok = lexer.nextToken();
        streamed.push(tok);
        if (tok.type === TokenType.EOF) break;
    }
    assert.deepEqual(streamed, tokenize(src));
    // Panggilan setelah EOF tetap mengembalikan EOF
    assert.equal(lexer.nextToken().type, TokenType.EOF);
});

test('Error cases throw LuauLexerError with accurate line/column & formatted output', () => {
    const badInputs = [
        ['"unterminated', /unfinished string/],
        ['"line1\nline2"', /unfinished string/],
        ['[[unterminated', /unfinished long string/],
        ['[=invalid', /invalid long string delimiter/],
        ['0x', /malformed hexadecimal/],
        ['0b102', /malformed binary/],
        ['123abc', /malformed number/],
        ['1e+', /expected exponent digits/],
        ['"\\x4G"', /hexadecimal escape/],
        ['"\\u{110000}"', /too large/],
        ['"\\300"', /decimal escape/],
        ['"\\q"', /invalid escape/],
        ['`double {{brace}}`', /double braces/],
        ['`unfinished', /unfinished interpolated string/],
        ['~', /unexpected character/],
        ['$', /unexpected character/],
    ];

    for (const [input, pattern] of badInputs) {
        assert.throws(
            () => tokenize(input),
            (err) => {
                assert.ok(err instanceof LuauLexerError);
                assert.match(err.message, pattern);
                assert.equal(typeof err.line, 'number');
                assert.equal(typeof err.column, 'number');
                assert.ok(err.format().includes('^'));
                return true;
            },
            `Expected error for input: ${input}`
        );
    }
});
