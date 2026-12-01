export type FlyoutRect = {
  top: number;
  left: number;
  right: number;
  bottom: number;
};

export function placeSidebarFlyout({
  trigger,
  panelWidth,
  panelHeight,
  viewportWidth,
  viewportHeight,
  gap = 4,
  padding = 8,
}: {
  trigger: FlyoutRect;
  panelWidth: number;
  panelHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  gap?: number;
  padding?: number;
}): { top: number; left: number } {
  let left = trigger.right + gap;
  if (left + panelWidth > viewportWidth - padding) {
    left = viewportWidth - panelWidth - padding;
  }
  if (left < padding) left = padding;

  let top = trigger.top;
  if (top + panelHeight > viewportHeight - padding) {
    top = viewportHeight - padding - panelHeight;
  }
  if (top < padding) top = padding;

  return { top, left };
}