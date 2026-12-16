export {};

/**
 * 零依赖 QR Code (Byte 模式, ECC-L, Version 1~10) SVG Data URL 生成器。
 * 用于把 NapCat 返回的登录链接直接转成前端 <img> 可展示的 data:image/svg+xml;base64,... 图片。
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
    let x = 1;
    for (let i = 0; i < 255; i++) {
        GF_EXP[i] = x;
        GF_LOG[x] = i;
        x <<= 1;
        if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
        GF_EXP[i] = GF_EXP[i - 255]!;
    }
})();

function gfMul(a: number, b: number): number {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(ecLen: number): Uint8Array {
    let poly = new Uint8Array([1]);
    for (let i = 0; i < ecLen; i++) {
        const next = new Uint8Array(poly.length + 1);
        const factor = GF_EXP[i]!;
        for (let j = 0; j < poly.length; j++) {
            next[j] = (next[j]! ^ poly[j]!) & 0xff;
            next[j + 1] = (next[j + 1]! ^ gfMul(poly[j]!, factor)) & 0xff;
        }
        poly = next;
    }
    return poly;
}

function rsComputeEc(data: Uint8Array, ecLen: number): Uint8Array {
    const gen = rsGeneratorPoly(ecLen);
    const buf = new Uint8Array(data.length + ecLen);
    buf.set(data);
    for (let i = 0; i < data.length; i++) {
        const coef = buf[i]!;
        if (coef !== 0) {
            for (let j = 0; j < gen.length; j++) {
                buf[i + j] = (buf[i + j]! ^ gfMul(gen[j]!, coef)) & 0xff;
            }
        }
    }
    return buf.slice(data.length);
}

interface VersionSpec {
    version: number;
    totalCodewords: number;
    ecPerBlock: number;
    blocks: [number, number][]; // [count, dataCodewordsPerBlock]
    align: number[];
}

// ECC Level L specifications for versions 1..10 (supports up to 271 bytes in Byte mode)
const VERSIONS: VersionSpec[] = [
    { version: 1, totalCodewords: 26, ecPerBlock: 7, blocks: [[1, 19]], align: [] },
    { version: 2, totalCodewords: 44, ecPerBlock: 10, blocks: [[1, 34]], align: [6, 18] },
    { version: 3, totalCodewords: 70, ecPerBlock: 15, blocks: [[1, 55]], align: [6, 22] },
    { version: 4, totalCodewords: 100, ecPerBlock: 20, blocks: [[1, 80]], align: [6, 26] },
    { version: 5, totalCodewords: 134, ecPerBlock: 26, blocks: [[1, 108]], align: [6, 30] },
    { version: 6, totalCodewords: 172, ecPerBlock: 18, blocks: [[2, 68]], align: [6, 34] },
    { version: 7, totalCodewords: 196, ecPerBlock: 20, blocks: [[2, 78]], align: [6, 22, 38] },
    { version: 8, totalCodewords: 242, ecPerBlock: 24, blocks: [[2, 97]], align: [6, 24, 42] },
    { version: 9, totalCodewords: 292, ecPerBlock: 30, blocks: [[2, 116]], align: [6, 26, 46] },
    { version: 10, totalCodewords: 346, ecPerBlock: 18, blocks: [[2, 68], [2, 69]], align: [6, 28, 50] },
];

function selectVersion(byteLen: number): VersionSpec {
    for (const spec of VERSIONS) {
        const dataCapacity = spec.blocks.reduce((sum, [cnt, dc]) => sum + cnt * dc, 0);
        const countBits = spec.version <= 9 ? 8 : 16;
        const neededBits = 4 + countBits + byteLen * 8;
        if (neededBits <= dataCapacity * 8) return spec;
    }
    throw new Error(`QR text too long (${byteLen} bytes)`);
}

function encodeData(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
    const dataCapacity = spec.blocks.reduce((sum, [cnt, dc]) => sum + cnt * dc, 0);
    const bits: number[] = [];
    const pushBits = (val: number, len: number) => {
        for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };

    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
    for (const b of bytes) pushBits(b, 8);

    const maxBits = dataCapacity * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < termLen; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataBytes = new Uint8Array(dataCapacity);
    for (let i = 0; i < bits.length; i += 8) {
        let b = 0;
        for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]!;
        dataBytes[i >> 3] = b;
    }
    const padBytes = [0xec, 0x11];
    for (let i = bits.length >> 3, p = 0; i < dataCapacity; i++, p++) {
        dataBytes[i] = padBytes[p & 1]!;
    }

    const dataBlocks: Uint8Array[] = [];
    const ecBlocks: Uint8Array[] = [];
    let offset = 0;
    for (const [count, dc] of spec.blocks) {
        for (let i = 0; i < count; i++) {
            const block = dataBytes.slice(offset, offset + dc);
            offset += dc;
            dataBlocks.push(block);
            ecBlocks.push(rsComputeEc(block, spec.ecPerBlock));
        }
    }

    const out: number[] = [];
    const maxDc = Math.max(...dataBlocks.map(b => b.length));
    for (let i = 0; i < maxDc; i++) {
        for (const b of dataBlocks) {
            if (i < b.length) out.push(b[i]!);
        }
    }
    for (let i = 0; i < spec.ecPerBlock; i++) {
        for (const b of ecBlocks) out.push(b[i]!);
    }
    return new Uint8Array(out);
}

function buildMatrix(spec: VersionSpec, codewords: Uint8Array): Uint8Array[] {
    const size = spec.version * 4 + 17;
    const grid = Array.from({ length: size }, () => new Uint8Array(size));
    const reserved = Array.from({ length: size }, () => new Uint8Array(size));

    const setModule = (r: number, c: number, dark: boolean, isFunc = true) => {
        if (r < 0 || c < 0 || r >= size || c >= size) return;
        grid[r]![c] = dark ? 1 : 0;
        if (isFunc) reserved[r]![c] = 1;
    };

    const drawFinder = (top: number, left: number) => {
        for (let r = -1; r <= 7; r++) {
            for (let c = -1; c <= 7; c++) {
                const rr = top + r;
                const cc = left + c;
                if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
                const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
                const dark = inOuter && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
                setModule(rr, cc, dark, true);
            }
        }
    };

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    for (let i = 8; i < size - 8; i++) {
        setModule(6, i, i % 2 === 0, true);
        setModule(i, 6, i % 2 === 0, true);
    }
    setModule(size - 8, 8, true, true);

    if (spec.align.length > 0) {
        for (const r of spec.align) {
            for (const c of spec.align) {
                if (reserved[r]![c]) continue;
                for (let dr = -2; dr <= 2; dr++) {
                    for (let dc = -2; dc <= 2; dc++) {
                        const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
                        setModule(r + dr, c + dc, dark, true);
                    }
                }
            }
        }
    }

    // Reserve format info cells
    for (let i = 0; i < 9; i++) {
        if (i !== 6) {
            reserved[8]![i] = 1;
            reserved[i]![8] = 1;
        }
    }
    for (let i = size - 8; i < size; i++) {
        reserved[8]![i] = 1;
        reserved[i]![8] = 1;
    }

    // Reserve version info for >= 7
    if (spec.version >= 7) {
        for (let i = 0; i < 6; i++) {
            for (let j = 0; j < 3; j++) {
                reserved[i]![size - 11 + j] = 1;
                reserved[size - 11 + j]![i] = 1;
            }
        }
    }

    // Place data bits
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let upward = true;
    for (let col = size - 1; col > 0; col -= 2) {
        if (col === 6) col--;
        for (let step = 0; step < size; step++) {
            const row = upward ? size - 1 - step : step;
            for (let dx = 0; dx < 2; dx++) {
                const c = col - dx;
                if (reserved[row]![c]) continue;
                let dark = false;
                if (bitIdx < totalBits) {
                    dark = ((codewords[bitIdx >> 3]! >> (7 - (bitIdx & 7))) & 1) === 1;
                    bitIdx++;
                }
                grid[row]![c] = dark ? 1 : 0;
            }
        }
        upward = !upward;
    }

    // Choose mask 0 ((r + c) % 2 === 0) or best of 0..7
    const maskFns = [
        (r: number, c: number) => (r + c) % 2 === 0,
        (r: number) => r % 2 === 0,
        (_r: number, c: number) => c % 3 === 0,
        (r: number, c: number) => (r + c) % 3 === 0,
        (r: number, c: number) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
        (r: number, c: number) => ((r * c) % 2) + ((r * c) % 3) === 0,
        (r: number, c: number) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
        (r: number, c: number) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
    ];

    const applyMaskAndFormat = (maskId: number): Uint8Array[] => {
        const m = grid.map(row => new Uint8Array(row));
        const fn = maskFns[maskId]!;
        for (let r = 0; r < size; r++) {
            for (let c = 0; c < size; c++) {
                if (!reserved[r]![c] && fn(r, c)) {
                    m[r]![c] ^= 1;
                }
            }
        }
        // Format info: ECC-L (01) + maskId (3 bits)
        const data5 = (0b01 << 3) | maskId;
        let rem = data5 << 10;
        for (let i = 14; i >= 10; i--) {
            if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
        }
        const fmt = ((data5 << 10) | rem) ^ 0x5412;
        const fmtCoordsA: [number, number][] = [
            [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
            [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
        ];
        const fmtCoordsB: [number, number][] = [
            [8, size - 1], [8, size - 2], [8, size - 3], [8, size - 4],
            [8, size - 5], [8, size - 6], [8, size - 7], [8, size - 8],
            [size - 7, 8], [size - 6, 8], [size - 5, 8], [size - 4, 8],
            [size - 3, 8], [size - 2, 8], [size - 1, 8],
        ];
        for (let i = 0; i < 15; i++) {
            const bit = (fmt >> i) & 1;
            const [ra, ca] = fmtCoordsA[i]!;
            const [rb, cb] = fmtCoordsB[i]!;
            m[ra]![ca] = bit;
            m[rb]![cb] = bit;
        }
        if (spec.version >= 7) {
            let vRem = spec.version << 12;
            for (let i = 17; i >= 12; i--) {
                if ((vRem >> i) & 1) vRem ^= 0x1f25 << (i - 12);
            }
            const verBits = (spec.version << 12) | vRem;
            for (let i = 0; i < 18; i++) {
                const bit = (verBits >> i) & 1;
                const r = Math.floor(i / 3);
                const c = size - 11 + (i % 3);
                m[r]![c] = bit;
                m[c]![r] = bit;
            }
        }
        return m;
    };

    const penaltyScore = (m: Uint8Array[]): number => {
        let score = 0;
        for (let r = 0; r < size; r++) {
            let run = 1;
            for (let c = 1; c < size; c++) {
                if (m[r]![c] === m[r]![c - 1]) {
                    run++;
                    if (run === 5) score += 3;
                    else if (run > 5) score += 1;
                } else {
                    run = 1;
                }
            }
        }
        for (let c = 0; c < size; c++) {
            let run = 1;
            for (let r = 1; r < size; r++) {
                if (m[r]![c] === m[r - 1]![c]) {
                    run++;
                    if (run === 5) score += 3;
                    else if (run > 5) score += 1;
                } else {
                    run = 1;
                }
            }
        }
        return score;
    };

    let bestMatrix = applyMaskAndFormat(0);
    let bestScore = penaltyScore(bestMatrix);
    for (let id = 1; id < 8; id++) {
        const cand = applyMaskAndFormat(id);
        const s = penaltyScore(cand);
        if (s < bestScore) {
            bestScore = s;
            bestMatrix = cand;
        }
    }
    return bestMatrix;
}

export function qrToSvgDataUrl(text: string, margin = 2): string {
    const bytes = Buffer.from(String(text || ''), 'utf8');
    const spec = selectVersion(bytes.length);
    const codewords = encodeData(bytes, spec);
    const matrix = buildMatrix(spec, codewords);
    const size = matrix.length;
    const total = size + margin * 2;

    const paths: string[] = [];
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            if (matrix[r]![c]) {
                paths.push(`M${c + margin},${r + margin}h1v1h-1z`);
            }
        }
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${paths.join('')}" fill="#000000"/></svg>`;
    return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}
