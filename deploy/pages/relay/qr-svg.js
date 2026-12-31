/**
 * Cellar Relay — Zero-Dependency ISO/IEC 18004 QR Code SVG Generator
 *
 * Byte-mode encoder, Error Correction Level L, Versions 1..10 (up to 271 bytes
 * UTF-8; automatically selects the smallest fitting version). Runs 100% locally
 * with zero network calls or external libraries.
 */

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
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
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

const gfMul = (a, b) => (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];

function polyMul(p, q) {
  const out = new Uint8Array(p.length + q.length - 1);
  for (let i = 0; i < p.length; i++) {
    for (let j = 0; j < q.length; j++) out[i + j] ^= gfMul(p[i], q[j]);
  }
  return out;
}

export function rsGenerator(ecLen) {
  let g = new Uint8Array([1]);
  for (let i = 0; i < ecLen; i++) {
    g = polyMul(g, new Uint8Array([1, GF_EXP[i]]));
  }
  return g;
}

export function rsComputeRemainder(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const buf = new Uint8Array(data.length + ecLen);
  buf.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = buf[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        buf[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return buf.subarray(data.length);
}

// Level L parameters for Versions 1..10: [dataCodewords, ecPerBlock, blocks]
// (For V1..V10 Level L, group 2 is empty for V1-V6 & V7-V8; V9-V10 use exact ISO block tuples.)
const VERSION_SPEC_L = [
  null,
  { total: 19, ec: 7, blocks: [19], align: [] }, // V1 (21x21)
  { total: 34, ec: 10, blocks: [34], align: [6, 18] }, // V2 (25x25)
  { total: 55, ec: 15, blocks: [55], align: [6, 22] }, // V3 (29x29)
  { total: 80, ec: 20, blocks: [80], align: [6, 26] }, // V4 (33x33)
  { total: 108, ec: 26, blocks: [108], align: [6, 30] }, // V5 (37x37)
  { total: 136, ec: 18, blocks: [68, 68], align: [6, 34] }, // V6 (41x41)
  { total: 156, ec: 20, blocks: [78, 78], align: [6, 22, 38] }, // V7 (45x45)
  { total: 194, ec: 24, blocks: [97, 97], align: [6, 24, 42] }, // V8 (49x49)
  { total: 232, ec: 30, blocks: [116, 116], align: [6, 26, 46] }, // V9 (53x53)
  { total: 274, ec: 18, blocks: [68, 68, 69, 69], align: [6, 28, 50] }, // V10 (57x57)
];

function selectVersion(byteLen) {
  for (let v = 1; v < VERSION_SPEC_L.length; v++) {
    const countBits = v <= 9 ? 8 : 16;
    const capBits = VERSION_SPEC_L[v].total * 8;
    if (4 + countBits + byteLen * 8 <= capBits) return v;
  }
  return -1;
}

function buildCodewords(bytes, version) {
  const spec = VERSION_SPEC_L[version];
  const countBits = version <= 9 ? 8 : 16;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, countBits);
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);
  const maxBits = spec.total * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);
  const data = new Uint8Array(spec.total);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k];
    data[i] = b;
  }
  const padBytes = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.total; i++, p ^= 1) {
    data[i] = padBytes[p];
  }

  // Split into RS blocks & interleave
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const len of spec.blocks) {
    const slice = data.subarray(offset, offset + len);
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeRemainder(slice, spec.ec));
    offset += len;
  }
  const maxDataLen = Math.max(...spec.blocks);
  const out = [];
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]);
  }
  for (let i = 0; i < spec.ec; i++) {
    for (const blk of ecBlocks) out.push(blk[i]);
  }
  return new Uint8Array(out);
}

