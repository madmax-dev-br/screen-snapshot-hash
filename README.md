# screen-snapshot-hash

Perceptual UI snapshot testing **without storing images in your repository**: a single compact **196-character** hash that combines **chunked visual structure**, **color**, and **component tree semantics**, returning **percentage diffs** and **which screen quadrant changed**.

Zero dependencies. Pure ESM — runs in **Node.js**, **Browsers**, and **Web Workers**.

## Why use this?

* **PNG screenshots in Git** bloat repositories and history quickly.
* **Cryptographic hashes (`SHA-256`)** fail on 1px anti-aliasing differences and cannot measure *how much* changed.
* **Global 64-bit pHash/dHash** ignores color (grayscale only), dilutes small UI regressions across the entire screen, and misses text typos.

`screen-snapshot-hash` addresses all three in a single string:

```text
v1:<visual-128-hex (512 bits)>:<tree-64-hex (256 bits)>
```

## Hash layout

### 1. Visual Hash — 512 bits (8 chunks in a `2×4` grid, 64 bits per chunk)
The screen is divided into a **`2 columns × 4 rows`** grid (`1:2` mobile aspect ratio). Each chunk stores **64 bits (8 bytes)**:

| Slice | Bits | What it captures |
| :--- | :---: | :--- |
| Horizontal `dHash` (`4×6`) | 24 bits | Vertical edges / side-by-side elements |
| Vertical `dHash` (`4×6`) | 24 bits | Horizontal edges / headers, cards, lists, buttons |
| Color (`RGB 3-3-2`, top + bottom half) | 16 bits | Average color across 16 zones (`2×8`), catching color/theme changes even at similar luminance |

During comparison, each chunk is scored independently (`maxChunkDiff`) in addition to the global `totalDiff`, preventing a localized UI regression (like a missing button) from hiding inside the screen average — and allowing dynamic areas to be skipped via `ignoreChunks`.

### 2. Component Tree Hash — 256 bits (`SimHash`)
Extracts weighted features from visible components (class/role, quantized bounds, text, `contentDescription`, `resourceName`/`testTag`, actions, and state) and computes a **256-bit SimHash** (64 hex chars).

* Supports **Android Views + Jetpack Compose semantics** snapshots (`{ views, composeSemantics }`) as well as **generic UI trees** (`{ type, text, bounds, children }`).
* Catches small text typos (e.g., `"Salvar"` → `"Salver"`) where any purely visual hash would report ~`0%`.

## Quick start

```js
import {
  createScreenSnapshotHash,
  compareScreenSnapshotHash,
} from './src/screen-snapshot-hash.js';

// 1. Generate a hash from a <canvas> or RGBA buffer { data, width, height }
//    and (optionally) a component tree snapshot:
const baselineHash = createScreenSnapshotHash({
  pixels: { data: rgbaUint8ClampedArray, width: 360, height: 720 }, // or `canvas`
  snapshot: componentTree,
});
// -> "v1:1100800f0ff072db...:36cd36694ebf7508..." (196 chars)

// 2. Compare in your snapshot test:
const result = compareScreenSnapshotHash(baselineHash, currentHash, {
  maxTotalDiff: 3,    // max global diff %
  maxChunkDiff: 12,   // max diff % in any single quadrant (r0c0..r3c1)
  maxTreeDiff: 2,     // max component tree diff %
  ignoreChunks: [],   // optional: chunk indices 0..7 to ignore (e.g., [0, 1] = top row)
});

console.log(result.passed, result.totalDiff, result.reasons);
```

You can also create visual-only (`{ pixels }` / `{ canvas }`) or tree-only (`{ snapshot }`) hashes, or call the lower-level functions directly:
* `computeVisualHash(source)` / `compareVisualHash(hashA, hashB, options)`
* `computeTreeHash(snapshot)` / `compareTreeHash(hashA, hashB)`
* `parseScreenSnapshotHash(hash)`
* `generateChangeHeatmap(hashA, hashB, options)` (or `generateChangeHeatmap(comparisonResult, options)`)

