// Compact perceptual snapshot hash for UI screens:
//   v1:<visual-128-hex (512 bits)>:<tree-64-hex (256 bits)>
//
// Visual hash (512 bits = 8 chunks in a 2×4 mobile-proportioned grid, 64 bits per chunk):
//   - 24 bits: horizontal dHash (4×6 comparisons on a 5×6 luminance grid of the chunk)
//   - 24 bits: vertical   dHash (4×6 comparisons on a 4×7 luminance grid of the chunk)
//   - 16 bits: color signature (top half + bottom half of the chunk, each RGB 3-3-2)
//
// Component tree hash (256 bits):
//   - 256-bit SimHash over visible Views / Compose semantics / generic UI trees
//     (class/role, quantized bounds, text/contentDescription, resourceName/testTag, state).
//
// Pure ESM, zero dependencies, runs in Browser, Web Worker, and Node.js.

export const HASH_VERSION = 'v1';
export const CHUNK_COLS = 2;
export const CHUNK_ROWS = 4;
export const CHUNK_COUNT = CHUNK_COLS * CHUNK_ROWS; // 8 chunks
export const CHUNK_BYTES = 8; // 64 bits per chunk: 3B H-dHash + 3B V-dHash + 2B RGB332 color
export const VISUAL_BYTES = CHUNK_COUNT * CHUNK_BYTES; // 64 bytes = 512 bits = 128 hex chars
export const TREE_BITS = 256;
export const TREE_BYTES = TREE_BITS / 8; // 32 bytes = 256 bits = 64 hex chars

const STRUCTURE_BITS_PER_CHUNK = 48; // 24 horizontal + 24 vertical
const DEFAULT_STRUCTURE_WEIGHT = 0.65;
const DEFAULT_COLOR_WEIGHT = 0.35;
const DEFAULT_VISUAL_WEIGHT = 0.65;
const DEFAULT_TREE_WEIGHT = 0.35;

const POPCOUNT_BYTE = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let n = i, c = 0;
  while (n) { n &= n - 1; c++; }
  POPCOUNT_BYTE[i] = c;
}

