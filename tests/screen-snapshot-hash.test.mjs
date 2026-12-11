import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HASH_VERSION,
  CHUNK_COUNT,
  VISUAL_BYTES,
  TREE_BYTES,
  computeVisualHash,
  compareVisualHash,
  computeTreeHash,
  compareTreeHash,
  createScreenSnapshotHash,
  parseScreenSnapshotHash,
  compareScreenSnapshotHash,
  generateChangeHeatmap,
  compositeHeatmapOnPixels,
  drawHeatmapOverlay,
} from '../src/screen-snapshot-hash.js';

function createBuffer(width, height, [r, g, b, a = 255] = [245, 247, 250, 255]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
  }
  return { data, width, height };
}

function fillRect(buf, x, y, w, h, [r, g, b, a = 255]) {
  const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(buf.width, Math.ceil(x + w)), y1 = Math.min(buf.height, Math.ceil(y + h));
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const idx = (py * buf.width + px) * 4;
      buf.data[idx] = r; buf.data[idx + 1] = g; buf.data[idx + 2] = b; buf.data[idx + 3] = a;
    }
  }
}

function buildMobileScreen({
  bg = [245, 247, 250],
  headerColor = [30, 64, 175],
  cardColor = [255, 255, 255],
  buttonColor = [34, 197, 94],
  showButton = true,
  jitter = 0,
} = {}) {
  const buf = createBuffer(360, 720, bg);
  fillRect(buf, 0, 0, 360, 72, headerColor);
  fillRect(buf, 20, 24, 140, 24, [255, 255, 255]);
  fillRect(buf, 20, 100, 320, 180, cardColor);
  fillRect(buf, 36, 120, 200, 20, [30, 41, 59]);
  fillRect(buf, 36, 156, 260, 14, [100, 116, 139]);
  fillRect(buf, 20, 310, 320, 180, cardColor);
  fillRect(buf, 36, 330, 180, 20, [30, 41, 59]);
  fillRect(buf, 36, 366, 240, 14, [100, 116, 139]);
  if (showButton) {
    fillRect(buf, 200, 600, 140, 64, buttonColor);
  }
  if (jitter > 0) {
    for (let i = 0; i < buf.data.length; i += 4) {
      const delta = ((i / 4) % 2 === 0 ? 1 : -1) * jitter;
      buf.data[i] = Math.max(0, Math.min(255, buf.data[i] + delta));
      buf.data[i + 1] = Math.max(0, Math.min(255, buf.data[i + 1] + delta));
      buf.data[i + 2] = Math.max(0, Math.min(255, buf.data[i + 2] + delta));
    }
  }
  return buf;
}

function buildApkSnapshot({
  title = 'Home',
  buttonText = 'Salvar',
  extraItem = false,
  buttonBounds = { left: 200, top: 600, right: 340, bottom: 664 },
} = {}) {
  const children = [
    {
      id: 2,
      type: 'Landroid/widget/TextView;',
      text: title,
      resourceName: 'toolbar_title',
      laidOut: true,
      visibility: 0,
      bounds: { left: 20, top: 24, right: 160, bottom: 48 },
      children: [],
    },
    {
      id: 3,
      type: 'Landroidx/compose/ui/platform/AndroidComposeView;',
      laidOut: true,
      visibility: 0,
      bounds: { left: 0, top: 72, right: 360, bottom: 720 },
      children: [],
    },
  ];
  if (extraItem) {
    children.push({
      id: 4,
      type: 'Landroid/widget/TextView;',
      text: 'Banner promocional',
      resourceName: 'promo_banner',
      laidOut: true,
      visibility: 0,
      bounds: { left: 20, top: 500, right: 340, bottom: 540 },
      children: [],
    });
  }

  const composeNodes = [
    {
      nodeId: 10,
      role: 'Text',
      texts: ['Resumo da conta'],
      placed: true,
      boundsInRoot: { left: 20, top: 28, right: 340, bottom: 208 },
    },
    {
      nodeId: 11,
      role: 'Button',
      testTag: 'primary_cta',
      texts: [buttonText],
      actions: [{ name: 'OnClick' }],
      placed: true,
      boundsInRoot: {
        left: buttonBounds.left,
        top: buttonBounds.top - 72,
        right: buttonBounds.right,
        bottom: buttonBounds.bottom - 72,
      },
    },
  ];

  return {
    views: [
      {
        id: 1,
        type: 'Landroid/widget/FrameLayout;',
        laidOut: true,
        visibility: 0,
        bounds: { left: 0, top: 0, right: 360, bottom: 720 },
        children,
      },
    ],
    composeSemantics: {
      owners: [
        {
          ownerViewId: 3,
          width: 360,
          height: 648,
          attached: true,
          nodes: composeNodes,
        },
      ],
    },
  };
}

