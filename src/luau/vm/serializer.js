// src/luau/vm/serializer.js
// Tahap 5 (Bagian 1): Binary Bytecode Serializer + Stream Encryption + Shuffled Base64.

import { ConstantType } from '../compiler/opcodes.js';
import { SeededRng } from '../obfuscator/prng.js';

const BASE64_STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const textEncoder = new TextEncoder();

class ByteWriter {
    constructor() {
        this.bytes = [];
    }

    writeByte(b) {
        this.bytes.push(b & 0xff);
    }

    writeBytes(arr) {
        for (let i = 0; i < arr.length; i++) {
            this.bytes.push(arr[i] & 0xff);
        }
    }

    /**
     * Unsigned LEB128 varint (mendukung integer non-negatif hingga 53-bit).
     */
    writeVarint(n) {
        if (n < 0) throw new RangeError(`writeVarint expects non-negative integer, got ${n}`);
        let v = Math.floor(n);
        while (v >= 0x80) {
            this.bytes.push((v & 0x7f) | 0x80);
            v = Math.floor(v / 128);
        }
        this.bytes.push(v & 0x7f);
    }

    /**
     * Signed ZigZag + LEB128 varint (mendukung integer positif & negatif).
     */
    writeSignedVarint(n) {
        const zz = n >= 0 ? n * 2 : (-n) * 2 - 1;
        this.writeVarint(zz);
    }

    /**
     * IEEE-754 little-endian 64-bit float, di-XOR dengan 8-byte numberMask.
     */
    writeMaskedDouble(num, mask) {
        const buf = new ArrayBuffer(8);
        const view = new DataView(buf);
        view.setFloat64(0, num, true); // little-endian
        for (let i = 0; i < 8; i++) {
            this.bytes.push(view.getUint8(i) ^ (mask[i] & 0xff));
        }
    }
}

/**
 * Rolling checksum 32-bit deterministik (identik dengan verifier di Luau VM).
 */
export function computeChecksum(bytes, salt) {
    let h = (salt >>> 0) % 1048573;
    for (let i = 0; i < bytes.length; i++) {
        h = (h * 33 + bytes[i] + 17) % 1048573;
    }
    return h;
}

/**
 * Encode byte array menjadi string printable ASCII memakai alfabet 64-karakter acak.
 */
export function encodeCustomBase64(bytes, alphabet) {
    let out = '';
    const len = bytes.length;
    let i = 0;
    while (i < len) {
        const b0 = bytes[i++];
        const has1 = i < len;
        const b1 = has1 ? bytes[i++] : 0;
        const has2 = i < len;
        const b2 = has2 ? bytes[i++] : 0;

        const triple = (b0 << 16) | (b1 << 8) | b2;
        out += alphabet[(triple >>> 18) & 0x3f];
        out += alphabet[(triple >>> 12) & 0x3f];
        out += has1 ? alphabet[(triple >>> 6) & 0x3f] : '=';
        out += has2 ? alphabet[triple & 0x3f] : '=';
    }
    return out;
}

/**
 * Decode custom Base64 kembali menjadi Uint8Array (untuk pengujian & verifikasi).
 */
export function decodeCustomBase64(str, alphabet) {
    const rev = new Map();
    for (let i = 0; i < alphabet.length; i++) {
        rev.set(alphabet[i], i);
    }
    const out = [];
    for (let i = 0; i < str.length; i += 4) {
        const c0 = rev.get(str[i]);
        const c1 = rev.get(str[i + 1]);
        const pad2 = str[i + 2] === '=';
        const pad3 = str[i + 3] === '=';
        const c2 = pad2 ? 0 : rev.get(str[i + 2]);
        const c3 = pad3 ? 0 : rev.get(str[i + 3]);

        const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
        out.push((triple >>> 16) & 0xff);
        if (!pad2) out.push((triple >>> 8) & 0xff);
        if (!pad3) out.push(triple & 0xff);
    }
    return new Uint8Array(out);
}

/**
 * Mengenkripsi payload byte stream dengan kunci 16-byte + posisi bergulir.
 */
function encryptPayloadStream(plainBytes, keyBytes) {
    const out = new Uint8Array(plainBytes.length);
    const kLen = keyBytes.length;
    let state = keyBytes[0] & 0xff;
    for (let i = 0; i < plainBytes.length; i++) {
        const k = keyBytes[i % kLen] ^ state;
        out[i] = plainBytes[i] ^ (k & 0xff);
        state = (state * 29 + keyBytes[(i + 3) % kLen] + 7) & 0xff;
    }
    return out;
}

/**
 * Men-serialisasi ProtectedBundle dari Tahap 4 menjadi payload biner terenkripsi
 * + encoding alphabet acak + metadata format untuk VM Emitter.
 */