const round2 = value => Math.round(value * 100) / 100;

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function hexToBytes(hex, expectedBytes, label) {
  if (typeof hex !== 'string' || hex.length !== expectedBytes * 2 || !/^[0-9a-f]+$/i.test(hex)) {
    throw new Error(`Invalid ${label} hash: expected ${expectedBytes * 2} hex characters.`);
  }
  const out = new Uint8Array(expectedBytes);
  for (let i = 0; i < expectedBytes; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Flattens a nested View snapshot ({ views: [...] }) in drawing order with window-relative bounds. */
function flattenViews(snapshot) {
  const out = [];
  const visit = (view, depth, offset, shown) => {
    if (!view || typeof view !== 'object' || out.length >= 4096 || depth > 96) return;
    const b = (view.laidOut !== false && view.bounds) ? view.bounds : null;
    const own = b ? { x: offset.x + b.left, y: offset.y + b.top } : offset;
    const visible = shown && view.visible !== false && view.visibility !== 4 && view.visibility !== 8;
    out.push({
      id: view.id ?? null,
      depth,
      type: view.type ?? null,
      kind: view.kind ?? null,
      text: typeof view.text === 'string' ? view.text : null,
      contentDescription: view.contentDescription ?? null,
      androidId: view.androidId ?? null,
      resourceName: typeof view.resourceName === 'string' ? view.resourceName : null,
      visible,
      clickable: !!(view.hasClickListener ?? view.clickable),
      bounds: b ? {
        left: round2(own.x),
        top: round2(own.y),
        right: round2(own.x + b.right - b.left),
        bottom: round2(own.y + b.bottom - b.top),
      } : null,
    });
    for (const child of view.children ?? []) visit(child, depth + 1, own, visible);
  };
  for (const root of snapshot?.views ?? []) {
    visit(
      root,
      0,
      { x: root.windowSurface?.x ?? 0, y: root.windowSurface?.y ?? 0 },
      root.windowSurface?.visible !== false,
    );
  }
  return out;
}

/** Extracts { data: Uint8ClampedArray|Uint8Array, width, height } from a pixel buffer or Canvas. */
function extractPixels(source) {
  if (!source || typeof source !== 'object') throw new Error('Visual hash requires an ImageData/RGBA object or Canvas.');
  if (typeof source.getContext === 'function') {
    const width = source.width | 0, height = source.height | 0;
    if (!(width > 0 && height > 0)) throw new Error('Canvas has empty dimensions.');
    const ctx = source.getContext('2d');
    if (!ctx || typeof ctx.getImageData !== 'function') throw new Error('Canvas 2D context is not available.');
    const img = ctx.getImageData(0, 0, width, height);
    return { data: img.data, width, height };
  }
  const width = source.width | 0, height = source.height | 0;
  const data = source.data;
  if (!(width > 0 && height > 0) || !data || data.length < width * height * 4) {
    throw new Error('Invalid RGBA pixel buffer: expected { data, width, height } with length >= width * height * 4.');
  }
  return { data, width, height };
}

/** Area-averaged RGBA over a floating-point rectangle [x0, x1) × [y0, y1) inside (width, height). */
function sampleRegionRgb(data, width, height, x0, y0, x1, y1) {
  const ix0 = Math.max(0, Math.min(width - 1, Math.floor(x0)));
  const iy0 = Math.max(0, Math.min(height - 1, Math.floor(y0)));
  const ix1 = Math.max(ix0 + 1, Math.min(width, Math.ceil(x1)));
  const iy1 = Math.max(iy0 + 1, Math.min(height, Math.ceil(y1)));
  let r = 0, g = 0, b = 0, count = 0;
  for (let y = iy0; y < iy1; y++) {
    let idx = (y * width + ix0) * 4;
    for (let x = ix0; x < ix1; x++, idx += 4) {
      r += data[idx];
      g += data[idx + 1];
      b += data[idx + 2];
      count++;
    }
  }
  if (!count) return { r: 0, g: 0, b: 0, luma: 0 };
  const mr = r / count, mg = g / count, mb = b / count;
  // Rec. 709 luminance
  return { r: mr, g: mg, b: mb, luma: 0.2126 * mr + 0.7152 * mg + 0.0722 * mb };
}

/** Encodes RGB [0..255] into 8-bit RGB 3-3-2 (RRRGGGBB). */
function encodeRgb332(r, g, b) {
  const r3 = Math.max(0, Math.min(7, Math.round((r / 255) * 7)));
  const g3 = Math.max(0, Math.min(7, Math.round((g / 255) * 7)));
  const b2 = Math.max(0, Math.min(3, Math.round((b / 255) * 3)));
  return (r3 << 5) | (g3 << 2) | b2;
}

/** Normalized channel difference [0..1] between two RGB 3-3-2 bytes. */
function rgb332Distance(a, b) {
  const dr = Math.abs(((a >> 5) & 7) - ((b >> 5) & 7)) / 7;
  const dg = Math.abs(((a >> 2) & 7) - ((b >> 2) & 7)) / 7;
  const db = Math.abs((a & 3) - (b & 3)) / 3;
  // Perceptual weights (green > red > blue)
  return 0.30 * dr + 0.59 * dg + 0.11 * db;
}

/** Computes a 512-bit (128-hex-char) chunked visual + color hash from RGBA pixels or a Canvas. */
export function computeVisualHash(source) {
  const { data, width, height } = extractPixels(source);
  const bytes = new Uint8Array(VISUAL_BYTES);
  const chunkW = width / CHUNK_COLS;
  const chunkH = height / CHUNK_ROWS;

  for (let row = 0; row < CHUNK_ROWS; row++) {
    for (let col = 0; col < CHUNK_COLS; col++) {
      const chunkIdx = row * CHUNK_COLS + col;
      const base = chunkIdx * CHUNK_BYTES;
      const cx0 = col * chunkW;
      const cy0 = row * chunkH;

      // 1) Horizontal dHash: 5×6 luminance grid -> 4×6 = 24 bits (3 bytes)
      const hCols = 5, hRows = 6;
      const hGrid = new Float64Array(hCols * hRows);
      const hCellW = chunkW / hCols, hCellH = chunkH / hRows;
      for (let gy = 0; gy < hRows; gy++) {
        for (let gx = 0; gx < hCols; gx++) {
          hGrid[gy * hCols + gx] = sampleRegionRgb(
            data, width, height,
            cx0 + gx * hCellW, cy0 + gy * hCellH,
            cx0 + (gx + 1) * hCellW, cy0 + (gy + 1) * hCellH,
          ).luma;
        }
      }
      let hBits = 0;
      for (let gy = 0; gy < hRows; gy++) {
        for (let gx = 0; gx < hCols - 1; gx++) {
          const left = hGrid[gy * hCols + gx];
          const right = hGrid[gy * hCols + gx + 1];
          hBits = (hBits << 1) | (left > right ? 1 : 0);
        }
      }
      bytes[base] = (hBits >>> 16) & 0xff;
      bytes[base + 1] = (hBits >>> 8) & 0xff;
      bytes[base + 2] = hBits & 0xff;

      // 2) Vertical dHash: 4×7 luminance grid -> 4×6 = 24 bits (3 bytes)
      const vCols = 4, vRows = 7;
      const vGrid = new Float64Array(vCols * vRows);
      const vCellW = chunkW / vCols, vCellH = chunkH / vRows;
      for (let gy = 0; gy < vRows; gy++) {
        for (let gx = 0; gx < vCols; gx++) {
          vGrid[gy * vCols + gx] = sampleRegionRgb(
            data, width, height,
            cx0 + gx * vCellW, cy0 + gy * vCellH,
            cx0 + (gx + 1) * vCellW, cy0 + (gy + 1) * vCellH,
          ).luma;
        }
      }
      let vBits = 0;
      for (let gy = 0; gy < vRows - 1; gy++) {
        for (let gx = 0; gx < vCols; gx++) {
          const top = vGrid[gy * vCols + gx];
          const bottom = vGrid[(gy + 1) * vCols + gx];
          vBits = (vBits << 1) | (top > bottom ? 1 : 0);
        }
      }
      bytes[base + 3] = (vBits >>> 16) & 0xff;
      bytes[base + 4] = (vBits >>> 8) & 0xff;
      bytes[base + 5] = vBits & 0xff;

      // 3) Color signature: top half + bottom half of chunk, each RGB 3-3-2 (2 bytes)
      const midY = cy0 + chunkH / 2;
      const topRgb = sampleRegionRgb(data, width, height, cx0, cy0, cx0 + chunkW, midY);
      const botRgb = sampleRegionRgb(data, width, height, cx0, midY, cx0 + chunkW, cy0 + chunkH);
      bytes[base + 6] = encodeRgb332(topRgb.r, topRgb.g, topRgb.b);
      bytes[base + 7] = encodeRgb332(botRgb.r, botRgb.g, botRgb.b);
    }
  }

  return bytesToHex(bytes);
}

/** Compares two 512-bit visual hashes and returns global + per-chunk percentages. */
export function compareVisualHash(hashA, hashB, {
  structureWeight = DEFAULT_STRUCTURE_WEIGHT,
  colorWeight = DEFAULT_COLOR_WEIGHT,
  chunkThreshold = 10,
  ignoreChunks = [],
} = {}) {
  const a = hexToBytes(hashA, VISUAL_BYTES, 'visual');
  const b = hexToBytes(hashB, VISUAL_BYTES, 'visual');
  const ignoredSet = new Set(ignoreChunks);
  const weightSum = structureWeight + colorWeight || 1;
  const sw = structureWeight / weightSum;
  const cw = colorWeight / weightSum;

  const chunks = [];
  let activeCount = 0;
  let sumStructure = 0, sumColor = 0, sumTotal = 0;
  let maxChunkDiff = 0;

  for (let i = 0; i < CHUNK_COUNT; i++) {
    const base = i * CHUNK_BYTES;
    let structBitsDiff = 0;
    for (let j = 0; j < 6; j++) structBitsDiff += POPCOUNT_BYTE[a[base + j] ^ b[base + j]];
    const structureDiff = (structBitsDiff / STRUCTURE_BITS_PER_CHUNK) * 100;

    const topColorDiff = rgb332Distance(a[base + 6], b[base + 6]);
    const botColorDiff = rgb332Distance(a[base + 7], b[base + 7]);
    const colorDiff = ((topColorDiff + botColorDiff) / 2) * 100;

    const totalDiff = sw * structureDiff + cw * colorDiff;
    const ignored = ignoredSet.has(i);
    const row = Math.floor(i / CHUNK_COLS);
    const col = i % CHUNK_COLS;

    const entry = {
      index: i,
      row,
      col,
      label: `r${row}c${col}`,
      totalDiff: round2(totalDiff),
      structureDiff: round2(structureDiff),
      colorDiff: round2(colorDiff),
      ignored,
    };
    chunks.push(entry);

    if (!ignored) {
      activeCount++;
      sumStructure += structureDiff;
      sumColor += colorDiff;
      sumTotal += totalDiff;
      if (totalDiff > maxChunkDiff) maxChunkDiff = totalDiff;
    }
  }

  const denom = activeCount || 1;
  const changedChunks = chunks
    .filter(c => !c.ignored && c.totalDiff >= chunkThreshold)
    .sort((x, y) => y.totalDiff - x.totalDiff);

  return {
    exact: hashA.toLowerCase() === hashB.toLowerCase(),
    totalDiff: round2(sumTotal / denom),
    structureDiff: round2(sumStructure / denom),
    colorDiff: round2(sumColor / denom),
    maxChunkDiff: round2(maxChunkDiff),
    chunks,
    changedChunks,
  };
}

// ---------------------------------------------------------------------------
// Component Tree Hash (256-bit SimHash over View hierarchy + Compose semantics)
// ---------------------------------------------------------------------------

const simpleType = type => {
  const s = String(type ?? '').replace(/^L|;$/g, '').replaceAll('/', '.');
  return s.slice(s.lastIndexOf('.') + 1) || s || 'Node';
};

/** Quantizes a coordinate relative to screen dimension into 0..20 buckets (~5% steps). */
function quantize(value, span) {
  if (!Number.isFinite(value) || !(span > 0)) return 0;
  return Math.max(0, Math.min(20, Math.round((value / span) * 20)));
}

/** Extracts weighted canonical features from an Android/Compose snapshot or generic UI tree. */
export function extractTreeFeatures(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return [];
  const counts = new Map();
  const features = [];
  const add = (key, weight = 1) => {
    const n = counts.get(key) ?? 0;
    counts.set(key, n + 1);
    features.push({ key: `${key}#${n}`, weight });
  };

  // Case 1: Android View + Compose Semantics snapshot ({ views: [...], composeSemantics?: { owners: [...] } })
  if (Array.isArray(snapshot.views)) {
    const views = flattenViews(snapshot);
    const roots = views.filter(v => v.depth === 0 && v.bounds && v.visible);
    const screenW = Math.max(1, ...roots.map(v => v.bounds.right));
    const screenH = Math.max(1, ...roots.map(v => v.bounds.bottom));

    for (const view of views) {
      if (!view.visible) continue;
      const type = simpleType(view.type || view.kind);
      const id = view.resourceName || (view.androidId ? String(view.androidId) : '');
      add(`v:node:${view.depth}:${type}:${id}`, 1);

      if (view.bounds) {
        const b = view.bounds;
        const ql = quantize(b.left, screenW), qt = quantize(b.top, screenH);
        const qw = quantize(b.right - b.left, screenW), qh = quantize(b.bottom - b.top, screenH);
        add(`v:box:${type}:${ql},${qt},${qw},${qh}`, 1);
      }
      if (view.text && view.text.trim()) {
        add(`v:text:${type}:${view.text.trim()}`, 2.5);
      }
      if (view.contentDescription && String(view.contentDescription).trim()) {
        add(`v:desc:${type}:${String(view.contentDescription).trim()}`, 1.5);
      }
      if (view.clickable) {
        add(`v:click:${type}:${id}`, 1);
      }
    }

    const viewById = new Map(views.map(v => [String(v.id), v]));
    for (const owner of snapshot.composeSemantics?.owners ?? []) {
      if (owner.attached === false) continue;
      const ownerView = viewById.get(String(owner.ownerViewId));
      const ow = Math.max(1, owner.width || (ownerView?.bounds ? ownerView.bounds.right - ownerView.bounds.left : screenW));
      const oh = Math.max(1, owner.height || (ownerView?.bounds ? ownerView.bounds.bottom - ownerView.bounds.top : screenH));

      for (const node of owner.nodes ?? []) {
        if (node.invisibleToUser || node.placed === false) continue;
        const role = node.role || 'Node';
        const tag = node.testTag || '';
        add(`c:node:${role}:${tag}`, 1);

        const r = node.boundsInRoot ?? node.bounds;
        if (r) {
          const ql = quantize(r.left, ow), qt = quantize(r.top, oh);
          const qw = quantize(r.right - r.left, ow), qh = quantize(r.bottom - r.top, oh);
          add(`c:box:${role}:${ql},${qt},${qw},${qh}`, 1);
        }
        for (const text of node.texts ?? []) {
          if (typeof text === 'string' && text.trim()) add(`c:text:${role}:${text.trim()}`, 2.5);
        }
        if (typeof node.editableText === 'string' && node.editableText.trim()) {
          add(`c:edit:${role}:${node.editableText.trim()}`, 2.5);
        }
        for (const desc of node.contentDescriptions ?? []) {
          if (typeof desc === 'string' && desc.trim()) add(`c:desc:${role}:${desc.trim()}`, 1.5);
        }
        if (Array.isArray(node.actions) && node.actions.length) {
          const names = node.actions.map(a => a?.name ?? String(a)).sort().join(',');
          add(`c:act:${role}:${names}`, 1);
        }
        if (node.disabled || node.selected || node.toggleState != null) {
          add(`c:state:${role}:${!!node.disabled}:${!!node.selected}:${node.toggleState ?? ''}`, 1.5);
        }
      }
    }
    return features;
  }

  // Case 2: Generic component tree node ({ type/role/tag, text, bounds, children: [...] })
  const rootW = Math.max(1, snapshot.bounds ? snapshot.bounds.right - snapshot.bounds.left : 1080);
  const rootH = Math.max(1, snapshot.bounds ? snapshot.bounds.bottom - snapshot.bounds.top : 1920);
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 96 || features.length > 16384) return;
    if (node.visible === false || node.visibility === 4 || node.visibility === 8) return;
    const type = simpleType(node.type || node.role || node.tag || node.name);
    const id = node.id ?? node.testTag ?? node.resourceName ?? '';
    add(`g:node:${depth}:${type}:${id}`, 1);
    if (node.bounds) {
      const b = node.bounds;
      add(`g:box:${type}:${quantize(b.left, rootW)},${quantize(b.top, rootH)},${quantize(b.right - b.left, rootW)},${quantize(b.bottom - b.top, rootH)}`, 1);
    }
    if (typeof node.text === 'string' && node.text.trim()) add(`g:text:${type}:${node.text.trim()}`, 2.5);
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child, depth + 1);
    }
  };
  visit(snapshot, 0);
  return features;
}