test('visual hash produces 512 bits (128 hex chars) and 0% diff for identical screens', () => {
  const screen = buildMobileScreen();
  const h1 = computeVisualHash(screen);
  const h2 = computeVisualHash(screen);

  assert.equal(h1.length, VISUAL_BYTES * 2);
  assert.equal(h1, h2);

  const diff = compareVisualHash(h1, h2);
  assert.equal(diff.exact, true);
  assert.equal(diff.totalDiff, 0);
  assert.equal(diff.structureDiff, 0);
  assert.equal(diff.colorDiff, 0);
  assert.equal(diff.maxChunkDiff, 0);
  assert.equal(diff.chunks.length, CHUNK_COUNT);
  assert.equal(diff.changedChunks.length, 0);
});

test('visual hash tolerates tiny subpixel/anti-aliasing jitter (<= 1% diff)', () => {
  const base = buildMobileScreen();
  const noisy = buildMobileScreen({ jitter: 2 });

  const diff = compareVisualHash(computeVisualHash(base), computeVisualHash(noisy));
  assert.ok(diff.totalDiff <= 1, `expected tiny diff under jitter, got ${diff.totalDiff}%`);
});

test('visual hash detects color-only button change in the exact bottom-right chunk (r3c1)', () => {
  const greenScreen = buildMobileScreen({ buttonColor: [40, 185, 80] });
  const redScreen = buildMobileScreen({ buttonColor: [235, 65, 55] });

  const diff = compareVisualHash(computeVisualHash(greenScreen), computeVisualHash(redScreen), {
    chunkThreshold: 3,
  });

  assert.ok(diff.colorDiff > 0, `expected colorDiff > 0, got ${diff.colorDiff}%`);
  const bottomRight = diff.chunks.find(c => c.label === 'r3c1');
  assert.ok(bottomRight.colorDiff > 10, `expected r3c1 colorDiff > 10%, got ${bottomRight.colorDiff}%`);

  const topLeft = diff.chunks.find(c => c.label === 'r0c0');
  assert.equal(topLeft.totalDiff, 0);
});

test('visual hash pinpoints localized missing button via maxChunkDiff and supports ignoreChunks', () => {
  const withBtn = buildMobileScreen({ showButton: true });
  const withoutBtn = buildMobileScreen({ showButton: false });

  const h1 = computeVisualHash(withBtn);
  const h2 = computeVisualHash(withoutBtn);

  const diff = compareVisualHash(h1, h2);
  assert.ok(diff.maxChunkDiff > 15, `expected localized chunk spike > 15%, got ${diff.maxChunkDiff}%`);
  assert.equal(diff.changedChunks[0].label, 'r3c1');

  const ignored = compareVisualHash(h1, h2, { ignoreChunks: [7] });
  assert.equal(ignored.totalDiff, 0);
  assert.equal(ignored.maxChunkDiff, 0);
});

test('visual hash detects dark mode theme change strongly', () => {
  const light = buildMobileScreen();
  const dark = buildMobileScreen({
    bg: [15, 23, 42],
    headerColor: [30, 41, 59],
    cardColor: [30, 41, 59],
  });

  const diff = compareVisualHash(computeVisualHash(light), computeVisualHash(dark));
  assert.ok(diff.colorDiff > 40, `expected strong colorDiff for dark mode, got ${diff.colorDiff}%`);
  assert.ok(diff.totalDiff > 20, `expected strong totalDiff for dark mode, got ${diff.totalDiff}%`);
});

test('visual hash also accepts a Canvas-like object via getContext("2d").getImageData', () => {
  const buf = buildMobileScreen();
  const mockCanvas = {
    width: buf.width,
    height: buf.height,
    getContext(kind) {
      assert.equal(kind, '2d');
      return { getImageData: () => ({ data: buf.data, width: buf.width, height: buf.height }) };
    },
  };
  assert.equal(computeVisualHash(mockCanvas), computeVisualHash(buf));
});

test('tree hash produces 256 bits (64 hex chars), detects typos and structural changes proportionally', () => {
  const base = buildApkSnapshot();
  const typo = buildApkSnapshot({ buttonText: 'Salver' });
  const added = buildApkSnapshot({ title: 'Configurações', buttonText: 'Confirmar', extraItem: true });

  const hBase = computeTreeHash(base);
  const hTypo = computeTreeHash(typo);
  const hAdded = computeTreeHash(added);

  assert.equal(hBase.length, TREE_BYTES * 2);
  assert.equal(compareTreeHash(hBase, hBase).diffPercent, 0);

  const typoDiff = compareTreeHash(hBase, hTypo);
  const addedDiff = compareTreeHash(hBase, hAdded);

  assert.equal(typoDiff.exact, false);
  assert.ok(typoDiff.diffPercent > 0, `expected non-zero diff for text typo, got ${typoDiff.diffPercent}%`);
  assert.ok(addedDiff.diffPercent > typoDiff.diffPercent,
    `expected larger tree change (${addedDiff.diffPercent}%) > single typo (${typoDiff.diffPercent}%)`);
});