export function serializeBundle(bundle) {
    const rng = new SeededRng((bundle.seed ^ 0xa5a55a5a) >>> 0);
    const { proto, profile } = bundle;
    const { constantCipher, opcodeCipher, antiTamper } = profile;

    // 1. Tag tipe konstanta diacak per build (4 nilai unik dalam 1..250)
    const tagPool = [];
    for (let i = 1; i <= 250; i++) tagPool.push(i);
    rng.shuffle(tagPool);
    const constTags = {
        nil: tagPool[0],
        boolean: tagPool[1],
        number: tagPool[2],
        string: tagPool[3],
    };

    // 2. Magic header 2 byte unik per build
    const magic = [rng.int(1, 255), rng.int(1, 255)];

    // 3. Serialisasi hierarki proto ke ByteWriter
    const bodyWriter = new ByteWriter();

    function writeProto(p) {
        bodyWriter.writeVarint(p.id);
        bodyWriter.writeVarint(p.numParams);
        bodyWriter.writeByte(p.isVararg ? 1 : 0);
        bodyWriter.writeVarint(p.maxStackSize);

        // Constants
        bodyWriter.writeVarint(p.constants.length);
        for (const c of p.constants) {
            if (c.type === ConstantType.Nil) {
                bodyWriter.writeByte(constTags.nil);
            } else if (c.type === ConstantType.Boolean) {
                bodyWriter.writeByte(constTags.boolean);
                bodyWriter.writeByte(c.value ? 1 : 0);
            } else if (c.type === ConstantType.Number) {
                bodyWriter.writeByte(constTags.number);
                bodyWriter.writeMaskedDouble(c.value, constantCipher.numberMask);
            } else if (c.type === ConstantType.String) {
                bodyWriter.writeByte(constTags.string);
                const rawBytes = c.encrypted
                    ? c.bytes
                    : Array.from(textEncoder.encode(c.value));
                bodyWriter.writeVarint(rawBytes.length);
                bodyWriter.writeBytes(rawBytes);
            } else {
                throw new Error(`Unknown constant type: ${c.type}`);
            }
        }

        // Instructions
        bodyWriter.writeVarint(p.code.length);
        for (let pc = 0; pc < p.code.length; pc++) {
            const ins = p.code[pc];
            let opByte = ins.op & 0xff;
            if (opcodeCipher && opcodeCipher.enabled) {
                const mask = ((pc + 1) * opcodeCipher.k1 + p.id * opcodeCipher.k3 + opcodeCipher.k2) & 0xff;
                opByte = (opByte ^ mask) & 0xff;
            }
            bodyWriter.writeByte(opByte);
            bodyWriter.writeSignedVarint(ins.a);
            bodyWriter.writeSignedVarint(ins.b);
            bodyWriter.writeSignedVarint(ins.c);
            if (ins.isSuper) {
                bodyWriter.writeSignedVarint(ins.d);
                bodyWriter.writeSignedVarint(ins.e);
                bodyWriter.writeSignedVarint(ins.f);
            }
        }

        // Upvalues
        bodyWriter.writeVarint(p.upvalues.length);
        for (const uv of p.upvalues) {
            bodyWriter.writeByte(uv.isLocal ? 1 : 0);
            bodyWriter.writeVarint(uv.index);
        }

        // Child Protos
        bodyWriter.writeVarint(p.protos.length);
        for (const sub of p.protos) {
            writeProto(sub);
        }
    }

    writeProto(proto);

    // 4. Gabungkan header (magic + checksum) + body
    const bodyBytes = bodyWriter.bytes;
    const checksum = computeChecksum(bodyBytes, antiTamper.integritySalt);

    const frameWriter = new ByteWriter();
    frameWriter.writeByte(magic[0]);
    frameWriter.writeByte(magic[1]);
    frameWriter.writeVarint(checksum);
    frameWriter.writeBytes(bodyBytes);

    // 5. Enkripsi seluruh stream dengan bytecodeKey (Layer 1)
    let encryptedBytes = encryptPayloadStream(frameWriter.bytes, antiTamper.bytecodeKey);

    // 5b. Tier 3 Layer 2 Envelope: Block Transposition + Modular Substitution
    const layer2Cipher = profile.layer2Cipher;
    if (layer2Cipher && layer2Cipher.enabled) {
        const out = encryptedBytes.slice();
        const bs = layer2Cipher.blockSize;
        for (let b = 0; b + bs <= out.length; b += bs) {
            let l = b;
            let r = b + bs - 1;
            while (l < r) {
                const tmp = out[l];
                out[l] = out[r];
                out[r] = tmp;
                l++;
                r--;
            }
        }
        const { xorSalt, mul, add } = layer2Cipher;
        for (let i = 0; i < out.length; i++) {
            out[i] = (((out[i] + ((i * mul + add) & 0xff)) & 0xff) ^ xorSalt) & 0xff;
        }
        encryptedBytes = out;
    }

    // 6. Acak alfabet Base64 khusus untuk build ini
    const alphabet = rng.shuffle(BASE64_STD.split('')).join('');
    const encodedPayload = encodeCustomBase64(encryptedBytes, alphabet);

    return {
        encodedPayload,
        alphabet,
        magic,
        constTags,
        checksum,
        rawByteLength: frameWriter.bytes.length,
    };
}