/** 64-bit FNV-1a with seed mixing + SplitMix64 avalanche, returning a BigInt in [0, 2^64). */
function hash64(text, seed) {
  let h = (0xcbf29ce484222325n ^ BigInt(seed)) & 0xffffffffffffffffn;
  const prime = 0x100000001b3n;
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * prime) & 0xffffffffffffffffn;
  }
  // SplitMix64 finalizer for strong bit dispersion
  h ^= h >> 30n;
  h = (h * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  h ^= h >> 27n;
  h = (h * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  h ^= h >> 31n;
  return h;
}

const SIMHASH_SEEDS = [0x243f6a8885a308d3n, 0x13198a2e03707344n, 0xa4093822299f31d0n, 0x082efa98ec4e6c89n];

/** Computes a 256-bit (64-hex-char) SimHash of the component tree (Views + Compose semantics or generic tree). */
export function computeTreeHash(snapshot) {
  const features = extractTreeFeatures(snapshot);
  const acc = new Float64Array(TREE_BITS);

  if (features.length === 0) {
    features.push({ key: '__empty_tree__', weight: 1 });
  }

  for (let f = 0; f < features.length; f++) {
    const { key, weight } = features[f];
    for (let s = 0; s < 4; s++) {
      const h = hash64(key, SIMHASH_SEEDS[s]);
      const offset = s * 64;
      for (let bit = 0; bit < 64; bit++) {
        acc[offset + bit] += ((h >> BigInt(bit)) & 1n) ? weight : -weight;
      }
    }
  }

  const bytes = new Uint8Array(TREE_BYTES);
  for (let i = 0; i < TREE_BITS; i++) {
    if (acc[i] >= 0) bytes[i >> 3] |= (1 << (7 - (i & 7)));
  }
  return bytesToHex(bytes);
}

/** Compares two 256-bit component tree SimHashes and returns the difference percentage. */
export function compareTreeHash(hashA, hashB) {
  const a = hexToBytes(hashA, TREE_BYTES, 'tree');
  const b = hexToBytes(hashB, TREE_BYTES, 'tree');
  let hammingBits = 0;
  for (let i = 0; i < TREE_BYTES; i++) hammingBits += POPCOUNT_BYTE[a[i] ^ b[i]];
  return {
    exact: hammingBits === 0,
    diffPercent: round2((hammingBits / TREE_BITS) * 100),
    hammingBits,
    totalBits: TREE_BITS,
  };
}

// ---------------------------------------------------------------------------
// Unified Screen Snapshot Hash: v1:<visual-128-hex|->:<tree-64-hex|->
// ---------------------------------------------------------------------------

/** Builds a unified snapshot hash string combining 512-bit visual+color hash and 256-bit tree hash. */
export function createScreenSnapshotHash({ pixels = null, canvas = null, snapshot = null } = {}) {
  const visualSource = pixels ?? canvas;
  const visualHex = visualSource ? computeVisualHash(visualSource) : '-';
  const treeHex = snapshot ? computeTreeHash(snapshot) : '-';
  if (visualHex === '-' && treeHex === '-') {
    throw new Error('Provide at least one of { pixels, canvas, snapshot } to create a snapshot hash.');
  }
  return `${HASH_VERSION}:${visualHex}:${treeHex}`;
}

/** Parses a unified snapshot hash string into { version, visual, tree }. */
export function parseScreenSnapshotHash(hash) {
  if (typeof hash !== 'string') throw new Error('Snapshot hash must be a string.');
  const parts = hash.trim().split(':');
  if (parts.length !== 3 || parts[0] !== HASH_VERSION) {
    throw new Error(`Unsupported snapshot hash format (expected "${HASH_VERSION}:<visual>:<tree>").`);
  }
  const visual = parts[1] === '-' ? null : parts[1];
  const tree = parts[2] === '-' ? null : parts[2];
  if (visual) hexToBytes(visual, VISUAL_BYTES, 'visual');
  if (tree) hexToBytes(tree, TREE_BYTES, 'tree');
  return { version: parts[0], visual, tree };
}

/**
 * Compares two unified snapshot hashes and evaluates pass/fail against thresholds.
 * Default thresholds suit deterministic CI (same engine):
 *   maxTotalDiff: 3%, maxChunkDiff: 12%, maxTreeDiff: 2%.
 */
export function compareScreenSnapshotHash(hashA, hashB, {
  visualWeight = DEFAULT_VISUAL_WEIGHT,
  treeWeight = DEFAULT_TREE_WEIGHT,
  structureWeight = DEFAULT_STRUCTURE_WEIGHT,
  colorWeight = DEFAULT_COLOR_WEIGHT,
  chunkThreshold = 10,
  ignoreChunks = [],
  maxTotalDiff = 3,
  maxChunkDiff = 12,
  maxTreeDiff = 2,
} = {}) {
  const a = parseScreenSnapshotHash(hashA);
  const b = parseScreenSnapshotHash(hashB);

  const visual = a.visual && b.visual
    ? compareVisualHash(a.visual, b.visual, { structureWeight, colorWeight, chunkThreshold, ignoreChunks })
    : null;
  const tree = a.tree && b.tree
    ? compareTreeHash(a.tree, b.tree)
    : null;

  if (!visual && !tree) {
    throw new Error('The two snapshot hashes share neither a visual part nor a tree part to compare.');
  }

  let totalDiff;
  if (visual && tree) {
    const sum = visualWeight + treeWeight || 1;
    totalDiff = round2((visualWeight / sum) * visual.totalDiff + (treeWeight / sum) * tree.diffPercent);
  } else {
    totalDiff = visual ? visual.totalDiff : tree.diffPercent;
  }

  const reasons = [];
  if (totalDiff > maxTotalDiff) reasons.push(`totalDiff ${totalDiff}% > ${maxTotalDiff}%`);
  if (visual && visual.maxChunkDiff > maxChunkDiff) {
    const worst = visual.chunks.filter(c => !c.ignored).sort((x, y) => y.totalDiff - x.totalDiff)[0];
    reasons.push(`chunk ${worst.label} diff ${visual.maxChunkDiff}% > ${maxChunkDiff}%`);
  }
  if (tree && tree.diffPercent > maxTreeDiff) reasons.push(`treeDiff ${tree.diffPercent}% > ${maxTreeDiff}%`);

  return {
    passed: reasons.length === 0,
    exact: (visual ? visual.exact : true) && (tree ? tree.exact : true),
    totalDiff,
    visual,
    tree,
    reasons,
  };
}

// ---------------------------------------------------------------------------
// Change Heatmap Generator (matrix + ASCII/ANSI terminal grid + standalone SVG)
// ---------------------------------------------------------------------------

const HEAT_LEVELS = [
  { max: 0, level: 'none', symbol: '░', color: '#dcfce7', textColor: '#166534', ansi: '\x1b[32m' },
  { max: 5, level: 'low', symbol: '▒', color: '#fef08a', textColor: '#854d0e', ansi: '\x1b[33m' },
  { max: 15, level: 'medium', symbol: '▓', color: '#fdba74', textColor: '#9a3412', ansi: '\x1b[38;5;208m' },
  { max: 35, level: 'high', symbol: '█', color: '#f87171', textColor: '#7f1d1d', ansi: '\x1b[31m' },
  { max: Infinity, level: 'critical', symbol: '█', color: '#dc2626', textColor: '#ffffff', ansi: '\x1b[1;31m' },
];
const IGNORED_STYLE = { level: 'ignored', symbol: '×', color: '#e2e8f0', textColor: '#475569', ansi: '\x1b[90m' };
const ANSI_RESET = '\x1b[0m';
const VALID_METRICS = new Set(['totalDiff', 'structureDiff', 'colorDiff']);

function heatStyleFor(value, ignored) {
  if (ignored) return IGNORED_STYLE;
  for (const entry of HEAT_LEVELS) {
    if (value <= entry.max) return entry;
  }
  return HEAT_LEVELS[HEAT_LEVELS.length - 1];
}

function resolveVisualComparison(inputA, inputB, options) {
  if (typeof inputA === 'string' && typeof inputB === 'string') {
    if (inputA.trim().startsWith(`${HASH_VERSION}:`)) {
      const cmp = compareScreenSnapshotHash(inputA, inputB, options);
      if (!cmp.visual) throw new Error('Cannot generate a visual heatmap from tree-only snapshot hashes.');
      return cmp.visual;
    }
    return compareVisualHash(inputA, inputB, options);
  }
  if (inputA && typeof inputA === 'object') {
    const visual = Array.isArray(inputA.chunks) ? inputA : inputA.visual;
    if (visual && Array.isArray(visual.chunks)) return visual;
  }
  throw new Error('generateChangeHeatmap expects (hashA, hashB, options) or a comparison result with visual chunks.');
}

function renderTextHeatmap(cells, { ansi = false } = {}) {
  const cellW = 10;
  const bar = (left, mid, right) =>
    left + Array.from({ length: CHUNK_COLS }, () => '─'.repeat(cellW)).join(mid) + right;

  const lines = [bar('┌', '┬', '┐')];
  for (let r = 0; r < CHUNK_ROWS; r++) {
    const row = cells[r];
    const topCells = row.map(c => ` ${c.label}`.padEnd(cellW));
    const botCells = row.map(c => {
      const valText = c.ignored ? 'ignored' : `${c.value.toFixed(2)}%`;
      const raw = ` ${c.symbol} ${valText.padStart(6)} `.slice(0, cellW).padEnd(cellW);
      return ansi ? `${c.ansi}${raw}${ANSI_RESET}` : raw;
    });
    lines.push(`│${topCells.join('│')}│`);
    lines.push(`│${botCells.join('│')}│`);
    if (r < CHUNK_ROWS - 1) lines.push(bar('├', '┼', '┤'));
  }
  lines.push(bar('└', '┴', '┘'));
  return lines.join('\n');
}

function renderSvgHeatmap(cells, { width = 200, height = 400, metric = 'totalDiff' } = {}) {
  const w = Math.max(80, Math.round(Number(width) || 200));
  const h = Math.max(160, Math.round(Number(height) || 400));
  const cellW = w / CHUNK_COLS;
  const cellH = h / CHUNK_ROWS;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Screen change heatmap (${metric})">`,
    `  <rect x="0" y="0" width="${w}" height="${h}" rx="12" fill="#0f172a"/>`,
  ];

  for (let r = 0; r < CHUNK_ROWS; r++) {
    for (let c = 0; c < CHUNK_COLS; c++) {
      const cell = cells[r][c];
      const x = Math.round(c * cellW * 100) / 100;
      const y = Math.round(r * cellH * 100) / 100;
      const cx = Math.round((x + cellW / 2) * 100) / 100;
      const cy = Math.round((y + cellH / 2) * 100) / 100;
      const mainLabel = cell.ignored ? 'ignored' : `${cell.value.toFixed(1)}%`;
      const subLabel = cell.ignored ? '' : `S:${cell.structureDiff.toFixed(0)}% C:${cell.colorDiff.toFixed(0)}%`;

      parts.push(
        `  <g data-chunk="${cell.label}" data-level="${cell.level}">`,
        `    <rect x="${x + 2}" y="${y + 2}" width="${cellW - 4}" height="${cellH - 4}" rx="6" fill="${cell.color}" stroke="#0f172a" stroke-width="1.5"/>`,
        `    <text x="${cx}" y="${cy - 12}" text-anchor="middle" font-family="ui-monospace,monospace" font-size="11" fill="${cell.textColor}" opacity="0.8">${cell.label}</text>`,
        `    <text x="${cx}" y="${cy + 6}" text-anchor="middle" font-family="ui-sans-serif,system-ui,sans-serif" font-size="15" font-weight="700" fill="${cell.textColor}">${mainLabel}</text>`,
        ...(subLabel ? [`    <text x="${cx}" y="${cy + 22}" text-anchor="middle" font-family="ui-monospace,monospace" font-size="10" fill="${cell.textColor}" opacity="0.85">${subLabel}</text>`] : []),
        '  </g>',
      );
    }
  }

  parts.push('</svg>');
  return parts.join('\n');
}

