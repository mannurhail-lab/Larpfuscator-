// rng.js - Deterministic RNG utilities mirroring the C# Random usage patterns
// of the original obfuscator (Random.Next(min, max) => integer in [min, max)).

// mulberry32: small, fast, well-distributed 32-bit PRNG.
export class Rng {
    constructor(seed) {
        this.seedValue = (seed === undefined || seed === null) ? (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0 : seed >>> 0;
        this.state = this.seedValue;
    }

    nextUint32() {
        this.state = (this.state + 0x6D2B79F5) >>> 0;
        let t = this.state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0);
    }

    // float in [0, 1)
    nextFloat() {
        return this.nextUint32() / 4294967296;
    }

    // integer in [min, max) like C# Random.Next(min, max); tolerates min >= max
    nextInt(min, max) {
        if (max === undefined) { max = min; min = 0; }
        if (min >= max) return min;
        return min + (this.nextUint32() % (max - min));
    }

    // integer in [0, max)
    next(max) {
        return this.nextInt(0, max);
    }

    pick(list) {
        if (list.length === 0) return undefined;
        return list[this.nextInt(0, list.length)];
    }

    // true with probability p (p in [0,1])
    chance(p) {
        return this.nextFloat() < p;
    }
}

// Global RNG used across the pipeline. Can be replaced via setRng for reproducibility.
export let rng = new Rng();

export function setRng(newRng) {
    rng = newRng;
    return rng;
}

export function getRng() {
    return rng;
}

export function seedRng(seed) {
    return setRng(new Rng(seed));
}