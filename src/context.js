// context.js - Port of ObfuscationSettings + ObfuscationContext: all
// per-run randomized state (shuffles, XOR keys, name pools, number equations).

import { rng } from './rng.js';
import { getIndexList, getIndexListNoBrackets } from './utils.js';

export const ConstantOffset = 1048;
export const MaximumVirtuals = 250;
export const MaximumSuperOperatorLength = 50;
export const MaximumSuperOperators = 120;

// ChunkStep enum (ObfuscationContext.cs)
export const ChunkStep = {
    ParameterCount: 0,
    Instructions: 1,
    Chunks: 2,
    Constants: 3,
    StackSize: 4,
    StepCount: 5,
};

// InstructionStep enum
export const InstructionStep = {
    Enum: 0,
    A: 1,
    B: 2,
    C: 3,
    StepCount: 4,
};

export const PrimaryIndicies = ['A', 'B', 'C'];

function shuffledRange(count) {
    const list = [];
    for (let i = 0; i < count; i++) list.push(i);
    for (let i = 0; i < list.length; i++) {
        const j = rng.nextInt(i, list.length);
        const tmp = list[i]; list[i] = list[j]; list[j] = tmp;
    }
    return list;
}

// ---------------------------------------------------------------------------
// NumberEquation (ScriptBuilder.cs) - obfuscates constant numbers into
// chains of BitXOR / subtraction steps.
// ---------------------------------------------------------------------------

export class NumberEquation {
    constructor(stepCount) {
        this.steps = [];
        this.values = [];
        for (let i = 0; i < stepCount; i++) {
            const step = rng.nextInt(0, 2);
            this.steps.push(step);
            this.values.push(rng.nextInt(0, 1000000));
        }
    }

    computeExpression(value) {
        for (let i = 0; i < this.steps.length; i++) {
            if (this.steps[i] === 0) value = value ^ this.values[i];
            else if (this.steps[i] === 1) value = value + this.values[i];
        }
        return value;
    }

    // Writes the INVERTED expression that decodes `Value` back to the constant.
    writeStatement() {
        let written = 'Value';
        for (let i = this.steps.length - 1; i >= 0; i--) {
            if (this.steps[i] === 0) written = `BitXOR(${written}, ${this.values[i]})`;
            else if (this.steps[i] === 1) written = `(${written}) - ${this.values[i]}`;
        }
        return written;
    }
}

// ---------------------------------------------------------------------------
// Bytecode mode glyph sets (ScriptBuilder.GenerateHeader). The emitted header
// swaps the base36-ish glyph set used by the blob decoder.
// ---------------------------------------------------------------------------

