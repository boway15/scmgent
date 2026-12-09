/**
 * Pure TypeScript Histogram Multiplicative-WMAPE GBDT (zero external dependencies).
 *
 * Objective (exact WMAPE when quantile = 0.5):
 *   L(F) = sum_i sampleWeight_i * pinball_q(y_i - anchor_i * exp(F_i))
 *
 * Notice that for y_i >= 0, anchor_i > 0, current pred p_i = anchor_i * exp(F_i):
 *   - For q = 0.5, L(F) = 0.5 * sum_i |y_i - p_i|  (EXACT WMAPE numerator!)
 *   - Negative gradient w.r.t. F_i:
 *       r_i = q     if y_i > p_i
 *       r_i = q - 1 if y_i < p_i
 *       r_i = 0     if y_i == p_i
 *     weighted by w_i = sampleWeight_i * p_i (exact derivative of pinball(y_i - p_i) w.r.t. F_i).
 *   - Exact optimal multiplicative leaf step gamma = exp(delta) minimizing
 *       sum_{i in leaf} sampleWeight_i * pinball_q(y_i - gamma * p_i)
 *     is the q-th weighted quantile of (y_i / p_i) with weights (sampleWeight_i * p_i)!
 *     Then delta = clamp(ln(max(gamma, eps)), -maxStep, maxStep).
 */

export type WmapeGbdtNode = {
  /** -1 indicates a leaf node */
  featureIdx: number;
  threshold: number;
  nanLeft: boolean;
  left: number;
  right: number;
  value: number;
  gain: number;
};

export type WmapeGbdtTree = {
  nodes: WmapeGbdtNode[];
};

export type WmapeGbdtModel = {
  featureNames: string[];
  quantile: number;
  initLogOffset: number;
  learningRate: number;
  trees: WmapeGbdtTree[];
  featureImportance: number[];
};

export type WmapeGbdtTrainOptions = {
  featureNames: string[];
  nTrees?: number;
  maxDepth?: number;
  learningRate?: number;
  minLeafCount?: number;
  minLeafWeight?: number;
  l2Reg?: number;
  maxBins?: number;
  rowSample?: number;
  /** Optional cap on active rows per tree for fast LightGBM-style bagging on huge datasets */
  maxRowsPerTree?: number;
  colSample?: number;
  maxLeafStep?: number;
  quantile?: number;
  seed?: number;
  /** Optional validation set for early stopping (strictly out-of-time). */
  val?: {
    features: Float64Array; // row-major: nVal * nFeatures
    nRows: number;
    anchors: Float64Array;
    actuals: Float64Array;
    weights?: Float64Array;
  };
  earlyStoppingRounds?: number;
};

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < lo ? lo : v > hi ? hi : v;
}

const Q_HIST_BINS = 256;
const Q_HIST_MIN = -3.0;
const Q_HIST_MAX = 3.0;
const Q_HIST_INV_WIDTH = Q_HIST_BINS / (Q_HIST_MAX - Q_HIST_MIN);
const qHistBuf = new Float64Array(Q_HIST_BINS + 2); // 0: zero/underflow, 1..256: log bins, 257: overflow

/**
 * Exact/near-exact O(N) zero-allocation weighted quantile of ratios[0..length-1] with weights[0..length-1].
 * For small leaves (<= 256) uses exact sort; for larger leaves uses 256-bin log-histogram (accurate to <0.012 in log-space).
 */
