// story: C11-03, C11-04 · rule 14 (WCAG 2.2 AA) · A structural accessibility check for DOM tests. The
// repo has no axe-core (a new dependency needs approval, OQ-101), so this checks what can be checked
// without layout: one h1 and no skipped heading level (1.3.1, 2.4.6), every button and link has a
// name (4.1.2, 2.4.4), decorative icons are hidden (1.1.1), description lists hold term-detail pairs
// (1.3.1), no positive tabindex (2.4.3), and ids are unique (4.1.1).
import { getRoles } from '@testing-library/react';

/** The accessible name as far as these screens use it: aria-label, aria-labelledby, or the text. */
function nameOf(el: HTMLElement): string {
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    return labelledBy
      .split(/\s+/)
      .map((id) => el.ownerDocument.getElementById(id)?.textContent ?? '')
      .join(' ');
  }
  return el.getAttribute('aria-label') ?? el.textContent ?? '';
}

export function a11yProblems(container: HTMLElement): string[] {
  const problems: string[] = [];
  const levels = [...container.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) =>
    Number(h.tagName[1]),
  );
  if (levels.filter((l) => l === 1).length > 1) problems.push('more than one h1');
  levels.forEach((l, i) => {
    const before = i === 0 ? 0 : (levels[i - 1] ?? 0);
    if (l > before + 1 && before !== 0)
      problems.push(`heading h${l} skips a level after h${before}`);
  });
  const roles = getRoles(container);
  for (const role of ['button', 'link'] as const) {
    for (const el of roles[role] ?? []) {
      if (!nameOf(el).trim()) problems.push(`${role} without a name: ${el.outerHTML}`);
    }
  }
  for (const svg of container.querySelectorAll('svg')) {
    if (svg.getAttribute('aria-hidden') !== 'true' && !svg.getAttribute('aria-label')) {
      problems.push('svg icon neither hidden nor labelled');
    }
  }
  for (const dl of container.querySelectorAll('dl')) {
    const items = [...dl.querySelectorAll(':scope > div > *, :scope > dt, :scope > dd')];
    const dts = items.filter((e) => e.tagName === 'DT').length;
    const dds = items.filter((e) => e.tagName === 'DD').length;
    if (dts === 0 || dts !== dds) problems.push('description list without matching dt/dd pairs');
  }
  for (const el of container.querySelectorAll('[tabindex]')) {
    if (Number(el.getAttribute('tabindex')) > 0) problems.push('positive tabindex');
  }
  const ids = [...container.querySelectorAll('[id]')].map((e) => e.id);
  if (new Set(ids).size !== ids.length) problems.push('duplicate id');
  return problems;
}
