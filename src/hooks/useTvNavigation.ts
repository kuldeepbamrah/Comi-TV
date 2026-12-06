import { useEffect } from 'react';

type Direction = 'up' | 'down' | 'left' | 'right';

interface CandidateBox {
  el: HTMLElement;
  left: number;
  right: number;
  centerX: number;
  docTop: number;
  docBottom: number;
  docCenterY: number;
  height: number;
  carousel: Element | null;
  isUtility: boolean;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.tv-focusable')).filter(
    (el) => {
      if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }
  );
}

function clearTvFocusMarker(): void {
  document.querySelectorAll<HTMLElement>('[data-tv-focused="true"]').forEach((node) => {
    node.removeAttribute('data-tv-focused');
  });
}

function applyTvFocus(el: HTMLElement, instant = false): void {
  clearTvFocusMarker();
  el.setAttribute('data-tv-focused', 'true');
  el.focus({ preventScroll: true });

  const inHorizontalCarousel = Boolean(el.closest('[data-tv-carousel="true"]'));
  el.scrollIntoView({
    behavior: instant ? 'auto' : 'smooth',
    block: 'nearest',
    inline: inHorizontalCarousel ? 'center' : 'nearest',
  });
}

function buildVisualRows(candidates: HTMLElement[]): CandidateBox[][] {
  const scrollY = window.scrollY;
  const boxes: CandidateBox[] = candidates.map((el) => {
    const r = el.getBoundingClientRect();
    const docTop = r.top + scrollY;
    const docBottom = r.bottom + scrollY;
    return {
      el,
      left: r.left,
      right: r.right,
      centerX: r.left + r.width / 2,
      docTop,
      docBottom,
      docCenterY: (docTop + docBottom) / 2,
      height: r.height,
      carousel: el.closest('[data-tv-carousel="true"]'),
      isUtility: el.hasAttribute('data-tv-utility'),
    };
  });

  // Sort strictly top-to-bottom in document coordinates
  boxes.sort((a, b) => a.docCenterY - b.docCenterY);

  const rows: CandidateBox[][] = [];
  for (const box of boxes) {
    const lastRow = rows[rows.length - 1];
    if (!lastRow) {
      rows.push([box]);
      continue;
    }

    const anchor = lastRow[0];
    const sameCarousel = Boolean(box.carousel && anchor.carousel === box.carousel);
    const neitherInCarousel = !box.carousel && !anchor.carousel;
    const tolerance = Math.max(Math.min(box.height, anchor.height) * 0.55, 28);
    const sameVerticalBand =
      neitherInCarousel && Math.abs(box.docCenterY - anchor.docCenterY) <= tolerance;

    if (sameCarousel || sameVerticalBand) {
      lastRow.push(box);
    } else {
      rows.push([box]);
    }
  }

  for (const row of rows) {
    row.sort((a, b) => a.centerX - b.centerX);
  }

  return rows;
}

function findNextInDirection(
  current: HTMLElement,
  candidates: HTMLElement[],
  dir: Direction
): HTMLElement | null {
  const rows = buildVisualRows(candidates);
  let rowIdx = -1;
  let colIdx = -1;

  for (let r = 0; r < rows.length; r++) {
    const c = rows[r].findIndex((box) => box.el === current);
    if (c !== -1) {
      rowIdx = r;
      colIdx = c;
      break;
    }
  }

  if (rowIdx === -1) return candidates[0] || null;

  const currentRow = rows[rowIdx];

  if (dir === 'right') {
    if (colIdx + 1 < currentRow.length) {
      return currentRow[colIdx + 1].el;
    }
    return null;
  }

  if (dir === 'left') {
    if (colIdx - 1 >= 0) {
      return currentRow[colIdx - 1].el;
    }
    return null;
  }

  const pickNearestByX = (targetRow: CandidateBox[], sourceCenterX: number): HTMLElement => {
    let best = targetRow[0];
    let bestDist = Math.abs(best.centerX - sourceCenterX);
    for (let i = 1; i < targetRow.length; i += 1) {
      const dist = Math.abs(targetRow[i].centerX - sourceCenterX);
      if (dist < bestDist) {
        best = targetRow[i];
        bestDist = dist;
      }
    }
    return best.el;
  };

  if (dir === 'down') {
    let nextIdx = rowIdx + 1;
    // Skip single-button utility bands ("Browse All") when stepping row-to-row vertically
    while (
      nextIdx + 1 < rows.length &&
      rows[nextIdx].every((box) => box.isUtility)
    ) {
      nextIdx += 1;
    }
    if (nextIdx < rows.length) {
      return pickNearestByX(rows[nextIdx], currentRow[colIdx].centerX);
    }
    return null;
  }

  if (dir === 'up') {
    let prevIdx = rowIdx - 1;
    while (
      prevIdx - 1 >= 0 &&
      rows[prevIdx].every((box) => box.isUtility)
    ) {
      prevIdx -= 1;
    }
    if (prevIdx >= 0) {
      return pickNearestByX(rows[prevIdx], currentRow[colIdx].centerX);
    }
    return null;
  }

  return null;
}