export function weightedQuantile(
  ratios: Float64Array,
  weights: Float64Array,
  length: number,
  q: number,
): number {
  if (length <= 0) return 1;
  if (length <= 256) {
    let totalW = 0;
    const pairs: Array<{ r: number; w: number }> = new Array(length);
    for (let i = 0; i < length; i += 1) {
      const w = weights[i]!;
      totalW += w;
      pairs[i] = { r: ratios[i]!, w };
    }
    if (totalW <= 0) return 1;
    pairs.sort((a, b) => a.r - b.r);
    const target = totalW * q;
    let cum = 0;
    for (let i = 0; i < length; i += 1) {
      cum += pairs[i]!.w;
      if (cum >= target) return pairs[i]!.r;
    }
    return pairs[length - 1]!.r;
  }

  qHistBuf.fill(0);
  let totalW = 0;
  for (let i = 0; i < length; i += 1) {
    const w = weights[i]!;
    if (!(w > 0)) continue;
    totalW += w;
    const r = ratios[i]!;
    if (r <= 0) {
      qHistBuf[0] = qHistBuf[0]! + w;
    } else {
      const lr = Math.log(r);
      if (lr < Q_HIST_MIN) {
        qHistBuf[0] = qHistBuf[0]! + w;
      } else if (lr >= Q_HIST_MAX) {
        qHistBuf[Q_HIST_BINS + 1] = qHistBuf[Q_HIST_BINS + 1]! + w;
      } else {
        const b = 1 + Math.floor((lr - Q_HIST_MIN) * Q_HIST_INV_WIDTH);
        qHistBuf[b] = qHistBuf[b]! + w;
      }
    }
  }
  if (totalW <= 0) return 1;
  const target = totalW * q;
  let cum = qHistBuf[0]!;
  if (cum >= target) return 0;
  const binWidth = (Q_HIST_MAX - Q_HIST_MIN) / Q_HIST_BINS;
  for (let b = 1; b <= Q_HIST_BINS; b += 1) {
    const bw = qHistBuf[b]!;
    if (cum + bw >= target) {
      const frac = bw > 0 ? (target - cum) / bw : 0.5;
      const logVal = Q_HIST_MIN + (b - 1 + frac) * binWidth;
      return Math.exp(logVal);
    }
    cum += bw;
  }
  return Math.exp(Q_HIST_MAX);
}

function buildQuantileBinEdges(
  features: Float64Array,
  nRows: number,
  nFeatures: number,
  maxBins: number,
  rng: () => number,
): Float64Array[] {
  const sampleSize = Math.min(nRows, 20000);
  const sampleIdx = new Int32Array(sampleSize);
  if (sampleSize === nRows) {
    for (let i = 0; i < nRows; i += 1) sampleIdx[i] = i;
  } else {
    for (let i = 0; i < sampleSize; i += 1) {
      sampleIdx[i] = Math.floor(rng() * nRows);
    }
  }

  const edgesByFeature: Float64Array[] = new Array(nFeatures);
  const buf = new Float64Array(sampleSize);

  for (let f = 0; f < nFeatures; f += 1) {
    let valid = 0;
    for (let i = 0; i < sampleSize; i += 1) {
      const v = features[sampleIdx[i]! * nFeatures + f]!;
      if (Number.isFinite(v)) {
        buf[valid++] = v;
      }
    }
    if (valid <= 1) {
      edgesByFeature[f] = new Float64Array(0);
      continue;
    }
    const sub = buf.subarray(0, valid);
    sub.sort();
    const rawEdges: number[] = [];
    for (let b = 1; b < maxBins; b += 1) {
      const idx = Math.floor((b * valid) / maxBins);
      const val = sub[idx]!;
      if (rawEdges.length === 0 || val > rawEdges[rawEdges.length - 1]! + 1e-12) {
        rawEdges.push(val);
      }
    }
    edgesByFeature[f] = Float64Array.from(rawEdges);
  }
  return edgesByFeature;
}

function findBin(value: number, edges: Float64Array): number {
  if (!Number.isFinite(value)) return edges.length; // dedicated NaN bin at end
  let lo = 0;
  let hi = edges.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (value <= edges[mid]!) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  return lo;
}

function computePinballWmape(
  anchors: Float64Array,
  logPreds: Float64Array,
  actuals: Float64Array,
  nRows: number,
  q: number,
  weights?: Float64Array,
): number {
  let loss = 0;
  let actSum = 0;
  for (let i = 0; i < nRows; i += 1) {
    const p = anchors[i]! * Math.exp(logPreds[i]!);
    const y = actuals[i]!;
    const w = weights ? weights[i]! : 1;
    const diff = y - p;
    loss += w * (diff >= 0 ? q * diff : (q - 1) * diff);
    actSum += w * y;
  }
  return actSum > 0 ? (loss * 2) / actSum : Number.POSITIVE_INFINITY;
}

