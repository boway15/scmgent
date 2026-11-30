/** 数据中心 / 库存镜像列表共用表格 Token（scm-design：Body/Label 均为 14px） */

export const listTableWrap =
  'max-h-[min(70vh,720px)] overflow-auto rounded-md border border-border bg-card';

/** 表头 = Label 14px / Regular / text-sub；勿再叠加 `relative`（与 sticky 冲突） */
export const listTableThBase =
  'whitespace-nowrap border-b border-border bg-muted text-left text-sm font-normal text-text-sub';

/** 表体 = Body 14px */
export const listTableTdBase = 'border-b border-border/50 align-middle text-sm text-text-main';

export const listTableTr = 'group cursor-default hover:bg-muted/30';