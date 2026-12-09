import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  predictWmapeGbdtBatch,
  predictWmapeGbdtSingle,
  trainWmapeGbdt,
  weightedQuantile,
} from './forecast-wmape-gbdt.js';

function wmape(preds: Float64Array, actuals: Float64Array, n: number): number {
  let abs = 0;
  let act = 0;
  for (let i = 0; i < n; i += 1) {
    abs += Math.abs(preds[i]! - actuals[i]!);
    act += actuals[i]!;
  }
  return act > 0 ? abs / act : 0;
}

describe('forecast-wmape-gbdt', () => {
  it('weightedQuantile matches exact weighted median for small and large inputs', () => {
    const smallR = Float64Array.from([0.5, 1.0, 2.0, 4.0]);
    const smallW = Float64Array.from([1, 1, 5, 1]);
    assert.equal(weightedQuantile(smallR, smallW, 4, 0.5), 2.0);

    // Large array (> 256) exercises the O(N) 256-bin log-histogram path
    const n = 1000;
    const largeR = new Float64Array(n);
    const largeW = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
      largeR[i] = i < 500 ? 0.8 : 1.6;
      largeW[i] = i < 500 ? 1.0 : 3.0; // 75% weight at 1.6
    }
    const q50 = weightedQuantile(largeR, largeW, n, 0.5);
    assert.ok(Math.abs(q50 - 1.6) < 0.05, `expected ~1.6, got ${q50}`);
    const q10 = weightedQuantile(largeR, largeW, n, 0.1);
    assert.ok(Math.abs(q10 - 0.8) < 0.05, `expected ~0.8, got ${q10}`);
  });

  it('learns non-linear multiplicative WMAPE structure and beats anchor baseline decisively', () => {
    const nRows = 1200;
    const nFeat = 3;
    const features = new Float64Array(nRows * nFeat);
    const anchors = new Float64Array(nRows);
    const actuals = new Float64Array(nRows);

    let s = 42;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };

    for (let i = 0; i < nRows; i += 1) {
      const f0 = rand() * 2 - 1; // trend
      const f1 = rand() > 0.5 ? 1 : 0; // peak indicator
      const f2 = rand(); // noise
      features[i * nFeat + 0] = f0;
      features[i * nFeat + 1] = f1;
      features[i * nFeat + 2] = f2;
      const anchor = 5 + rand() * 30;
      anchors[i] = anchor;
      const mult = (f0 > 0 ? 1.35 : 0.7) * (f1 > 0.5 ? 1.25 : 0.88);
      actuals[i] = anchor * mult * (0.95 + 0.1 * rand());
    }

    const baseWmape = wmape(anchors, actuals, nRows);
    const model = trainWmapeGbdt({
      features,
      nRows,
      anchors,
      actuals,
      options: {
        featureNames: ['trend', 'peak', 'noise'],
        nTrees: 60,
        maxDepth: 3,
        learningRate: 0.08,
        minLeafCount: 15,
        l2Reg: 10,
        seed: 7,
      },
    });
    const preds = predictWmapeGbdtBatch(model, features, anchors, nRows);
    const modelWmape = wmape(preds, actuals, nRows);

    assert.ok(modelWmape < baseWmape * 0.3, `expected dramatic WMAPE drop: ${baseWmape} -> ${modelWmape}`);
    assert.ok(modelWmape < 0.06, `expected WMAPE < 6%, got ${(modelWmape * 100).toFixed(2)}%`);
    assert.ok(model.featureImportance[0]! > model.featureImportance[2]! * 5);

    // Single-row prediction matches batch prediction
    const single0 = predictWmapeGbdtSingle(model, features.subarray(0, nFeat), anchors[0]!);
    assert.ok(Math.abs(single0 - preds[0]!) < 1e-9);
  });

  it('handles NaN feature values and zero actuals cleanly without producing NaN predictions', () => {
    const nRows = 200;
    const features = new Float64Array(nRows * 2);
    const anchors = new Float64Array(nRows);
    const actuals = new Float64Array(nRows);
    for (let i = 0; i < nRows; i += 1) {
      features[i * 2 + 0] = i % 5 === 0 ? Number.NaN : i / nRows;
      features[i * 2 + 1] = i % 2;
      anchors[i] = 10;
      actuals[i] = i % 4 === 0 ? 0 : 8 + (i % 5);
    }
    const model = trainWmapeGbdt({
      features,
      nRows,
      anchors,
      actuals,
      options: { featureNames: ['f0', 'f1'], nTrees: 25, maxDepth: 3, minLeafCount: 10, seed: 3 },
    });
    const preds = predictWmapeGbdtBatch(model, features, anchors, nRows);
    for (let i = 0; i < nRows; i += 1) {
      assert.ok(Number.isFinite(preds[i]!) && preds[i]! >= 0);
    }
  });
});