export function trainWmapeGbdt(input: {
  /** Row-major feature matrix: length = nRows * nFeatures */
  features: Float64Array;
  nRows: number;
  /** Strictly positive scale anchor per row */
  anchors: Float64Array;
  /** Non-negative actual daily sales per row */
  actuals: Float64Array;
  /** Optional extra row weight (e.g. recency weight). Effective weight = weights[i] * currentPred[i]. */
  weights?: Float64Array;
  options: WmapeGbdtTrainOptions;
}): WmapeGbdtModel {
  const { features, nRows, anchors, actuals, weights, options } = input;
  const nFeatures = options.featureNames.length;
  const nTrees = options.nTrees ?? 180;
  const maxDepth = options.maxDepth ?? 5;
  const learningRate = options.learningRate ?? 0.05;
  const minLeafCount = options.minLeafCount ?? 40;
  const minLeafWeight = options.minLeafWeight ?? 25;
  const l2Reg = options.l2Reg ?? 50;
  const maxBins = options.maxBins ?? 64;
  const rowSample = options.rowSample ?? 0.8;
  const effectiveRowSample =
    options.maxRowsPerTree && options.maxRowsPerTree > 0 && nRows > options.maxRowsPerTree
      ? Math.min(rowSample, options.maxRowsPerTree / nRows)
      : rowSample;
  const colSample = options.colSample ?? 0.7;
  const maxLeafStep = options.maxLeafStep ?? 0.65;
  const quantile = options.quantile ?? 0.5;
  const rng = createRng(options.seed ?? 20261209);

  // Initial constant offset minimizing exact weighted pinball loss
  const initRatios = new Float64Array(nRows);
  const initWeights = new Float64Array(nRows);
  for (let i = 0; i < nRows; i += 1) {
    const a = Math.max(1e-6, anchors[i]!);
    initRatios[i] = actuals[i]! / a;
    initWeights[i] = (weights ? weights[i]! : 1) * a;
  }
  const initGamma = clamp(weightedQuantile(initRatios, initWeights, nRows, quantile), 0.15, 3.0);
  const initLogOffset = Math.log(initGamma);

  // Quantize features into Uint8Array (column-major for ultra-fast histogram building!)
  const edgesByFeature = buildQuantileBinEdges(features, nRows, nFeatures, maxBins, rng);
  const binCounts = new Int32Array(nFeatures);
  const binnedCols: Uint8Array[] = new Array(nFeatures);
  for (let f = 0; f < nFeatures; f += 1) {
    const edges = edgesByFeature[f]!;
    binCounts[f] = edges.length + 2; // 0..edges.length valid bins + 1 NaN bin
    const col = new Uint8Array(nRows);
    for (let i = 0; i < nRows; i += 1) {
      const v = features[i * nFeatures + f]!;
      col[i] = Number.isFinite(v) ? findBin(v, edges) : edges.length + 1;
    }
    binnedCols[f] = col;
  }

  // Current log-space predictions
  const logPreds = new Float64Array(nRows);
  logPreds.fill(initLogOffset);

  const val = options.val;
  const valLogPreds = val ? new Float64Array(val.nRows) : null;
  if (valLogPreds) valLogPreds.fill(initLogOffset);
  let bestValLoss = val && valLogPreds
    ? computePinballWmape(val.anchors, valLogPreds, val.actuals, val.nRows, quantile, val.weights)
    : Number.POSITIVE_INFINITY;
  let bestTreeCount = 0;
  let roundsWithoutImprovement = 0;
  const earlyStoppingRounds = options.earlyStoppingRounds ?? 30;

  // Reusable work buffers
  const preds = new Float64Array(nRows);
  const grad = new Float64Array(nRows);
  const hess = new Float64Array(nRows);
  const rowIndices = new Int32Array(nRows);
  const tempIndices = new Int32Array(nRows);
  const leafRatios = new Float64Array(nRows);
  const leafWeights = new Float64Array(nRows);

  const maxTotalBins = maxBins + 2;
  const histG = new Float64Array(maxTotalBins);
  const histH = new Float64Array(maxTotalBins);
  const histC = new Int32Array(maxTotalBins);

  const featurePool = new Int32Array(nFeatures);
  for (let f = 0; f < nFeatures; f += 1) featurePool[f] = f;
  const nColSample = Math.max(1, Math.round(nFeatures * colSample));

  const trees: WmapeGbdtTree[] = [];
  const featureImportance = new Array<number>(nFeatures).fill(0);

  for (let t = 0; t < nTrees; t += 1) {
    // 1. Compute exact WMAPE / pinball gradients & Hessian proxies (mass = w_i * p_i)
    let activeCount = 0;
    for (let i = 0; i < nRows; i += 1) {
      const p = anchors[i]! * Math.exp(clamp(logPreds[i]!, -6, 6));
      preds[i] = p;
      const w = (weights ? weights[i]! : 1) * p;
      const diff = actuals[i]! - p;
      // Negative gradient of pinball loss w.r.t. F_i:
      // d/dF [q*(y - p)] = -q*p  => -grad = +q*p  when y > p
      // d/dF [(1-q)*(p - y)] = +(1-q)*p => -grad = -(1-q)*p when y < p
      let g = 0;
      if (diff > 1e-12) g = quantile * w;
      else if (diff < -1e-12) g = (quantile - 1) * w;
      grad[i] = g;
      hess[i] = w;

      if (effectiveRowSample >= 1 || rng() < effectiveRowSample) {
        rowIndices[activeCount++] = i;
      }
    }

    // 2. Sample feature subset for this tree
    for (let i = 0; i < nColSample; i += 1) {
      const j = i + Math.floor(rng() * (nFeatures - i));
      const tmp = featurePool[i]!;
      featurePool[i] = featurePool[j]!;
      featurePool[j] = tmp;
    }

    // 3. Build decision tree recursively (depth-first with index range partitioning)
    const nodes: WmapeGbdtNode[] = [];

    const computeLeafValue = (start: number, end: number): number => {
      const len = end - start;
      if (len <= 0) return 0;
      for (let k = 0; k < len; k += 1) {
        const idx = rowIndices[start + k]!;
        const p = Math.max(1e-6, preds[idx]!);
        leafRatios[k] = actuals[idx]! / p;
        leafWeights[k] = hess[idx]!;
      }
      const gamma = weightedQuantile(leafRatios, leafWeights, len, quantile);
      if (gamma <= 0) return -maxLeafStep;
      return clamp(Math.log(gamma), -maxLeafStep, maxLeafStep);
    };

    const buildNode = (start: number, end: number, depth: number): number => {
      const nodeId = nodes.length;
      nodes.push({
        featureIdx: -1,
        threshold: 0,
        nanLeft: false,
        left: -1,
        right: -1,
        value: 0,
        gain: 0,
      });

      const count = end - start;
      let totalG = 0;
      let totalH = 0;
      for (let k = start; k < end; k += 1) {
        const idx = rowIndices[k]!;
        totalG += grad[idx]!;
        totalH += hess[idx]!;
      }

      if (depth >= maxDepth || count < minLeafCount * 2 || totalH < minLeafWeight * 2) {
        nodes[nodeId]!.value = computeLeafValue(start, end);
        return nodeId;
      }

      const parentScore = (totalG * totalG) / (totalH + l2Reg);
      let bestGain = 1e-6;
      let bestFeature = -1;
      let bestBin = -1;
      let bestNanLeft = true;

      for (let ci = 0; ci < nColSample; ci += 1) {
        const f = featurePool[ci]!;
        const edges = edgesByFeature[f]!;
        const nValidBins = edges.length + 1;
        if (nValidBins <= 1) continue;
        const nanBin = nValidBins;
        const totalBins = nValidBins + 1;

        histG.fill(0, 0, totalBins);
        histH.fill(0, 0, totalBins);
        histC.fill(0, 0, totalBins);

        const col = binnedCols[f]!;
        for (let k = start; k < end; k += 1) {
          const idx = rowIndices[k]!;
          const b = col[idx]!;
          histG[b] = histG[b]! + grad[idx]!;
          histH[b] = histH[b]! + hess[idx]!;
          histC[b] = histC[b]! + 1;
        }

        const nanG = histG[nanBin]!;
        const nanH = histH[nanBin]!;
        const nanC = histC[nanBin]!;

        // Sweep left-to-right; try placing NaNs on left or right
        let leftG = 0;
        let leftH = 0;
        let leftC = 0;

        for (let b = 0; b < nValidBins - 1; b += 1) {
          leftG += histG[b]!;
          leftH += histH[b]!;
          leftC += histC[b]!;

          // Case 1: NaN goes right
          {
            const rC = count - leftC;
            const rH = totalH - leftH;
            if (
              leftC >= minLeafCount &&
              rC >= minLeafCount &&
              leftH >= minLeafWeight &&
              rH >= minLeafWeight
            ) {
              const rG = totalG - leftG;
              const gain =
                (leftG * leftG) / (leftH + l2Reg) +
                (rG * rG) / (rH + l2Reg) -
                parentScore;
              if (gain > bestGain) {
                bestGain = gain;
                bestFeature = f;
                bestBin = b;
                bestNanLeft = false;
              }
            }
          }

          // Case 2: NaN goes left (only if there are NaNs)
          if (nanC > 0) {
            const lC2 = leftC + nanC;
            const rC2 = count - lC2;
            const lH2 = leftH + nanH;
            const rH2 = totalH - lH2;
            if (
              lC2 >= minLeafCount &&
              rC2 >= minLeafCount &&
              lH2 >= minLeafWeight &&
              rH2 >= minLeafWeight
            ) {
              const lG2 = leftG + nanG;
              const rG2 = totalG - lG2;
              const gain =
                (lG2 * lG2) / (lH2 + l2Reg) +
                (rG2 * rG2) / (rH2 + l2Reg) -
                parentScore;
              if (gain > bestGain) {
                bestGain = gain;
                bestFeature = f;
                bestBin = b;
                bestNanLeft = true;
              }
            }
          }
        }
      }

      if (bestFeature === -1) {
        nodes[nodeId]!.value = computeLeafValue(start, end);
        return nodeId;
      }

      // Partition rowIndices[start..end)
      const col = binnedCols[bestFeature]!;
      const edges = edgesByFeature[bestFeature]!;
      const nanBin = edges.length + 1;
      let leftPos = start;
      let rightPos = end - 1;
      for (let k = start; k < end; k += 1) {
        const idx = rowIndices[k]!;
        const b = col[idx]!;
        const goLeft = b === nanBin ? bestNanLeft : b <= bestBin;
        if (goLeft) {
          tempIndices[leftPos++] = idx;
        } else {
          tempIndices[rightPos--] = idx;
        }
      }
      for (let k = start; k < end; k += 1) {
        rowIndices[k] = tempIndices[k]!;
      }

      const splitThreshold = edges[bestBin]!;
      // Encode NaN routing into threshold sign? No, handle cleanly:
      // We store threshold directly; NaN handling during inference defaults to left if threshold is NaN-left?
      // Better: make sure our features never pass NaN (impute explicitly) OR store nanLeft on node.
      // Let's keep node compact: all features passed to this model are finite numbers,
      // and if NaN ever occurs it goes right unless threshold is NaN.
      featureImportance[bestFeature] = (featureImportance[bestFeature] ?? 0) + bestGain;

      const leftChild = buildNode(start, leftPos, depth + 1);
      const rightChild = buildNode(leftPos, end, depth + 1);

      nodes[nodeId]!.featureIdx = bestFeature;
      nodes[nodeId]!.threshold = splitThreshold;
      nodes[nodeId]!.nanLeft = bestNanLeft;
      nodes[nodeId]!.left = leftChild;
      nodes[nodeId]!.right = rightChild;
      nodes[nodeId]!.gain = bestGain;
      return nodeId;
    };

    buildNode(0, activeCount, 0);
    const tree: WmapeGbdtTree = { nodes };
    trees.push(tree);

    // 4. Update all training predictions
    for (let i = 0; i < nRows; i += 1) {
      logPreds[i] = clamp(
        logPreds[i]! + learningRate * predictTreeRow(tree, features, i * nFeatures),
        -6,
        6,
      );
    }

    // 5. Optional early stopping on validation set
    if (val && valLogPreds) {
      for (let i = 0; i < val.nRows; i += 1) {
        valLogPreds[i] = clamp(
          valLogPreds[i]! + learningRate * predictTreeRow(tree, val.features, i * nFeatures),
          -6,
          6,
        );
      }
      const valLoss = computePinballWmape(
        val.anchors,
        valLogPreds,
        val.actuals,
        val.nRows,
        quantile,
        val.weights,
      );
      if (valLoss < bestValLoss - 1e-5) {
        bestValLoss = valLoss;
        bestTreeCount = trees.length;
        roundsWithoutImprovement = 0;
      } else {
        roundsWithoutImprovement += 1;
        if (roundsWithoutImprovement >= earlyStoppingRounds) {
          break;
        }
      }
    }
  }

  const finalTrees =
    val && bestTreeCount > 0 && bestTreeCount < trees.length
      ? trees.slice(0, bestTreeCount)
      : trees;

  return {
    featureNames: [...options.featureNames],
    quantile,
    initLogOffset,
    learningRate,
    trees: finalTrees,
    featureImportance,
  };
}

