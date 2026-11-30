/**
 * 一个建议可能跨多个物理仓。各仓解析值一致时直接使用；
 * 不一致时取较短覆盖天数，避免仓库层缩短被区域建议丢掉。
 * 开关类：任一仓关掉，则这组仓不再套用该开关。
 */
export function coverDaysForWarehouses(
  byWarehouse: Record<string, number>,
  fallback: number,
): { coverDays: number; mixed: boolean; byWarehouse: Record<string, number> } {
  const days = Object.values(byWarehouse).filter((d) => Number.isFinite(d));
  if (!days.length) return { coverDays: fallback, mixed: false, byWarehouse };
  const first = days[0]!;
  const mixed = days.some((d) => d !== first);
  return {
    coverDays: mixed ? Math.min(...days) : first,
    mixed,
    byWarehouse,
  };
}

export function enabledUnlessAnyOff(flags: boolean[], fallback: boolean): boolean {
  if (!flags.length) return fallback;
  return flags.every(Boolean);
}