test('tree hash supports generic component trees', () => {
  const t1 = { type: 'Screen', bounds: { left: 0, top: 0, right: 360, bottom: 720 }, children: [{ type: 'Button', text: 'OK' }] };
  const t2 = { type: 'Screen', bounds: { left: 0, top: 0, right: 360, bottom: 720 }, children: [{ type: 'Button', text: 'Cancel' }] };
  const diff = compareTreeHash(computeTreeHash(t1), computeTreeHash(t2));
  assert.ok(diff.diffPercent > 0);
});

test('unified snapshot hash combines visual + tree in one string and evaluates pass/fail', () => {
  const pixelsA = buildMobileScreen();
  const snapA = buildApkSnapshot();
  const hashA = createScreenSnapshotHash({ pixels: pixelsA, snapshot: snapA });

  const parsed = parseScreenSnapshotHash(hashA);
  assert.equal(parsed.version, HASH_VERSION);
  assert.equal(parsed.visual.length, 128);
  assert.equal(parsed.tree.length, 64);

  const same = compareScreenSnapshotHash(hashA, hashA);
  assert.equal(same.passed, true);
  assert.equal(same.exact, true);
  assert.equal(same.totalDiff, 0);

  const hashJitter = createScreenSnapshotHash({ pixels: buildMobileScreen({ jitter: 1 }), snapshot: snapA });
  const jitterCmp = compareScreenSnapshotHash(hashA, hashJitter);
  assert.equal(jitterCmp.passed, true);

  const hashTypo = createScreenSnapshotHash({ pixels: pixelsA, snapshot: buildApkSnapshot({ buttonText: 'Salver' }) });
  const typoCmp = compareScreenSnapshotHash(hashA, hashTypo);
  assert.equal(typoCmp.passed, false);
  assert.ok(typoCmp.reasons.some(r => r.startsWith('treeDiff')));

  const hashNoBtn = createScreenSnapshotHash({ pixels: buildMobileScreen({ showButton: false }), snapshot: snapA });
  const noBtnCmp = compareScreenSnapshotHash(hashA, hashNoBtn);
  assert.equal(noBtnCmp.passed, false);
  assert.ok(noBtnCmp.reasons.some(r => r.includes('chunk r3c1')));
});

test('unified snapshot hash supports visual-only or tree-only hashes and rejects malformed input', () => {
  const vOnly = createScreenSnapshotHash({ pixels: buildMobileScreen() });
  const tOnly = createScreenSnapshotHash({ snapshot: buildApkSnapshot() });

  assert.equal(parseScreenSnapshotHash(vOnly).tree, null);
  assert.equal(parseScreenSnapshotHash(tOnly).visual, null);
  assert.equal(compareScreenSnapshotHash(vOnly, vOnly).totalDiff, 0);
  assert.equal(compareScreenSnapshotHash(tOnly, tOnly).totalDiff, 0);

  assert.throws(() => compareScreenSnapshotHash(vOnly, tOnly));
  assert.throws(() => parseScreenSnapshotHash('v2:abc:def'));
  assert.throws(() => createScreenSnapshotHash({}));
});

