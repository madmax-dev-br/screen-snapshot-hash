# screen-snapshot-hash

Snapshot visual de UI **sem salvar imagens no repositório**: uma única hash compacta de **196 caracteres** que combina **estrutura visual em chunks**, **cor** e **árvore de componentes**, retornando **diff em porcentagem** e **qual quadrante da tela mudou**.

Zero dependências. ESM puro — roda em **Node.js**, **Browser** e **Web Workers**.

## Por que usar isso?

* **Screenshots PNG no Git** pesam megabytes e inflam o histórico rapidamente.
* **Hash criptográfico (`SHA-256`)** quebra 100% dos testes com 1 pixel de anti-aliasing e não diz *o quanto* mudou.
* **pHash/dHash global de 64 bits** ignora cor (escala de cinza), dilui mudanças pequenas na tela inteira e não pega erros de texto.

O `screen-snapshot-hash` resolve esses três pontos em uma única string:

```text
v1:<visual-128-hex (512 bits)>:<tree-64-hex (256 bits)>
```

## Como a hash é estruturada

### 1. Parte Visual — 512 bits (8 chunks em grade `2×4`, 64 bits por chunk)
A tela é dividida em uma grade **`2 colunas × 4 linhas`** (proporção `1:2`, ideal para telas mobile). Cada chunk guarda **64 bits (8 bytes)**:

| Fatia | Bits | O que captura |
| :--- | :---: | :--- |
| `dHash` Horizontal (`4×6`) | 24 bits | Bordas verticais / elementos lado a lado |
| `dHash` Vertical (`4×6`) | 24 bits | Bordas horizontais / headers, cards, listas, botões |
| Cor (`RGB 3-3-2`, metade sup. + inf.) | 16 bits | Cor média de 16 zonas da tela (`2×8`), detectando troca de cor/tema mesmo mantendo luminância |

Na comparação, além do `totalDiff` global, cada chunk é avaliado individualmente (`maxChunkDiff`), evitando que um botão removido num canto fique escondido na média da tela inteira — e permitindo ignorar áreas dinâmicas via `ignoreChunks`.

### 2. Árvore de Componentes — 256 bits (`SimHash`)
Extrai features ponderadas dos componentes visíveis (tipo/role, bounds quantizados, textos, `contentDescription`, `resourceName`/`testTag`, ações e estado) e gera um **SimHash de 256 bits** (64 caracteres hex).

* Suporta snapshots de **Android Views + Jetpack Compose semantics** (`{ views, composeSemantics }`) e **árvores genéricas** (`{ type, text, bounds, children }`).
* Detecta até erros de digitação em textos pequenos (`"Salvar"` → `"Salver"`), onde qualquer hash puramente visual daria ~`0%`.

## Uso rápido

```js
import {
  createScreenSnapshotHash,
  compareScreenSnapshotHash,
} from './src/screen-snapshot-hash.js';

// 1. Gere a hash a partir de um <canvas> ou buffer RGBA { data, width, height }
//    e (opcionalmente) da árvore de componentes:
const baselineHash = createScreenSnapshotHash({
  pixels: { data: rgbaUint8ClampedArray, width: 360, height: 720 }, // ou `canvas`
  snapshot: componentTree,
});
// -> "v1:1100800f0ff072db...:36cd36694ebf7508..." (196 chars)

// 2. Compare depois no teste de snapshot:
const result = compareScreenSnapshotHash(baselineHash, currentHash, {
  maxTotalDiff: 3,    // % máxima global
  maxChunkDiff: 12,   // % máxima em qualquer um dos 8 quadrantes (r0c0..r3c1)
  maxTreeDiff: 2,     // % máxima na árvore de componentes
  ignoreChunks: [],   // opcional: índices 0..7 a ignorar (ex.: [0, 1] = topo)
});

console.log(result.passed, result.totalDiff, result.reasons);
```

Também é possível usar apenas a parte visual (`{ pixels }` ou `{ canvas }`) ou apenas a árvore (`{ snapshot }`), além das funções individuais:
* `computeVisualHash(source)` / `compareVisualHash(hashA, hashB, options)`
* `computeTreeHash(snapshot)` / `compareTreeHash(hashA, hashB)`
* `parseScreenSnapshotHash(hash)`
* `generateChangeHeatmap(hashA, hashB, options)` (ou `generateChangeHeatmap(comparisonResult, options)`)

### Mapa de calor da mudança (`generateChangeHeatmap`)

Gera o mapa de calor `2×4` apenas a partir das duas hashes (sem imagem original), retornando **matriz 2D (`cells`)**, **grade ASCII/ANSI (`text`)** para logs de terminal/CI e **SVG standalone (`svg`)** para relatórios HTML:

```js
import { generateChangeHeatmap } from './src/screen-snapshot-hash.js';

const heatmap = generateChangeHeatmap(baselineHash, currentHash, {
  metric: 'totalDiff', // 'totalDiff' | 'structureDiff' | 'colorDiff'
  ansi: true,          // cores ANSI no terminal (opcional)
  width: 200,          // largura do SVG (opcional)
  height: 400,         // altura do SVG (opcional)
});

console.log(heatmap.text); // grade ASCII/ANSI
// heatmap.svg   -> <svg ...> pronto para relatório HTML
// heatmap.cells -> matriz 4×2 com { label, value, intensity, level, color, ignored }
```

Saída em texto (`heatmap.text`) quando um botão no canto inferior direito (`r3c1`) é removido:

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

## Estrutura do projeto

```text
├── src/
│   └── screen-snapshot-hash.js      # Implementação standalone (zero deps)
├── tests/
│   └── screen-snapshot-hash.test.mjs # Testes unitários (node:test)
├── examples/
│   └── demo.mjs                     # Demonstração prática de 6 cenários
└── package.json
```

## Rodando testes e demo

Requisitos: Node.js `>= 18`.

```bash
npm test
npm run demo
```

Exemplo de saída do `npm run demo`:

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

Repare nos dois destaques da saída acima:
* **Botão removido (`r3c1`)**: o diff global ficou em apenas `1.8%`, mas o chunk `r3c1` disparou para **`22.13%`**, pegando a regressão localizada.
* **Erro de digitação (`"Salvar"` → `"Salver"`)**: mesmo com pixels idênticos (`0%` visual), a hash da árvore acusou **`19.14%`**.

## Trade-off

Como nenhuma imagem é salva, quando um teste falha você sabe **quanto** mudou (estrutura, cor e árvore) e **em qual quadrante** (`r0c0`..`r3c1`), mas não há uma foto antiga salva para diff visual pixel a pixel.

## Licença

MIT