function resolveCurrentFocused(candidates: HTMLElement[]): HTMLElement | null {
  const active = document.activeElement as HTMLElement | null;
  if (active && candidates.includes(active)) {
    return active;
  }
  const marked = document.querySelector<HTMLElement>('.tv-focusable[data-tv-focused="true"]');
  if (marked && candidates.includes(marked)) {
    return marked;
  }
  return null;
}

export function moveSpatialFocus(
  dir: Direction,
  scopeSelector?: string,
  instant = false
): boolean {
  const container: HTMLElement =
    (scopeSelector ? document.querySelector<HTMLElement>(scopeSelector) : null) ||
    document.body;
  const candidates = getFocusableElements(container);
  if (candidates.length === 0) return false;

  const current = resolveCurrentFocused(candidates);
  if (!current) {
    const firstContentCard =
      candidates.find((el) => Boolean(el.closest('[data-tv-carousel="true"]'))) ||
      candidates.find((el) => !el.classList.contains('tv-nav-item')) ||
      candidates[0];
    const initialTarget = dir === 'up' ? candidates[0] : firstContentCard;
    applyTvFocus(initialTarget, instant);
    return true;
  }

  const next = findNextInDirection(current, candidates, dir);
  if (next) {
    applyTvFocus(next, instant);
    return true;
  }

  applyTvFocus(current, instant);
  return false;
}

export function triggerTvSelect(scopeSelector?: string): void {
  const container: HTMLElement =
    (scopeSelector ? document.querySelector<HTMLElement>(scopeSelector) : null) ||
    document.body;
  const candidates = getFocusableElements(container);
  if (candidates.length === 0) return;

  const current = resolveCurrentFocused(candidates);
  if (current) {
    current.click();
  } else {
    const firstContentCard =
      candidates.find((el) => Boolean(el.closest('[data-tv-carousel="true"]'))) ||
      candidates[0];
    applyTvFocus(firstContentCard);
  }
}

interface UseTvNavigationOptions {
  hasModalOpen: boolean;
  onBack: () => void;
  onQuickSearch: () => void;
  onPopupBlocked: () => void;
}

export function useTvNavigation({
  hasModalOpen,
  onBack,
  onQuickSearch,
  onPopupBlocked,
}: UseTvNavigationOptions): void {
  // Enable low-GPU mode from saved preference or automatically on Android TV / WebView devices
  useEffect(() => {
    try {
      const saved = localStorage.getItem('comitv_low_gpu_v1');
      if (saved === 'true') {
        document.documentElement.classList.add('tv-low-gpu');
        return;
      }
      if (saved === 'false') {
        document.documentElement.classList.remove('tv-low-gpu');
        return;
      }
    } catch {
      // Ignore storage errors
    }
    const ua = navigator.userAgent || '';
    if (/Android\s*TV|AFT|BRAVIA|SMART-TV|\bwv\b/i.test(ua)) {
      document.documentElement.classList.add('tv-low-gpu');
    }
  }, []);
  // Client-side popup & redirect blocker guard
  useEffect(() => {
    const originalOpen = window.open;
    window.open = (() => {
      onPopupBlocked();
      return null;
    }) as typeof window.open;

    return () => {
      window.open = originalOpen;
    };
  }, [onPopupBlocked]);

  // Keep TV focus marker synced when user navigates or opens modals
  useEffect(() => {
    const handleFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.classList?.contains('tv-focusable')) {
        clearTvFocusMarker();
        target.setAttribute('data-tv-focused', 'true');
      }
    };

    document.addEventListener('focusin', handleFocusIn);
    return () => document.removeEventListener('focusin', handleFocusIn);
  }, []);

  // Global D-pad / keyboard remote handler (capture phase so nothing swallows Arrow keys)
  useEffect(() => {
    const REPEAT_THROTTLE_MS = 110;
    let lastRepeatAt = 0;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

      if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') {
        e.preventDefault();
        onBack();
        return;
      }

      if (isTyping) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          (target as HTMLElement).blur();
          moveSpatialFocus('down', hasModalOpen ? '[data-tv-modal="true"]' : undefined);
        }
        return;
      }

      if (e.key === '/') {
        e.preventDefault();
        onQuickSearch();
        return;
      }

      if (e.key === 'Backspace') {
        e.preventDefault();
        onBack();
        return;
      }

      const dirMap: Record<string, Direction> = {
        ArrowUp: 'up',
        ArrowDown: 'down',
        ArrowLeft: 'left',
        ArrowRight: 'right',
      };

      const dir = dirMap[e.key];
      if (dir) {
        e.preventDefault();
        if (e.repeat) {
          const now = Date.now();
          if (now - lastRepeatAt < REPEAT_THROTTLE_MS) {
            return;
          }
          lastRepeatAt = now;
        }
        moveSpatialFocus(
          dir,
          hasModalOpen ? '[data-tv-modal="true"]' : undefined,
          e.repeat
        );
      }
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [hasModalOpen, onBack, onQuickSearch]);
}
