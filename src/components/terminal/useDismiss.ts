'use client';

import { useEffect, type RefObject } from 'react';

/**
 * Closes a popover on Escape or when the pointer or focus leaves its wrapper.
 * The wrapper's first button is the trigger and gets focus back after Escape.
 */
export function useDismiss(
  open: boolean,
  wrapperRef: RefObject<HTMLElement | null>,
  onClose: () => void
): void {
  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Capture phase: Escape closes only the popover, not the active view.
      e.preventDefault();
      e.stopPropagation();
      onClose();
      wrapperRef.current?.querySelector('button')?.focus();
    };
    const onOutside = (e: Event) => {
      if (!wrapperRef.current?.contains(e.target as Node)) onClose();
    };

    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onOutside);
    document.addEventListener('focusin', onOutside);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('focusin', onOutside);
    };
  }, [open, wrapperRef, onClose]);
}
