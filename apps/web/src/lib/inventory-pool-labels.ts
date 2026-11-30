/** 三池对人展示名。代码池名 local / in_transit / overseas 不变。 */
export const POOL_DISPLAY_LABEL = {
  local: '国内未发',
  in_transit: '在途',
  overseas: '海外库存',
} as const;

export type InventoryPoolId = keyof typeof POOL_DISPLAY_LABEL;
