import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildForecastCalibrationImportCsv,
  buildForecastHorizonDetailCsv,
  buildForecastHorizonWideCsv,
} from './forecast-horizon-export.js';
import type { ForecastHorizonRow } from './forecast-horizon.js';
import { ALLCAT_V41_MODEL } from './forecast-allcat-v41.js';

function sampleRow(overrides: Partial<ForecastHorizonRow> = {}): ForecastHorizonRow {
  return {
    skuId: 'sku-1',
    skuCode: 'SKU-A',
    skuName: '商品A',
    category: '猫砂',
    station: 'GLOBAL',
    platform: 'ALL',
    salesRegion: 'ALL',
    lifecycle: 'mature',
    forecastProfileClass: null,
    profileSegment: 'T1',
    months: [
      {
        id: 'm1',
        forecastYear: 2026,
        month: 7,
        monthLabel: '2026-07',
        forecastDailyAvg: 10,
        manualDailyAvg: null,
        effectiveDailyAvg: 10,
        adjustReason: null,
        baselineDailyAvg: 9,
        lifecycle: 'mature',
        confidenceLevel: 'high',
        skuTrendFactor: null,
        seasonalityFactor: 1,
        trendFactor: 1,
        categoryCombinedFactor: 1,
        categoryTrendWasClipped: false,
        categoryTrendMatched: true,
        horizonFactors: null,
        allCatV41Factors: {
          tier: 'T1',
          d6: 12,
          d3: 11,
          trendRatio: 1.05,
          cv6: 0.4,
          seasonalDaily: 10.5,
          formula: 'test',
          algorithm: 'v41',
        },
        forecastModel: ALLCAT_V41_MODEL,
      },
    ],
    historyMonths: [
      {
        forecastYear: 2026,
        month: 6,
        monthLabel: '2026-06',
        qtySold: 300,
        actualDailyAvg: 10,
      },
    ],
    currentMonthActualDailyAvg: null,
    closedMonthActualDailyAvg: {},
    ...overrides,
  };
}

