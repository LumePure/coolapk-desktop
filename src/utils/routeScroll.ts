import { nextTick } from 'vue';

type ReadingAnchor = { kind: 'comment' | 'feed' | 'text' | 'image' | 'fragment'; value: string; index: number; offset: number };
type ScrollPosition = { key: string; top: number; left: number; ratio: number; anchor?: ReadingAnchor };
const STORAGE_PREFIX = 'coolapk_reading_positions_v1:';
const SCROLL_SELECTOR = '[data-route-scroll], .custom-scrollbar';
const BODY_BLOCK_SELECTOR = '.feed-body p, .feed-body li, .feed-body blockquote, .feed-body pre, .feed-body h1, .feed-body h2, .feed-body h3, .feed-body div, .feed-body img';
const positions = new Map<string, ScrollPosition[]>();
let account: string | null = null;
let cancelRestore: (() => void) | undefined;
let restoringRoute = '';
let savingEnabled = true;

export function setRouteScrollSavingEnabled(enabled: boolean): void { savingEnabled = enabled; }

function storageKey() { return `${STORAGE_PREFIX}${encodeURIComponent(account || 'guest')}`; }
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 100_000_000; }
function textOf(element: Element) { return (element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160); }
function imageSource(element: Element) { return element.getAttribute('data-context-image-url') || element.getAttribute('data-original-url') || element.getAttribute('src') || ''; }

/** Change only after authentication has resolved. Nothing is written to guest during startup. */
export function setRouteScrollAccount(uid: string): void {
  cancelRestore?.();
  account = uid || 'guest';
  positions.clear();
  try {
    const raw = localStorage.getItem(storageKey());
    if (!raw || raw.length > 1_000_000) return;
    const parsed = JSON.parse(raw);
    if (parsed?.version !== 1 || !Array.isArray(parsed.routes)) return;
    for (const entry of parsed.routes.slice(-100)) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !entry[0].startsWith('/') || entry[0].length > 4096 || !Array.isArray(entry[1])) continue;
      const valid: ScrollPosition[] = [];
      for (const value of entry[1].slice(0, 12)) {
        if (!value || typeof value.key !== 'string' || value.key.length > 1024 || !finite(value.top) || !finite(value.left) || !finite(value.ratio)) continue;
        const item: ScrollPosition = { key: value.key, top: Math.max(0, value.top), left: Math.max(0, value.left), ratio: Math.max(0, Math.min(1, value.ratio)) };
        const anchor = value.anchor;
        if (anchor && ['comment', 'feed', 'text', 'image', 'fragment'].includes(anchor.kind) && typeof anchor.value === 'string' && anchor.value.length <= 2048 && finite(anchor.offset) && Number.isInteger(anchor.index) && anchor.index >= 0 && anchor.index <= 10_000_000) item.anchor = { kind: anchor.kind, value: anchor.value, index: anchor.index, offset: anchor.offset };
        valid.push(item);
      }
      if (valid.length) positions.set(entry[0], valid);
    }
  } catch { /* Damaged or unavailable local storage must not prevent navigation. */ }
}

function persist() {
  if (account === null) return;
  try { localStorage.setItem(storageKey(), JSON.stringify({ version: 1, routes: [...positions.entries()].slice(-100) })); }
  catch { /* In-memory restoration remains usable when storage is full. */ }
}

function getScrollContainers(): HTMLElement[] {
  const root = document.querySelector<HTMLElement>('.app-main-content');
  if (!root) return [];
  // Use explicit markers rather than computed style scans over long feed trees.
  const candidates = [root, ...Array.from(root.children).filter((element): element is HTMLElement => element instanceof HTMLElement), ...Array.from(root.querySelectorAll<HTMLElement>(SCROLL_SELECTOR))];
  return [...new Set(candidates)].filter(element => element.hasAttribute('data-route-scroll') || element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth || element.scrollTop !== 0 || element.scrollLeft !== 0);
}

function keyedContainers() {
  return getScrollContainers().map((element, index) => ({ element, key: element.dataset.routeScrollKey || (element.classList.contains('app-main-content') ? 'main' : `auto:${element.tagName}:${index}`) }));
}

function bodyBlocks(container: HTMLElement): HTMLElement[] {
  const blocks = Array.from(container.querySelectorAll<HTMLElement>(BODY_BLOCK_SELECTOR));
  for (const body of Array.from(container.querySelectorAll<HTMLElement>('.feed-body'))) if (!body.querySelector('p,li,blockquote,pre,h1,h2,h3,div,img')) blocks.push(body);
  return blocks;
}