export const ByteCodeModes = {
    Default: {},
    Numbers: { glyph: '1234567890', pattern: '....' },
    Chinese: { glyph: '𡿂𡿃𡿄𡿅𡿆𡿇𡿈𡿉𡿊𡿋𡿌𡿍𡿎𡿏𡿐𡿑𡿒𡿓𡿔𡿕𡿖𡿗𡿘𡿙𡿚𡿛𡿜𡿝𡿞𡿟𡿠𡿡𡿢𡿣𡿤𡿥𡓷𡓸𡓹𡓺𡓻𡓼𡓽𡓾𡓿𡔀𡔁𡔂𡔃𡔄𡔅𡔆𡔇𡔈𡔉𡔊𡔋𡔌𡔍𡔎𡔏𡔐𡔑𡔒𡔓𡔔𡔕𡔖𡔗𡔘𡔙𡔚', pattern: '....' },
    Arabic: { glyph: 'ٶٷٸٺٻټٽپٿڀځڂڃڄڅچڇڈډڊڋڌڍڎڏڐڑڒݐݑݒݓݔݕݖݗݘݙݚݛݜݝݞݟݠݡݢݣݤݥݦݧݨݩݪݫݬݭݮݯݰݱݲݳݴݵݶݷݸݹݺݻݼݽݾݿ', pattern: '..' },
    Symbols1: { glyph: 'ꀀꀁꀂꀃꀄꀅꀆꀇꀈꀉꀊꀋꀌꀍꀎꀏꀐꀑꀒꀓꀔꀕꀖꀗꀘꀙꀚꀛꀜꀝꀞꀟꀠꀡꀢꀣꀤꀥꀦꀧꀨꀩꀪꀫꀬꀭꀮꀯꀰꀱꀲꀳꀴꀵꀶꀷꀸꀹꀺꀻꀼꀽꀾꀿꁀꁁꁂꁃꁄꁅꁆꁇꁈꁉꁊꁋꁌꁍꁎꁏꁐꁑꁒꁓꁔꁕꁖꁗꁘꁙꁚꁛ', pattern: '...' },
    HexLower: { glyph: 'abcdef123456789', pattern: '...' },
    HexUpper: { glyph: 'ABCDEF123456789', pattern: '...' },
    Korean: { glyph: '뗬뗭뗮뗯뗰뗱뗲뗳뗴뗵뗶뗷뗸뗹뗺뗻뗼뗽뗾뗿똀똁똂똃똄똅똆똇똈똉똊똋똌똍똎똏또똑똒똓똔똕똖똗똘똙똚똛똜똝똞똟똠똡똢똣똤똥똦똧똨똩똪똫똬똭똮똯똰똱똲똳똴똵똶똷똸똹똺똻', pattern: '...' },
    Symbols2: { glyph: '𒉧𒉨𒉩𒉪𒉫𒉬𒉭𒉮𒉯𒉰𒉱𒉲𒉳𒉴𒉵𒉶𒉷𒉸𒉹𒉺𒉻𒉼𒉽𒉾𒉿𒊀𒊁𒊂𒊃𒊄𒊅𒊆𒊇𒊈𒊉𒊊𒊋𒊌𒊍𒊎𒊏𒊐𒊑𒊒𒊓𒊔𒊕𒊖𒊗𒊘𒊙𒊚𒊛𒊜𒊝𒊞𒊟𒊠𒊡𒊢𒊣𒊤𒊥𒊦𒊧𒊨𒊩𒊪𒊫𒊬𒊭𒊮𒊯𒊰𒊱𒊲𒊳𒊴𒊵𒊶𒊷𒊸𒊹𒊺𒊻𒊼𒊽𒊾𒊿𒋀𒋁𒋂𒋃𒋄𒋅𒋆𒋇', pattern: '....' },
    Symbols3: { glyph: '𒐋𒐌𒐍𒐎𒐏𒐐𒐑𒐒𒐓𒐔𒐕𒐖𒐗𒐘𒐙𒐚𒐛𒐜𒐝𒐞𒐟𒐠𒐡𒐢𒐣𒐤𒐥𒐦𒐧𒐨𒐩𒐪𒐫𒐬𒐭𒐮𒐯𒐰𒐱𒐲𒐳𒐴𒐵𒐶𒐷𒐸𒐹𒐺𒐻𒐼𒐽𒐾𒐿𒑀𒑁𒑂𒑃𒑄𒑅𒑆𒑇𒑈𒑉𒑊𒑋𒑌𒑍𒑎𒑏𒑐𒑑𒑒𒑓𒑔𒑕𒑖𒑗𒑘𒑙𒑚𒑛𒑜𒑝𒑞𒑟𒑠𒑡𒑢𒑣𒑤𒑥𒑦𒑧𒑨𒑩𒑪', pattern: '....' },
    Emoji: { glyph: '🍅🍆🍇🍈🍉🍊🍋🍌🍍🍎🍏🍐🍑🍒🍓🍔🍕🍖🍗🍘🔏🔐🔑🔒🔓🔔😀😁😂😃😄😅😆😇😈😉😊😋😌😍😎😏😐😑😒😓😔😕😖😗😘😙😚😛😜😝😞😟😠😡😢😣😤😥😦😧😨😩😪😫😬😭😮😯😰😱', pattern: '....' },
    Greek: { glyph: '𝝄𝝅𝝆𝝇𝝈𝝉𝝊𝝋𝝌𝝍𝝎𝝏𝝐𝝑𝝒𝝓𝝔𝝕𝝖𝝗𝝘𝝙𝝚𝝛𝝜𝝝𝝞𝝟𝝠𝝡𝝢𝝣𝝤𝝥𝝦𝝧𝝨𝝩𝝪𝝫𝝬𝝭𝝮𝝯𝝰𝝱𝝲𝝳𝝴𝝵𝝶𝝷𝝸𝝹𝝺𝝻𝝼𝝽𝝾𝝿𝞀𝞁𝞂𝞃𝞄𝞅𝞆', pattern: '....' },
};