describe('forecast-horizon-export', () => {
  it('buildForecastHorizonWideCsv matches future matrix columns', () => {
    const { csv, rowCount } = buildForecastHorizonWideCsv({
      horizon: [{ monthLabel: '2026-07' }, { monthLabel: '2026-08' }],
      historyHorizon: [],
      items: [sampleRow()],
    });
    assert.equal(rowCount, 1);
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
    assert.equal(lines[0], 'SKU,SKU名称,区域,平台,生命周期,分层,"=""2026-07""","=""2026-08"""');
    assert.equal(lines[1], 'SKU-A,商品A,全部,全平台,成熟,T1 主力稳定,10.00,');
  });

  it('buildForecastHorizonDetailCsv keeps actual daily only on the current Shanghai month', () => {
    const now = new Date();
    const shanghaiParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(now);
    const values = Object.fromEntries(shanghaiParts.map((part) => [part.type, part.value]));
    const currentLabel = `${values.year}-${values.month}`;
    const next = new Date(Date.UTC(Number(values.year), Number(values.month), 1));
    const nextLabel = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}`;

    const baseMonth = sampleRow().months[0]!;
    const row = sampleRow({
      currentMonthActualDailyAvg: 10,
      historyMonths: [
        {
          forecastYear: 2026,
          month: 6,
          monthLabel: '2026-06',
          qtySold: 300,
          actualDailyAvg: 99,
        },
      ],
      months: [
        {
          ...baseMonth,
          id: 'm-current',
          month: Number(values.month),
          monthLabel: currentLabel,
        },
        {
          ...baseMonth,
          id: 'm-next',
          month: next.getUTCMonth() + 1,
          monthLabel: nextLabel,
        },
      ],
    });
    const { csv, rowCount } = buildForecastHorizonDetailCsv({
      horizon: [{ monthLabel: currentLabel }, { monthLabel: nextLabel }],
      historyHorizon: [{ monthLabel: '2026-06' }],
      items: [row],
    });
    assert.equal(rowCount, 2);
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
    assert.equal(
      lines[0],
      'SKU,区域,品类,平台,绝对月,生命周期,置信度,基线日均,T层,d6,趋势比,季节朴素,生效日均,系统预测,校准值,实际日均,调整原因',
    );
    assert.equal(lines[0]?.includes('时段'), false);
    assert.match(
      lines[1]!,
      new RegExp(
        `^SKU-A,全部,猫砂,全平台,"=""${currentLabel}""",成熟,高,9\\.00,T1,12\\.00,1\\.05,10\\.50,10\\.00,10\\.00,,10\\.00,$`,
      ),
    );
    assert.match(lines[2]!, new RegExp(`^SKU-A,全部,猫砂,全平台,"=""${nextLabel}""",`));
    assert.match(lines[2]!, /,10\.00,10\.00,,,$/);
    assert.equal(csv.includes('历史'), false);
    assert.equal(csv.includes('99.00'), false);
  });

  it('buildForecastHorizonDetailCsv writes the closed-month actual on past months', () => {
    const now = new Date();
    const shanghaiParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(now);
    const values = Object.fromEntries(shanghaiParts.map((part) => [part.type, part.value]));
    const currentYear = Number(values.year);
    const currentMonth = Number(values.month);
    const previous = new Date(Date.UTC(currentYear, currentMonth - 2, 1));
    const prevLabel = `${previous.getUTCFullYear()}-${String(previous.getUTCMonth() + 1).padStart(2, '0')}`;
    const currentLabel = `${values.year}-${values.month}`;
    const baseMonth = sampleRow().months[0]!;
    const row = sampleRow({
      currentMonthActualDailyAvg: 10,
      closedMonthActualDailyAvg: { [prevLabel]: 8.5 },
      months: [
        {
          ...baseMonth,
          id: 'm-past',
          forecastYear: previous.getUTCFullYear(),
          month: previous.getUTCMonth() + 1,
          monthLabel: prevLabel,
        },
        {
          ...baseMonth,
          id: 'm-current',
          forecastYear: currentYear,
          month: currentMonth,
          monthLabel: currentLabel,
        },
      ],
    });
    const { csv } = buildForecastHorizonDetailCsv({
      horizon: [{ monthLabel: prevLabel }, { monthLabel: currentLabel }],
      historyHorizon: [],
      items: [row],
    });
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
    assert.match(lines[1]!, new RegExp(`,"=""${prevLabel}""",`));
    assert.match(lines[1]!, /,10\.00,10\.00,,8\.50,$/);
    assert.match(lines[2]!, /,10\.00,10\.00,,10\.00,$/);
  });

  it('buildForecastHorizonDetailCsv leaves a blank cell when current-month actual is null', () => {
    const { csv } = buildForecastHorizonDetailCsv({
      horizon: [{ monthLabel: '2026-07' }],
      historyHorizon: [],
      items: [sampleRow({ currentMonthActualDailyAvg: null, historyMonths: [] })],
    });
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
    assert.match(lines[1]!, /,10\.00,10\.00,,,$/);
  });

  it('buildForecastCalibrationImportCsv matches wide effective daily on split platforms only', () => {
    const { csv, rowCount } = buildForecastCalibrationImportCsv({
      horizon: [{ monthLabel: '2026-07' }],
      historyHorizon: [],
      items: [
        sampleRow({ platform: 'AMAZON', salesRegion: 'US' }),
        sampleRow({ platform: 'ALL', salesRegion: 'US', skuCode: 'SKU-B' }),
        sampleRow({ platform: 'AMAZON', salesRegion: 'ALL', skuCode: 'SKU-C' }),
      ],
    });
    assert.equal(rowCount, 1);
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
    assert.equal(lines[0], 'SKU,SKU名称,区域,平台,生命周期,分层,"=""2026-07"""');
    assert.match(lines[1]!, /^SKU-A,商品A,US,AMAZON,成熟,T1 主力稳定,10\.00$/);
  });

  it('keeps each channel on its own export row', () => {
    const { csv, rowCount } = buildForecastHorizonWideCsv({
      horizon: [{ monthLabel: '2026-07' }],
      historyHorizon: [],
      items: [
        sampleRow({ platform: 'AMAZON', skuId: 'sku-1' }),
        sampleRow({ platform: 'WALMART', skuId: 'sku-1', skuCode: 'SKU-A' }),
      ],
    });
    assert.equal(rowCount, 2);
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
    assert.match(lines[1]!, /^SKU-A,商品A,全部,AMAZON,/);
    assert.match(lines[2]!, /^SKU-A,商品A,全部,WALMART,/);
  });
});
