import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { placeSidebarFlyout } from './place-sidebar-flyout.js';

describe('placeSidebarFlyout', () => {
  it('places the panel to the right of the icon, top-aligned', () => {
    assert.deepEqual(
      placeSidebarFlyout({
        trigger: { top: 80, left: 12, right: 64, bottom: 112 },
        panelWidth: 240,
        panelHeight: 160,
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
      { top: 80, left: 68 },
    );
  });

  it('shifts up when the panel would pass the bottom padding', () => {
    assert.deepEqual(
      placeSidebarFlyout({
        trigger: { top: 700, left: 12, right: 64, bottom: 732 },
        panelWidth: 240,
        panelHeight: 200,
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
      { top: 592, left: 68 },
    );
  });

  it('clamps to the right padding when the panel would leave the viewport', () => {
    assert.deepEqual(
      placeSidebarFlyout({
        trigger: { top: 80, left: 1100, right: 1160, bottom: 112 },
        panelWidth: 240,
        panelHeight: 160,
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
      { top: 80, left: 1032 },
    );
  });

  it('clamps left to the padding when the preferred left is under 8px', () => {
    assert.deepEqual(
      placeSidebarFlyout({
        trigger: { top: 40, left: 0, right: 2, bottom: 72 },
        panelWidth: 240,
        panelHeight: 160,
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
      { top: 40, left: 8 },
    );
  });

  it('clamps top to the padding when the panel is taller than the viewport', () => {
    assert.deepEqual(
      placeSidebarFlyout({
        trigger: { top: 100, left: 12, right: 64, bottom: 132 },
        panelWidth: 240,
        panelHeight: 900,
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
      { top: 8, left: 68 },
    );
  });
});