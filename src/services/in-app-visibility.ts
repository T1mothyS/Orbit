type Box = Pick<DOMRectReadOnly, 'top' | 'height' | 'width'>;

// A long card cannot fit halfway into the chat window in a single frame.
// Count only measured sections, never the distance between scroll positions.
// Keep the widest measured clip for each vertical strip. This is exact for
// nested widths and conservative if a strip is panned from side to side.
export function visibleSections() {
  let width = 0, height = 0;
  type Band = { end: number; width: number };
  let bands: Band[] = [];
  return (card: Box, clip: Box) => {
    if (card.width !== width || card.height !== height) {
      width = card.width;
      height = card.height;
      bands = [{ end: height, width: 0 }];
    }
    const top = Math.max(0, clip.top - card.top);
    const bottom = Math.min(height, clip.top + clip.height - card.top);
    if (bottom <= top || clip.width <= 0 || !height || !width) return false;
    const next: Band[] = [];
    let start = 0, area = 0;
    function append(end: number, seen: number) {
      if (end <= start) return;
      area += (end - start) * seen;
      const last = next.at(-1);
      if (last?.width === seen) last.end = end;
      else next.push({ end, width: seen });
      start = end;
    }
    for (const band of bands) {
      append(Math.min(band.end, top), band.width);
      append(Math.min(band.end, bottom), Math.max(band.width, Math.min(width, clip.width)));
      append(band.end, band.width);
    }
    bands = next;
    return area >= width * height / 2;
  };
}

export function watchCardDisplay(card: Element, active: () => boolean, display: () => void) {
  const viewport = card.closest('[data-orbit-messages]');
  const covered = visibleSections();
  let stopped = false;
  const observer = new IntersectionObserver(entries => {
    const entry = entries.at(-1);
    if (stopped || !entry || !active()) return;
    const clip = entry.intersectionRect;
    if (entry.isIntersecting && entry.intersectionRatio >= 0.5 && clip.width > 0 && clip.height > 0) {
      stop();
      display();
      return;
    }
    const box = entry.boundingClientRect;
    const capacity = Math.min(viewport?.clientHeight ?? window.innerHeight, window.innerHeight);
    const long = entry.isIntersecting && capacity > 0 && box.height > 2 * capacity;
    if (long && covered(box, clip)) {
      stop();
      display();
    } else if (long) {
      // A scroll can expose new content without crossing a ratio threshold.
      viewport?.addEventListener('scroll', refresh, { passive: true });
    } else {
      viewport?.removeEventListener('scroll', refresh);
    }
  }, { threshold: [0, 0.5] });

  function refresh() {
    observer.disconnect();
    if (!stopped && active()) observer.observe(card);
  }
  function stop() {
    stopped = true;
    observer.disconnect();
    viewport?.removeEventListener('scroll', refresh);
    document.removeEventListener('visibilitychange', refresh);
    window.removeEventListener('resize', refresh);
  }
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('resize', refresh);
  refresh();
  return stop;
}
