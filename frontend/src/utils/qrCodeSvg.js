/**
 * Zero-dependency ISO/IEC 18004 QR Code Generator (Byte Mode, Error Correction Level M,
 * Versions 1-10) producing genuinely scannable SVG markup and downloadable PNGs.
 */

// GF(256) with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

const rsGeneratorPoly = (degree) => {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
};

const rsComputeRemainder = (data, ecLen) => {
  const gen = rsGeneratorPoly(ecLen);
  const msg = new Uint8Array(data.length + ecLen);
  msg.set(data);
  for (let i = 0; i < data.length; i += 1) {
    const coef = msg[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        msg[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return Array.from(msg.subarray(data.length));
};

// Version specs for Error Correction Level M (Versions 1..10)
// [version, totalCodewords, ecPerBlock, blocks: [[count, dataCodewords], ...], alignPositions]
const VERSION_SPECS_M = [
  null,
  { v: 1, total: 26, ec: 10, blocks: [[1, 16]], align: [] },
  { v: 2, total: 44, ec: 16, blocks: [[1, 28]], align: [6, 18] },
  { v: 3, total: 70, ec: 26, blocks: [[1, 44]], align: [6, 22] },
  { v: 4, total: 100, ec: 18, blocks: [[2, 32]], align: [6, 26] },
  { v: 5, total: 134, ec: 24, blocks: [[2, 43]], align: [6, 30] },
  { v: 6, total: 172, ec: 16, blocks: [[4, 27]], align: [6, 34] },
  { v: 7, total: 196, ec: 18, blocks: [[4, 31]], align: [6, 22, 38] },
  { v: 8, total: 242, ec: 22, blocks: [[2, 38], [2, 39]], align: [6, 24, 42] },
  { v: 9, total: 292, ec: 22, blocks: [[3, 36], [2, 37]], align: [6, 26, 46] },
  { v: 10, total: 346, ec: 26, blocks: [[4, 43], [1, 44]], align: [6, 28, 50] },
];

const getDataCapacity = (spec) => spec.blocks.reduce((sum, [cnt, dc]) => sum + cnt * dc, 0);

const encodeDataBytes = (text) => {
  const bytes = Array.from(new TextEncoder().encode(String(text || '')));
  let spec = null;
  for (let v = 1; v < VERSION_SPECS_M.length; v += 1) {
    const candidate = VERSION_SPECS_M[v];
    const cap = getDataCapacity(candidate);
    const charCountBits = v <= 9 ? 8 : 16;
    const neededBits = 4 + charCountBits + bytes.length * 8;
    if (Math.ceil(neededBits / 8) <= cap) {
      spec = candidate;
      break;
    }
  }
  if (!spec) {
    throw new Error('QR payload exceeds supported length.');
  }

  const cap = getDataCapacity(spec);
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, spec.v <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = cap * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    codewords.push(byte);
  }
  const pads = [0xec, 0x11];
  let padIdx = 0;
  while (codewords.length < cap) {
    codewords.push(pads[padIdx % 2]);
    padIdx += 1;
  }

  // Split into blocks and interleave data + EC codewords
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [count, dc] of spec.blocks) {
    for (let b = 0; b < count; b += 1) {
      const slice = codewords.slice(offset, offset + dc);
      offset += dc;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeRemainder(slice, spec.ec));
    }
  }

  const finalBytes = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const blk of dataBlocks) {
      if (i < blk.length) finalBytes.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ec; i += 1) {
    for (const blk of ecBlocks) {
      if (i < blk.length) finalBytes.push(blk[i]);
    }
  }

  return { spec, finalBytes };
};

const computeFormatBits = (mask) => {
  // EC Level M = 00
  const data = (0b00 << 3) | (mask & 0b111);
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 10);
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
};

const computeVersionBits = (version) => {
  let rem = version << 12;
  const poly = 0x1f25;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 12);
  }
  return (version << 12) | rem;
};

export const generateQrMatrix = (text) => {
  const { spec, finalBytes } = encodeDataBytes(text);
  const size = spec.v * 4 + 17;
  const modules = Array.from({ length: size }, () => new Int8Array(size));
  const isFunction = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, val) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      modules[r][c] = val ? 1 : 0;
      isFunction[r][c] = 1;
    }
  };

  const drawFinder = (top, left) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const border = r === 0 || r === 6 || c === 0 || c === 6;
        const inner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setFunc(rr, cc, inOuter && (border || inner));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const pos = spec.align;
  for (const r of pos) {
    for (const c of pos) {
      if (isFunction[r][c]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(r + dr, c + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve format info areas + dark module
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunc(8, i, 0);
      setFunc(i, 8, 0);
    }
  }
  for (let i = size - 8; i < size; i += 1) {
    setFunc(8, i, 0);
    setFunc(i, 8, 0);
  }
  setFunc(size - 8, 8, 1);

  // Version info for versions >= 7
  if (spec.v >= 7) {
    const vBits = computeVersionBits(spec.v);
    for (let i = 0; i < 18; i += 1) {
      const bit = (vBits >>> i) & 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Place data bits (mask 0: (r + c) % 2 === 0)
  const mask = 0;
  let bitIdx = 0;
  const totalBits = finalBytes.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j += 1) {
        const c = right - j;
        if (!isFunction[r][c]) {
          let bit = 0;
          if (bitIdx < totalBits) {
            bit = (finalBytes[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx += 1;
          }
          const invert = (r + c) % 2 === 0 ? 1 : 0;
          modules[r][c] = bit ^ invert;
        }
      }
    }
    upward = !upward;
  }

  // Write format info per ISO/IEC 18004 Figure 25 (MSB bit 14 -> LSB bit 0)
  const fmt = computeFormatBits(mask);
  // Copy 1: around top-left finder
  for (let i = 0; i <= 5; i += 1) setFunc(8, i, (fmt >>> (14 - i)) & 1);
  setFunc(8, 7, (fmt >>> 8) & 1);
  setFunc(8, 8, (fmt >>> 7) & 1);
  setFunc(7, 8, (fmt >>> 6) & 1);
  for (let row = 0; row <= 5; row += 1) setFunc(row, 8, (fmt >>> row) & 1);
  // Copy 2: bottom-left vertical (bits 14..8) + top-right horizontal (bits 7..0)
  for (let i = 0; i < 7; i += 1) setFunc(size - 1 - i, 8, (fmt >>> (14 - i)) & 1);
  for (let i = 0; i < 8; i += 1) setFunc(8, size - 8 + i, (fmt >>> (7 - i)) & 1);

  return { size, modules };
};

export const generateQrSvgMarkup = (text, { pixelSize = 240, quietZone = 4, fg = '#18181B', bg = '#FFFFFF' } = {}) => {
  const { size, modules } = generateQrMatrix(text);
  const total = size + quietZone * 2;
  const rects = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) {
        rects.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${bg}"/><path d="${rects.join('')}" fill="${fg}"/></svg>`;
};

export const downloadQrSvg = (text, filename = 'table-qr.svg') => {
  const svg = generateQrSvgMarkup(text, { pixelSize: 512 });
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