### Change Heatmap (`generateChangeHeatmap`)

Generates a `2×4` change heatmap directly from the two hashes (no original image needed), returning a **2D matrix (`cells`)**, an **ASCII/ANSI terminal grid (`text`)** for CI logs, and a **standalone SVG (`svg`)** for HTML reports:

```js
import { generateChangeHeatmap } from './src/screen-snapshot-hash.js';

const heatmap = generateChangeHeatmap(baselineHash, currentHash, {
  metric: 'totalDiff', // 'totalDiff' | 'structureDiff' | 'colorDiff'
  ansi: true,          // ANSI colors for terminal output (optional)
  width: 200,          // SVG width (optional)
  height: 400,         // SVG height (optional)
});

console.log(heatmap.text); // ASCII/ANSI grid
// heatmap.svg   -> standalone <svg ...> ready for HTML reports
// heatmap.cells -> 4×2 matrix of { label, value, intensity, level, color, ignored }
```

Example text output (`heatmap.text`) when a bottom-right button (`r3c1`) is removed:

```text
┌──────────┬──────────┐
│ r0c0     │ r0c1     │
│ ░  0.00% │ ░  0.00% │
├──────────┼──────────┤
│ r1c0     │ r1c1     │
│ ░  0.00% │ ░  0.00% │
├──────────┼──────────┤
│ r2c0     │ r2c1     │
│ ░  0.00% │ ░  0.00% │
├──────────┼──────────┤
│ r3c0     │ r3c1     │
│ ░  0.00% │ █ 22.13% │
└──────────┴──────────┘
```

## Project structure

```text
├── src/
│   └── screen-snapshot-hash.js      # Standalone implementation (zero deps)
├── tests/
│   └── screen-snapshot-hash.test.mjs # Unit tests (node:test)
├── examples/
│   └── demo.mjs                     # Runnable demo across 6 scenarios
└── package.json
```

## Running tests and demo

Requires Node.js `>= 18`.

```bash
npm test
npm run demo
```

Sample `npm run demo` output:

```text
Baseline hash (196 chars):
v1:1100800f0ff072db000111000cc04eff00000800ffffffdb11111100ff88ffff0000000000ffffff1111100000ffffff000000000000ffff0088800ff000baba:36cd36694ebf75086706353d46f463e509f4e6fa588d3faf823285cfb82ae39f

[PASS] Identical screen                         | total=    0% | struct=    0% | color=    0% | maxChunk=r0c0(0%) | tree=0%
[PASS] Subtle anti-aliasing jitter (±2 RGB)     | total= 0.06% | struct=    0% | color= 0.27% | maxChunk=r0c1(0.75%) | tree=0%
[PASS] Button color changed (green -> red)      | total= 0.48% | struct=    0% | color= 2.13% | maxChunk=r3c1(5.95%) | tree=0%
[FAIL] Button removed (chunk r3c1)              | total=  1.8% | struct= 2.86% | color= 2.58% | maxChunk=r3c1(22.13%) | tree=0%
[FAIL] Single text typo ("Salvar" -> "Salver")  | total=  6.7% | struct=    0% | color=    0% | maxChunk=r0c0(0%) | tree=19.14%
[FAIL] Dark mode theme switch                   | total=22.77% | struct= 15.1% | color=72.04% | maxChunk=r3c1(48.87%) | tree=0%
```

Highlights from the output above:
* **Button removed (`r3c1`)**: global diff was only `1.8%`, but chunk `r3c1` spiked to **`22.13%`**, catching the localized regression.
* **Single text typo (`"Salvar"` → `"Salver"`)**: even with identical pixels (`0%` visual), the component tree hash flagged **`19.14%`**.

## Trade-off

Because no screenshots are saved, a failed test tells you **how much** changed (structure, color, and tree) and **which quadrant** (`r0c0`..`r3c1`) changed, without storing a previous image for pixel-by-pixel side-by-side inspection.

## License

MIT
