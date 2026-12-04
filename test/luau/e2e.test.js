// test/luau/e2e.test.js
// Tahap 6: End-to-End Integration & CLI Tests untuk Luau VM Obfuscator.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import fengari from 'fengari';
import { obfuscateLuau, obfuscateLuauCode, PRESETS } from '../../src/luau/index.js';

const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;

function execLua(code) {
    const L = lauxlib.luaL_newstate();
    lualib.luaL_openlibs(L);
    if (lauxlib.luaL_loadbuffer(L, to_luastring(code), null, to_luastring('=e2e')) !== lua.LUA_OK) {
        throw new Error(`Load error: ${to_jsstring(lua.lua_tostring(L, -1))}`);
    }
    if (lua.lua_pcall(L, 0, lua.LUA_MULTRET, 0) !== lua.LUA_OK) {
        throw new Error(`Runtime error: ${to_jsstring(lua.lua_tostring(L, -1))}`);
    }
    const n = lua.lua_gettop(L);
    const out = [];
    for (let i = 1; i <= n; i++) {
        const t = lua.lua_type(L, i);
        if (t === lua.LUA_TNIL) out.push(null);
        else if (t === lua.LUA_TBOOLEAN) out.push(lua.lua_toboolean(L, i));
        else if (t === lua.LUA_TNUMBER) out.push(lua.lua_tonumber(L, i));
        else if (t === lua.LUA_TSTRING) out.push(to_jsstring(lua.lua_tostring(L, i)));
    }
    return out;
}

const SAMPLE_SCRIPT = `
export type Item = { id: number, name: string }

@native
local function score(items: { Item }): (number, string)
    local total = 0
    local names = ""
    for i, item in items do
        if item.id % 2 == 0 then
            total += item.id * 10
        else
            total += item.id // 1
        end
        if i > 1 then names ..= "," end
        names ..= item.name
    end
    return total, \`[{names}]=\${total}\`
end

local list: { Item } = {
    { id = 1, name = "A" },
    { id = 2, name = "B" },
    { id = 4, name = "C" },
}
local s, fmt = score(list)
return s, fmt
`.replace('$', ''); // hindari interpolasi JS template literal

test('obfuscateLuau works end-to-end across all presets (light, medium, maximum)', () => {
    for (const preset of Object.keys(PRESETS)) {
        const res = obfuscateLuau(SAMPLE_SCRIPT, { preset, seed: 2026 });
        assert.equal(res.preset, preset);
        assert.equal(res.seed, 2026);
        assert.ok(res.stats.outputSizeChars > 0);
        assert.equal(res.code.includes('score'), false);

        const actual = execLua(res.code);
        assert.deepEqual(actual, [61, '[A,B,C]=61'], `Failed for preset=${preset}`);
    }

    // One-liner helper
    const quick = obfuscateLuauCode('local a = 21\na *= 2\nreturn a', { seed: 42 });
    assert.deepEqual(execLua(quick), [42]);
});

test('CLI: file obfuscation, --preset maximum, --stats, stdin, --tokens, --ast, --disasm, and error exit', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'larpfuscator-luau-'));
    const inFile = path.join(tmpDir, 'input.luau');
    const outFile = path.join(tmpDir, 'output.luau');
    fs.writeFileSync(inFile, SAMPLE_SCRIPT, 'utf8');

    try {
        // 1. Obfuscate file -> file dengan preset maximum + --stats
        const res = spawnSync(
            process.execPath,
            ['luau-cli.js', inFile, '-o', outFile, '-p', 'maximum', '-s', '9001', '--stats'],
            { encoding: 'utf8' }
        );
        assert.equal(res.status, 0, res.stderr);
        assert.match(res.stderr, /preset=maximum seed=9001/);

        const obfuscated = fs.readFileSync(outFile, 'utf8');
        assert.deepEqual(execLua(obfuscated), [61, '[A,B,C]=61']);

        // 2. Stdin `-` -> stdout
        const stdinRes = spawnSync(
            process.execPath,
            ['luau-cli.js', '-', '-p', 'light', '-s', '77'],
            { input: 'local x: number = 10\nx += 5\nreturn `v={x}`', encoding: 'utf8' }
        );
        assert.equal(stdinRes.status, 0, stdinRes.stderr);
        assert.deepEqual(execLua(stdinRes.stdout), ['v=15']);

        // 3. Inspection flags: --tokens, --ast, --disasm
        const tokensJson = execFileSync(process.execPath, ['luau-cli.js', inFile, '--tokens'], { encoding: 'utf8' });
        assert.ok(Array.isArray(JSON.parse(tokensJson)));

        const astJson = execFileSync(process.execPath, ['luau-cli.js', inFile, '--ast'], { encoding: 'utf8' });
        assert.equal(JSON.parse(astJson).type, 'Chunk');

        const disasmText = execFileSync(process.execPath, ['luau-cli.js', inFile, '--disasm'], { encoding: 'utf8' });
        assert.match(disasmText, /proto #0/);

        // 4. Error handling: syntax error menampilkan format error rapi + exit code 1
        const badRes = spawnSync(
            process.execPath,
            ['luau-cli.js', '-'],
            { input: 'local = 123', encoding: 'utf8' }
        );
        assert.equal(badRes.status, 1);
        assert.match(badRes.stderr, /LuauParseError/);
        assert.match(badRes.stderr, /\^/);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