export class ObfuscationContext {
    constructor(settings = {}) {
        this.settings = {
            disableSuperOperators: settings.disableSuperOperators || false,
            maximumSecurityEnabled: settings.maximumSecurityEnabled || false,
            controlFlowObfuscation: settings.controlFlowObfuscation !== undefined ? settings.controlFlowObfuscation : true,
            constantEncryption: settings.constantEncryption !== undefined ? settings.constantEncryption : false,
            encryptAllStrings: settings.encryptAllStrings || false,
            disableAllMacros: settings.disableAllMacros || false,
            enhancedOutput: settings.enhancedOutput || false,
            enhancedConstantEncryption: settings.enhancedConstantEncryption || false,
            compressedOutput: settings.compressedOutput !== undefined ? settings.compressedOutput : true,
            premiumFormat: settings.premiumFormat || false,
            byteCodeMode: settings.byteCodeMode || 'Default',
            fakeConstants: settings.fakeConstants !== undefined ? settings.fakeConstants : 2000,
            antiEQHook: settings.antiEQHook || false,
        };

        // Primary XOR key used to encode the serialized bytecode blob.
        this.primaryXORKey = rng.nextInt(0, 256);
        this.initialPrimaryXORKey = this.primaryXORKey;

        this.xorKeys = [];
        for (let i = 0; i < 10; i++) this.xorKeys.push(rng.nextInt(0, 256));

        // Instruction field name pools (InstructionMap).
        this.instruction = {
            enum: getIndexListNoBrackets(),
            data: getIndexListNoBrackets(),
            A: getIndexListNoBrackets(),
            B: getIndexListNoBrackets(),
            C: getIndexListNoBrackets(),
            D: getIndexListNoBrackets(),
            E: getIndexListNoBrackets(),
        };

        // Chunk field name pools (ChunkMap).
        this.chunk = {
            parameterCount: getIndexListNoBrackets(),
            instructions: getIndexListNoBrackets(),
            chunks: getIndexListNoBrackets(),
            constants: getIndexListNoBrackets(),
            stackSize: getIndexListNoBrackets(),
            instructionPoint: getIndexListNoBrackets(),
        };

        // Chunk step order.
        this.chunkSteps = shuffledRange(ChunkStep.StepCount);

        // Instruction step orders (one shared + one per instruction type).
        this.instructionSteps = shuffledRange(InstructionStep.StepCount);
        this.instructionStepsABC = shuffledRange(InstructionStep.StepCount);
        this.instructionStepsABx = shuffledRange(InstructionStep.StepCount);
        this.instructionStepsAsBx = shuffledRange(InstructionStep.StepCount);
        this.instructionStepsAsBxC = shuffledRange(InstructionStep.StepCount);

        // Per-instruction-type deserializer step name lists.
        this.deserializerInstructionSteps = [];
        for (let type = 0; type < 6; type++) {
            const steps = [];
            for (let s = 0; s < InstructionStep.StepCount; s++) {
                steps.push({
                    value: s,
                    enum: this.instruction.enum[rng.nextInt(0, this.instruction.enum.length)],
                    A: this.instruction.A[rng.nextInt(0, this.instruction.A.length)],
                    B: this.instruction.B[rng.nextInt(0, this.instruction.B.length)],
                    C: this.instruction.C[rng.nextInt(0, this.instruction.C.length)],
                });
            }
            this.deserializerInstructionSteps.push(steps);
        }

        this.primaryIndicies = getIndexListPrimary();

        // Number equations keyed by encoded (hashed) constant value.
        this.numberEquations = new Map();
        const count = rng.nextInt(5, 15);
        for (let i = 0; i < count; i++) {
            this.numberEquations.set(rng.nextInt(0, 1000000000), new NumberEquation(rng.nextInt(3, 6)));
        }

        // Constant-type mapping: 6 increasing values then shuffled.
        let v = rng.nextInt(0, 16);
        const mapping = [v];
        for (let i = 0; i < 5; i++) {
            v += rng.nextInt(1, 16);
            mapping.push(v);
        }
        for (let i = 0; i < mapping.length; i++) {
            const j = rng.nextInt(i, mapping.length);
            const tmp = mapping[i]; mapping[i] = mapping[j]; mapping[j] = tmp;
        }
        this.constantMapping = mapping;

        // VIndex lookup used by RegisterMutation/IMutateCFlow handlers.
        this.instructionMapping = new Map();

        // Bytecode blob + formatting table (filled by ScriptBuilder.GenerateHeader).
        this.byteCode = '';
        this.formatTable = '';
    }
}

function getIndexListPrimary() {
    const list = PrimaryIndicies.slice();
    for (let i = 0; i < list.length; i++) {
        const j = rng.nextInt(i, list.length);
        const tmp = list[i]; list[i] = list[j]; list[j] = tmp;
    }
    return list;
}