function captureAnchor(container: HTMLElement): ReadingAnchor | undefined {
  const viewport = container.getBoundingClientRect();
  if (viewport.height <= 0) return;
  const candidates: Array<{ element: HTMLElement; kind: ReadingAnchor['kind']; value: string; index: number }> = [];
  for (const [index, element] of Array.from(container.querySelectorAll<HTMLElement>('[data-context-comment-id]')).entries()) candidates.push({ element, kind: 'comment', value: element.dataset.contextCommentId || '', index });
  for (const [index, element] of Array.from(container.querySelectorAll<HTMLElement>('[data-context-image-url]')).entries()) candidates.push({ element, kind: 'image', value: imageSource(element), index });
  bodyBlocks(container).forEach((element, index) => candidates.push({ element, kind: element.tagName === 'IMG' ? 'image' : 'text', value: element.tagName === 'IMG' ? imageSource(element) : textOf(element), index }));
  for (const [index, element] of Array.from(container.querySelectorAll<HTMLElement>('[data-feed-id]')).entries()) candidates.push({ element, kind: 'feed', value: element.dataset.feedId || '', index });
  let best: { anchor: ReadingAnchor; distance: number } | undefined;
  for (const candidate of candidates) {
    if (!candidate.value) continue;
    const rect = candidate.element.getBoundingClientRect();
    if (rect.height <= 0 || rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
    const distance = Math.abs(rect.top - viewport.top);
    if (best && distance >= best.distance) continue;
    best = { distance, anchor: { kind: candidate.kind, value: candidate.value.slice(0, 2048), index: candidate.index, offset: rect.top - viewport.top } };
  }
  // A long v-html body often uses only text and <br>, with no paragraph elements.
  // Record the visible text fragment, so changed wrapping and image heights do not
  // turn a pixel offset from the beginning of the whole article into the only anchor.
  for (const body of Array.from(container.querySelectorAll<HTMLElement>('.feed-body'))) {
    const bodyRect = body.getBoundingClientRect();
    if (bodyRect.bottom <= viewport.top || bodyRect.top >= viewport.bottom) continue;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    let preceding = 0;
    while ((node = walker.nextNode())) {
      const length = node.textContent?.length || 0;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect?.();
      if (length && rect && rect.height > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom) {
        let low = 0;
        let high = length - 1;
        while (low < high) {
          const middle = Math.floor((low + high) / 2);
          range.setStart(node, middle);
          range.setEnd(node, middle + 1);
          if (range.getBoundingClientRect().bottom <= viewport.top) low = middle + 1;
          else high = middle;
        }
        range.setStart(node, low);
        range.setEnd(node, Math.min(length, low + 1));
        const top = range.getBoundingClientRect().top;
        const distance = Math.abs(top - viewport.top);
        const value = (body.textContent || '').slice(preceding + low, preceding + low + 100);
        if (value.trim() && (!best || distance < best.distance)) best = { distance, anchor: { kind: 'fragment', value, index: preceding + low, offset: top - viewport.top } };
      }
      preceding += length;
    }
  }
  return best?.anchor;
}

export function saveRouteScrollPosition(routeKey: string): void {
  if (!savingEnabled || !routeKey || typeof document === 'undefined' || restoringRoute === routeKey) return;
  const recorded = keyedContainers().map(({ element, key }): ScrollPosition => ({ key, top: element.scrollTop, left: element.scrollLeft, ratio: element.scrollTop / Math.max(1, element.scrollHeight - element.clientHeight), anchor: captureAnchor(element) }));
  if (!recorded.length) return;
  positions.delete(routeKey);
  positions.set(routeKey, recorded);
  while (positions.size > 100) positions.delete(positions.keys().next().value!);
  persist();
}

export function getRouteResumeReplyId(routeKey: string): string {
  return positions.get(routeKey)?.find(position => position.anchor?.kind === 'comment')?.anchor?.value || '';
}

function findAnchor(container: HTMLElement, anchor: ReadingAnchor): HTMLElement | undefined {
  if (anchor.kind === 'comment' || anchor.kind === 'feed') {
    const attribute = anchor.kind === 'comment' ? 'data-context-comment-id' : 'data-feed-id';
    return Array.from(container.querySelectorAll<HTMLElement>(`[${attribute}]`)).find(element => element.getAttribute(attribute) === anchor.value);
  }
  const blocks = bodyBlocks(container);
  if (anchor.kind === 'image') return Array.from(container.querySelectorAll<HTMLElement>('[data-context-image-url], .feed-body img')).find(element => imageSource(element) === anchor.value);
  const matches = (element: HTMLElement) => textOf(element) === anchor.value;
  return blocks.find(matches) || blocks[anchor.index];
}

function fragmentRect(container: HTMLElement, anchor: ReadingAnchor): DOMRect | undefined {
  for (const body of Array.from(container.querySelectorAll<HTMLElement>('.feed-body'))) {
    const text = body.textContent || '';
    const start = text.slice(anchor.index, anchor.index + anchor.value.length) === anchor.value ? anchor.index : text.indexOf(anchor.value);
    if (start < 0) continue;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    let preceding = 0;
    while ((node = walker.nextNode())) {
      const length = node.textContent?.length || 0;
      if (start < preceding + length) {
        const range = document.createRange();
        range.setStart(node, start - preceding);
        range.setEnd(node, Math.min(length, start - preceding + 1));
        return range.getBoundingClientRect?.();
      }
      preceding += length;
    }
  }
}

/** Cold content may arrive after routing. Retry on content/layout changes, and yield to user input. */
export async function restoreRouteScrollPosition(routeKey: string): Promise<void> {
  cancelRestore?.();
  // A notification/deep link's explicit reply target takes precedence over a saved
  // reading position for the same URL. FeedCommentSection owns that target scroll.
  const recorded = /[?&]replyId=[1-9]\d*(?:[&#]|$)/.test(routeKey) ? undefined : positions.get(routeKey);
  if (!recorded?.length) {
    document.querySelector('.app-main-content')?.dispatchEvent(new CustomEvent('reading-scroll-restored', { bubbles: true }));
    return;
  }
  restoringRoute = routeKey;
  const deadline = Date.now() + 8000;
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let observer: MutationObserver | undefined;
  let resizeObserver: ResizeObserver | undefined;
  const root = document.querySelector<HTMLElement>('.app-main-content');
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    observer?.disconnect();
    resizeObserver?.disconnect();
    document.removeEventListener('wheel', cancel, true);
    document.removeEventListener('touchstart', cancel, true);
    document.removeEventListener('pointerdown', cancel, true);
    document.removeEventListener('keydown', onKey, true);
    root?.removeEventListener('reading-content-ready', retry);
    root?.removeEventListener('load', retry, true);
    root?.querySelectorAll<HTMLElement>('[data-route-scroll-restoring]').forEach(element => delete element.dataset.routeScrollRestoring);
    root?.dispatchEvent(new CustomEvent('reading-scroll-restored', { bubbles: true }));
    if (restoringRoute === routeKey) restoringRoute = '';
    cancelRestore = undefined;
  };
  const cancel = () => finish();
  const onKey = (event: KeyboardEvent) => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) finish(); };
  let lastSignature = '';
  let stableSince = 0;
  const retry = () => {
    if (done) return;
    clearTimeout(timer);
    let ready = true;
    const containers = keyedContainers();
    const signature: string[] = [];
    for (const saved of recorded) {
      const element = containers.find(item => item.key === saved.key)?.element;
      if (!element || element.dataset.readingRestoring === 'true') { ready = false; continue; }
      if (element.dataset.routeScrollRestoring !== 'true') element.dataset.routeScrollRestoring = 'true';
      signature.push(`${saved.key}:${element.scrollHeight}:${element.clientHeight}`);
      const target = saved.anchor && (saved.anchor.kind === 'fragment' ? fragmentRect(element, saved.anchor) : findAnchor(element, saved.anchor)?.getBoundingClientRect());
      if (target && target.height > 0) {
        element.scrollTop += target.top - element.getBoundingClientRect().top - saved.anchor!.offset;
      } else {
        const extent = Math.max(0, element.scrollHeight - element.clientHeight);
        element.scrollTop = saved.anchor ? saved.ratio * extent : Math.min(saved.top, extent);
        if (saved.anchor || extent < saved.top) ready = false;
      }
      element.scrollLeft = saved.left;
      const viewportBottom = element.getBoundingClientRect().bottom;
      if (Array.from(element.querySelectorAll<HTMLImageElement>('img')).some(image => !image.complete && image.getBoundingClientRect().top <= viewportBottom)) ready = false;
    }
    const nextSignature = signature.join('|');
    if (nextSignature !== lastSignature) { lastSignature = nextSignature; stableSince = Date.now(); }
    if (Date.now() >= deadline || (ready && Date.now() - stableSince >= 500)) { finish(); return; }
    timer = setTimeout(retry, 100);
  };
  cancelRestore = finish;
  document.addEventListener('wheel', cancel, { capture: true, passive: true });
  document.addEventListener('touchstart', cancel, { capture: true, passive: true });
  document.addEventListener('pointerdown', cancel, { capture: true, passive: true });
  document.addEventListener('keydown', onKey, true);
  root?.addEventListener('reading-content-ready', retry);
  root?.addEventListener('load', retry, true);
  await nextTick();
  if (done) return;
  if (root) {
    observer = new MutationObserver(retry);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    if (typeof ResizeObserver !== 'undefined') { resizeObserver = new ResizeObserver(retry); resizeObserver.observe(root); }
  }
  retry();
}

/** Save while reading and when WebView is backgrounded, rather than depending on clean exit. */
export function setupRouteScrollPersistence(getRouteKey: () => string): () => void {
  let pending: ReturnType<typeof setTimeout> | undefined;
  const save = () => { clearTimeout(pending); pending = undefined; if (account !== null) saveRouteScrollPosition(getRouteKey()); };
  const onScroll = () => { if (!pending) pending = setTimeout(save, 500); };
  const onHidden = () => { if (document.visibilityState === 'hidden') save(); };
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  document.addEventListener('visibilitychange', onHidden);
  window.addEventListener('pagehide', save);
  return () => {
    save();
    cancelRestore?.();
    document.removeEventListener('scroll', onScroll, true);
    document.removeEventListener('visibilitychange', onHidden);
    window.removeEventListener('pagehide', save);
  };
}