function makeBchFormat(ecLevelBits, maskId) {
  const data = (ecLevelBits << 3) | maskId;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function makeBchVersion(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function maskBit(maskId, r, c) {
  switch (maskId) {
    case 0: return ((r + c) & 1) === 0;
    case 1: return (r & 1) === 0;
    case 2: return (c % 3) === 0;
    case 3: return ((r + c) % 3) === 0;
    case 4: return (((r >> 1) + Math.floor(c / 3)) & 1) === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function createBaseMatrix(version) {
  const size = 17 + version * 4;
  const mat = Array.from({ length: size }, () => new Uint8Array(size));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, val) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    mat[r][c] = val ? 1 : 0;
    reserved[r][c] = 1;
  };

  const drawFinder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6 && (r === 0 || r === 6 || c === 0 || c === 6);
        const inCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setFunc(rr, cc, inOuter || inCenter);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  const align = VERSION_SPEC_L[version].align;
  for (const ar of align) {
    for (const ac of align) {
      if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(ar + dr, ac + dc, dark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    if (!reserved[6][i]) setFunc(6, i, (i & 1) === 0);
    if (!reserved[i][6]) setFunc(i, 6, (i & 1) === 0);
  }

  // Dark module
  setFunc(size - 8, 8, 1);

  // Reserve format info cells
  for (let i = 0; i <= 8; i++) {
    if (!reserved[8][i]) reserved[8][i] = 1;
    if (!reserved[i][8]) reserved[i][8] = 1;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1;
    if (i < 7) reserved[size - 1 - i][8] = 1;
  }

  // Version info (V7+)
  if (version >= 7) {
    const vbits = makeBchVersion(version);
    for (let i = 0; i < 18; i++) {
      const bit = (vbits >>> i) & 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(b, a, bit);
      setFunc(a, b, bit);
    }
  }

  return { size, mat, reserved };
}

function placeFormat(mat, size, maskId) {
  const fmt = makeBchFormat(0b01, maskId); // EC Level L = 01
  const getBit = i => (fmt >>> i) & 1;
  for (let i = 0; i <= 5; i++) mat[8][i] = getBit(14 - i);
  mat[8][7] = getBit(8);
  mat[8][8] = getBit(7);
  mat[7][8] = getBit(6);
  for (let i = 0; i <= 5; i++) mat[5 - i][8] = getBit(5 - i);
  for (let i = 0; i <= 7; i++) mat[8][size - 1 - i] = getBit(i);
  for (let i = 0; i <= 6; i++) mat[size - 1 - i][8] = getBit(14 - i);
}

function penaltyScore(mat, size) {
  let score = 0;
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (mat[r][c] === mat[r][c - 1]) run++;
      else { if (run >= 5) score += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (mat[r][c] === mat[r - 1][c]) run++;
      else { if (run >= 5) score += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = mat[r][c];
      if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) score += 3;
    }
  }
  return score;
}

/**
 * Encode arbitrary UTF-8 text into a QR Code boolean matrix (Versions 1..10, EC Level L).
 */
export function encodeQrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  const version = selectVersion(bytes.length);
  if (version === -1) {
    throw new Error(`Text too long for QR code (${bytes.length} bytes; max 271 bytes at EC Level L).`);
  }
  const codewords = buildCodewords(bytes, version);
  const { size, mat: baseMat, reserved } = createBaseMatrix(version);

  // Place data bits zig-zag upward/downward from right to left
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? (size - 1 - step) : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (!reserved[r][c]) {
          const bit = bitIdx < totalBits
            ? ((codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1)
            : 0;
          baseMat[r][c] = bit;
          bitIdx++;
        }
      }
    }
    upward = !upward;
  }

  let bestMask = 0;
  let bestScore = Infinity;
  let bestMat = null;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseMat.map(row => new Uint8Array(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!reserved[r][c] && maskBit(mask, r, c)) candidate[r][c] ^= 1;
      }
    }
    placeFormat(candidate, size, mask);
    const s = penaltyScore(candidate, size);
    if (s < bestScore) {
      bestScore = s;
      bestMask = mask;
      bestMat = candidate;
    }
  }

  return { version, size, mask: bestMask, modules: bestMat };
}

/**
 * Render a crisp inline SVG QR code with compact horizontal run-length paths.
 */
export function renderQrSvg(text, { quietZone = 4, dark = '#090d16', light = '#ffffff', sizePx = 220 } = {}) {
  const { size, modules, version } = encodeQrMatrix(text);
  const full = size + quietZone * 2;
  const parts = [];
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (!modules[r][c]) { c++; continue; }
      let len = 1;
      while (c + len < size && modules[r][c + len]) len++;
      parts.push(`M${c + quietZone},${r + quietZone}h${len}v1h-${len}z`);
      c += len;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="QR Code (version ${version})"><rect width="${full}" height="${full}" fill="${light}"/><path d="${parts.join('')}" fill="${dark}"/></svg>`;
}
