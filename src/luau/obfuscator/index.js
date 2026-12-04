// src/luau/obfuscator/index.js
export { protect, DEFAULT_PROTECTION_OPTIONS } from './pipeline.js';
export { SeededRng } from './prng.js';
export { runStringSplitPass } from './stringsplit.js';
export { runControlFlowPass } from './controlflow.js';
export {
    runConstantsPass,
    createConstantCipher,
    encryptStringBytes,
    decryptStringBytes,
} from './constants.js';
export { runSuperOperatorsPass, SUPER_OP_BASE } from './superoperators.js';
export { runPolymorphismPass } from './polymorph.js';
