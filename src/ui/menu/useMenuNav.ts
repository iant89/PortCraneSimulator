import { useEffect, type RefObject } from 'react';

/** Arrow-key / gamepad-style focus movement across the enabled buttons of a menu list. */
export function useMenuNav(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const items = () => Array.from(el.querySelectorAll<HTMLElement>('button:not([disabled]), input, select')).filter((n) => n.offsetParent !== null);
    const first = el.querySelector<HTMLElement>('[data-autofocus]:not([disabled])') ?? items()[0];
    // Don't pop the on-screen keyboard or highlight on touch devices.
    if (!window.matchMedia('(pointer: coarse)').matches) first?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement && e.target.type === 'range' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const list = items();
      if (!list.length) return;
      const i = list.indexOf(document.activeElement as HTMLElement);
      const next = e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
      list[i < 0 ? 0 : next].focus();
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ref]);
}
