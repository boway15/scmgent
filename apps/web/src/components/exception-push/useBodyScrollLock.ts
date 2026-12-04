import { useEffect } from 'react';

/** 抽屉打开时锁定底层页面滚动，关闭后恢复 */
export function useBodyScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return;

    const scrollY = window.scrollY;
    const { style } = document.body;
    const previous = {
      overflow: style.overflow,
      position: style.position,
      top: style.top,
      width: style.width,
      left: style.left,
      right: style.right,
    };

    style.overflow = 'hidden';
    style.position = 'fixed';
    style.top = `-${scrollY}px`;
    style.left = '0';
    style.right = '0';
    style.width = '100%';

    return () => {
      style.overflow = previous.overflow;
      style.position = previous.position;
      style.top = previous.top;
      style.width = previous.width;
      style.left = previous.left;
      style.right = previous.right;
      window.scrollTo(0, scrollY);
    };
  }, [locked]);
}