test('generateChangeHeatmap builds 2x4 matrix, ASCII/ANSI text, and SVG from hashes or comparison', () => {
  const hashA = createScreenSnapshotHash({ pixels: buildMobileScreen({ showButton: true }) });
  const hashB = createScreenSnapshotHash({ pixels: buildMobileScreen({ showButton: false }) });

  // From two unified hashes directly
  const map = generateChangeHeatmap(hashA, hashB);
  assert.equal(map.rows, 4);
  assert.equal(map.cols, 2);
  assert.equal(map.metric, 'totalDiff');
  assert.equal(map.cells.length, 4);
  assert.equal(map.cells[0].length, 2);

  // Top-left untouched, bottom-right hot
  assert.equal(map.cells[0][0].level, 'none');
  assert.equal(map.cells[0][0].value, 0);
  assert.equal(map.cells[3][1].label, 'r3c1');
  assert.ok(map.cells[3][1].value > 15);
  assert.ok(['high', 'critical'].includes(map.cells[3][1].level));
  assert.ok(map.cells[3][1].intensity > 0.3);

  // Text & SVG outputs
  assert.ok(map.text.includes('r3c1'));
  assert.ok(map.text.includes('█'));
  assert.ok(map.svg.startsWith('<svg'));
  assert.ok(map.svg.includes('data-chunk="r3c1"'));
  assert.ok(map.svg.includes('</svg>'));

  // From pre-computed comparison result + ANSI + colorDiff metric + ignored chunk
  const cmp = compareScreenSnapshotHash(hashA, hashB, { ignoreChunks: [0] });
  const fromCmp = generateChangeHeatmap(cmp, { metric: 'colorDiff', ansi: true });
  assert.equal(fromCmp.metric, 'colorDiff');
  assert.equal(fromCmp.cells[0][0].ignored, true);
  assert.equal(fromCmp.cells[0][0].level, 'ignored');
  assert.ok(fromCmp.text.includes('\x1b['));

  // Rejects tree-only hashes
  const tOnly = createScreenSnapshotHash({ snapshot: buildApkSnapshot() });
  assert.throws(() => generateChangeHeatmap(tOnly, tOnly));
});

test('heatmap projects translucent overlay on top of live screenshot pixels, Canvas, and SVG', () => {
  const baselineScreen = buildMobileScreen({ showButton: true });
  const liveScreen = buildMobileScreen({ showButton: false });
  const hashA = createScreenSnapshotHash({ pixels: baselineScreen });
  const hashB = createScreenSnapshotHash({ pixels: liveScreen });

  // 1) RGBA pixel overlay via background option
  const map = generateChangeHeatmap(hashA, hashB, {
    background: liveScreen,
    backgroundImage: 'data:image/png;base64,iVBORw0KGgo=',
  });
  assert.ok(map.overlayPixels);
  assert.equal(map.overlayPixels.width, liveScreen.width);
  assert.equal(map.overlayPixels.height, liveScreen.height);

  // Untouched chunk r0c0 (pixel at 50, 50) must stay identical to liveScreen
  const untouchedIdx = (50 * liveScreen.width + 50) * 4;
  assert.equal(map.overlayPixels.data[untouchedIdx], liveScreen.data[untouchedIdx]);
  assert.equal(map.overlayPixels.data[untouchedIdx + 1], liveScreen.data[untouchedIdx + 1]);
  assert.equal(map.overlayPixels.data[untouchedIdx + 2], liveScreen.data[untouchedIdx + 2]);

  // Changed chunk r3c1 (pixel at 270, 630) must be tinted warmer/redder than liveScreen
  const hotIdx = (630 * liveScreen.width + 270) * 4;
  assert.notEqual(map.overlayPixels.data[hotIdx + 1], liveScreen.data[hotIdx + 1]);
  assert.ok(map.overlayPixels.data[hotIdx] > map.overlayPixels.data[hotIdx + 1]);

  // SVG embeds the live screenshot underneath and projects translucent rects on top
  assert.ok(map.svg.includes('<image href="data:image/png;base64,iVBORw0KGgo="'));
  assert.ok(map.svg.includes('width="360" height="720"'));
  assert.ok(map.svg.includes('fill-opacity="0"')); // untouched chunks stay clear
  assert.ok(map.svg.includes('r3c1 · '));

  // 2) Auto-extracts data URL from a Canvas with toDataURL()
  const mockCanvas = {
    width: liveScreen.width,
    height: liveScreen.height,
    getContext: () => ({ getImageData: () => ({ data: liveScreen.data, width: liveScreen.width, height: liveScreen.height }) }),
    toDataURL: () => 'data:image/png;base64,MOCKCANVAS',
  };
  const fromCanvas = generateChangeHeatmap(hashA, hashB, { background: mockCanvas });
  assert.ok(fromCanvas.svg.includes('<image href="data:image/png;base64,MOCKCANVAS"'));
  assert.ok(compositeHeatmapOnPixels(liveScreen, fromCanvas).data.length === liveScreen.data.length);

  // 3) drawHeatmapOverlay draws directly onto a live 2D canvas context
  const ops = [];
  const fakeCtx = {
    canvas: { width: 360, height: 720 },
    save() { ops.push('save'); },
    restore() { ops.push('restore'); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h]); },
    fillText(text) { ops.push(['fillText', text]); },
  };
  drawHeatmapOverlay(fakeCtx, map);
  assert.equal(ops[0], 'save');
  assert.equal(ops[ops.length - 1], 'restore');
  assert.ok(ops.some(op => Array.isArray(op) && op[0] === 'fillText' && op[1].startsWith('r3c1')));
});