/**
 * Generates a 2×4 change heatmap from two hashes (unified or visual) or from a comparison result.
 * Returns { rows, cols, metric, maxDiff, cells, text, svg }.
 */
export function generateChangeHeatmap(inputA, inputB = null, options = {}) {
  const opts = (typeof inputA === 'string' && typeof inputB === 'string')
    ? options
    : (inputB && typeof inputB === 'object' ? inputB : options);
  const metric = VALID_METRICS.has(opts.metric) ? opts.metric : 'totalDiff';
  const scaleMax = Math.max(1, Number(opts.scaleMax) || 50);
  const visual = resolveVisualComparison(inputA, inputB, opts);

  const cells = Array.from({ length: CHUNK_ROWS }, () => new Array(CHUNK_COLS));
  let maxDiff = 0;

  for (const chunk of visual.chunks) {
    const value = round2(chunk[metric] ?? 0);
    const style = heatStyleFor(value, chunk.ignored);
    const intensity = chunk.ignored ? 0 : round2(Math.min(1, value / scaleMax));
    if (!chunk.ignored && value > maxDiff) maxDiff = value;

    cells[chunk.row][chunk.col] = {
      index: chunk.index,
      row: chunk.row,
      col: chunk.col,
      label: chunk.label,
      value,
      intensity,
      level: style.level,
      symbol: style.symbol,
      color: style.color,
      textColor: style.textColor,
      ansi: style.ansi,
      ignored: chunk.ignored,
      totalDiff: chunk.totalDiff,
      structureDiff: chunk.structureDiff,
      colorDiff: chunk.colorDiff,
    };
  }

  return {
    rows: CHUNK_ROWS,
    cols: CHUNK_COLS,
    metric,
    maxDiff: round2(maxDiff),
    cells,
    text: renderTextHeatmap(cells, { ansi: !!opts.ansi }),
    svg: renderSvgHeatmap(cells, { width: opts.width, height: opts.height, metric }),
  };
}
