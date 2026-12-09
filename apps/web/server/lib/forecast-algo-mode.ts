/** 预测主算法：legacy=horizon v2；monthly_abcd=月级 ABCD；allcat_v41=全品类 V4.1；allcat_v42=四因子可反算 V4.2；allcat_v50=WMAPE-GBDT+日级残差 V5.0 */
export type ForecastAlgoMode = 'legacy' | 'monthly_abcd' | 'allcat_v41' | 'allcat_v42' | 'allcat_v50';

const VALID: ForecastAlgoMode[] = ['legacy', 'monthly_abcd', 'allcat_v41', 'allcat_v42', 'allcat_v50'];

export function resolveForecastAlgoMode(override?: string | null): ForecastAlgoMode {
  const raw = (override ?? process.env.FORECAST_ALGO_MODE ?? 'allcat_v50').trim().toLowerCase();
  if (VALID.includes(raw as ForecastAlgoMode)) {
    return raw as ForecastAlgoMode;
  }
  return 'allcat_v50';
}

export function isMonthlyAbcdAlgoMode(mode?: ForecastAlgoMode): boolean {
  return (mode ?? resolveForecastAlgoMode()) === 'monthly_abcd';
}

export function isAllCatV41AlgoMode(mode?: ForecastAlgoMode): boolean {
  return (mode ?? resolveForecastAlgoMode()) === 'allcat_v41';
}

export function isAllCatV42AlgoMode(mode?: ForecastAlgoMode): boolean {
  return (mode ?? resolveForecastAlgoMode()) === 'allcat_v42';
}

export function isAllCatV50AlgoMode(mode?: ForecastAlgoMode): boolean {
  return (mode ?? resolveForecastAlgoMode()) === 'allcat_v50';
}

export function isAllCatAlgoMode(mode?: ForecastAlgoMode): boolean {
  const resolved = mode ?? resolveForecastAlgoMode();
  return resolved === 'allcat_v41' || resolved === 'allcat_v42' || resolved === 'allcat_v50';
}
