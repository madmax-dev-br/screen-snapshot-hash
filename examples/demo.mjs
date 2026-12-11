import {
  createScreenSnapshotHash,
  compareScreenSnapshotHash,
  generateChangeHeatmap,
} from '../src/screen-snapshot-hash.js';

function createBuffer(width, height, [r, g, b, a = 255]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
  }
  return { data, width, height };
}

function fillRect(buf, x, y, w, h, [r, g, b, a = 255]) {
  for (let py = Math.max(0, y); py < Math.min(buf.height, y + h); py++) {
    for (let px = Math.max(0, x); px < Math.min(buf.width, x + w); px++) {
      const idx = (py * buf.width + px) * 4;
      buf.data[idx] = r; buf.data[idx + 1] = g; buf.data[idx + 2] = b; buf.data[idx + 3] = a;
    }
  }
}

function renderScreen({
  bg = [245, 247, 250],
  header = [30, 64, 175],
  card = [255, 255, 255],
  button = [40, 185, 80],
  showButton = true,
  jitter = 0,
} = {}) {
  const buf = createBuffer(360, 720, bg);
  fillRect(buf, 0, 0, 360, 72, header);
  fillRect(buf, 20, 24, 140, 24, [255, 255, 255]);
  fillRect(buf, 20, 100, 320, 180, card);
  fillRect(buf, 36, 120, 200, 20, [30, 41, 59]);
  fillRect(buf, 20, 310, 320, 180, card);
  fillRect(buf, 36, 330, 180, 20, [30, 41, 59]);
  if (showButton) fillRect(buf, 200, 600, 140, 64, button);
  if (jitter > 0) {
    for (let i = 0; i < buf.data.length; i += 4) {
      const d = ((i / 4) % 2 === 0 ? 1 : -1) * jitter;
      buf.data[i] = Math.max(0, Math.min(255, buf.data[i] + d));
      buf.data[i + 1] = Math.max(0, Math.min(255, buf.data[i + 1] + d));
      buf.data[i + 2] = Math.max(0, Math.min(255, buf.data[i + 2] + d));
    }
  }
  return buf;
}

function buildTree({ title = 'Home', buttonText = 'Salvar' } = {}) {
  return {
    type: 'Screen',
    bounds: { left: 0, top: 0, right: 360, bottom: 720 },
    children: [
      { type: 'Header', text: title, bounds: { left: 0, top: 0, right: 360, bottom: 72 } },
      { type: 'Card', text: 'Resumo da conta', bounds: { left: 20, top: 100, right: 340, bottom: 280 } },
      { type: 'Button', id: 'primary_cta', text: buttonText, bounds: { left: 200, top: 600, right: 340, bottom: 664 } },
    ],
  };
}

const baseline = createScreenSnapshotHash({ pixels: renderScreen(), snapshot: buildTree() });
console.log('Baseline hash (196 chars):');
console.log(baseline);
console.log('');

const scenarios = [
  ['Identical screen', renderScreen(), buildTree()],
  ['Subtle anti-aliasing jitter (±2 RGB)', renderScreen({ jitter: 2 }), buildTree()],
  ['Button color changed (green -> red)', renderScreen({ button: [235, 65, 55] }), buildTree()],
  ['Button removed (chunk r3c1)', renderScreen({ showButton: false }), buildTree()],
  ['Single text typo ("Salvar" -> "Salver")', renderScreen(), buildTree({ buttonText: 'Salver' })],
  ['Dark mode theme switch', renderScreen({ bg: [15, 23, 42], header: [30, 41, 59], card: [30, 41, 59] }), buildTree()],
];

for (const [name, pixels, tree] of scenarios) {
  const current = createScreenSnapshotHash({ pixels, snapshot: tree });
  const cmp = compareScreenSnapshotHash(baseline, current);
  const status = cmp.passed ? 'PASS' : 'FAIL';
  const worst = cmp.visual.chunks.reduce((a, b) => (b.totalDiff > a.totalDiff ? b : a));
  console.log(
    `[${status}] ${name.padEnd(40)} | total=${String(cmp.totalDiff).padStart(5)}% | ` +
    `struct=${String(cmp.visual.structureDiff).padStart(5)}% | color=${String(cmp.visual.colorDiff).padStart(5)}% | ` +
    `maxChunk=${worst.label}(${cmp.visual.maxChunkDiff}%) | tree=${cmp.tree.diffPercent}%`
  );
}

console.log('\nHeatmap — Button removed (chunk r3c1):');
const noButtonHash = createScreenSnapshotHash({ pixels: renderScreen({ showButton: false }), snapshot: buildTree() });
console.log(generateChangeHeatmap(baseline, noButtonHash).text);