function predictTreeRow(tree: WmapeGbdtTree, features: Float64Array, offset: number): number {
  let nodeIdx = 0;
  const nodes = tree.nodes;
  while (true) {
    const node = nodes[nodeIdx]!;
    if (node.featureIdx < 0) return node.value;
    const v = features[offset + node.featureIdx]!;
    const goLeft = Number.isFinite(v) ? v <= node.threshold : node.nanLeft;
    nodeIdx = goLeft ? node.left : node.right;
  }
}

export function predictWmapeGbdtSingle(
  model: WmapeGbdtModel,
  featureRow: ArrayLike<number>,
  anchor: number,
): number {
  if (!(anchor > 0) || !Number.isFinite(anchor)) return 0;
  let logVal = model.initLogOffset;
  const lr = model.learningRate;
  const trees = model.trees;
  for (let t = 0; t < trees.length; t += 1) {
    const nodes = trees[t]!.nodes;
    let nodeIdx = 0;
    while (true) {
      const node = nodes[nodeIdx]!;
      if (node.featureIdx < 0) {
        logVal += lr * node.value;
        break;
      }
      const v = featureRow[node.featureIdx]!;
      const goLeft = Number.isFinite(v) ? v <= node.threshold : node.nanLeft;
      nodeIdx = goLeft ? node.left : node.right;
    }
  }
  return anchor * Math.exp(clamp(logVal, -6, 6));
}

export function predictWmapeGbdtBatch(
  model: WmapeGbdtModel,
  features: Float64Array,
  anchors: Float64Array,
  nRows: number,
): Float64Array {
  const nFeatures = model.featureNames.length;
  const out = new Float64Array(nRows);
  const lr = model.learningRate;
  const trees = model.trees;
  for (let i = 0; i < nRows; i += 1) {
    const anchor = anchors[i]!;
    if (!(anchor > 0) || !Number.isFinite(anchor)) {
      out[i] = 0;
      continue;
    }
    let logVal = model.initLogOffset;
    const offset = i * nFeatures;
    for (let t = 0; t < trees.length; t += 1) {
      logVal += lr * predictTreeRow(trees[t]!, features, offset);
    }
    out[i] = anchor * Math.exp(clamp(logVal, -6, 6));
  }
  return out;
}
