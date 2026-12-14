import { afterEach, describe, expect, it, vi } from 'vitest';
import { getRouteResumeReplyId, restoreRouteScrollPosition, saveRouteScrollPosition, setRouteScrollAccount } from '../routeScroll';

describe('route scroll restoration', () => {
  afterEach(() => {
    setRouteScrollAccount('cleanup');
    localStorage.clear();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it('restores a comment by ID after replacing all DOM nodes and isolates accounts', async () => {
    const createPage = (anchorTop: number) => {
      document.body.innerHTML = '<main class="app-main-content"><section data-route-scroll data-route-scroll-key="detail"><div data-context-comment-id="44"></div></section></main>';
      const page = document.querySelector<HTMLElement>('section')!;
      Object.defineProperties(page, { clientHeight: { value: 100 }, scrollHeight: { value: 1200 } });
      page.getBoundingClientRect = () => ({ top: 0, bottom: 100, height: 100 }) as DOMRect;
      page.firstElementChild!.getBoundingClientRect = () => ({ top: anchorTop, bottom: anchorTop + 100, height: 100 }) as DOMRect;
      return page;
    };
    setRouteScrollAccount('one');
    createPage(-12).scrollTop = 300;
    saveRouteScrollPosition('/feed/8');
    setRouteScrollAccount('two');
    expect(getRouteResumeReplyId('/feed/8')).toBe('');
    setRouteScrollAccount('one');
    expect(getRouteResumeReplyId('/feed/8')).toBe('44');
    const replacement = createPage(450);
    await restoreRouteScrollPosition('/feed/8');
    expect(replacement.scrollTop).toBe(462);
  });

  it('waits for delayed content but cancels automatic restoration after user scrolling', async () => {
    setRouteScrollAccount('delayed');
    document.body.innerHTML = '<main class="app-main-content"><section data-route-scroll data-route-scroll-key="delayed"></section></main>';
    const page = document.querySelector<HTMLElement>('section')!;
    Object.defineProperties(page, { clientHeight: { configurable: true, value: 100 }, scrollHeight: { configurable: true, value: 1000 } });
    page.scrollTop = 600;
    saveRouteScrollPosition('/delay');
    page.dataset.readingRestoring = 'true';
    page.scrollTop = 0;
    await restoreRouteScrollPosition('/delay');
    document.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    page.dataset.readingRestoring = 'false';
    page.append(document.createElement('p'));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(page.scrollTop).toBe(0);
  });

  it('restores after a cold page finishes loading and announces completion even without a saved position', async () => {
    setRouteScrollAccount('cold');
    document.body.innerHTML = '<main class="app-main-content"><section data-route-scroll data-route-scroll-key="cold"></section></main>';
    const page = document.querySelector<HTMLElement>('section')!;
    Object.defineProperties(page, { clientHeight: { value: 100 }, scrollHeight: { value: 1000 } });
    page.scrollTop = 620;
    saveRouteScrollPosition('/cold');
    page.dataset.readingRestoring = 'true';
    page.scrollTop = 0;
    await restoreRouteScrollPosition('/cold');
    expect(page.scrollTop).toBe(0);
    page.dataset.readingRestoring = 'false';
    page.dispatchEvent(new CustomEvent('reading-content-ready', { bubbles: true }));
    expect(page.scrollTop).toBe(620);
    const complete = vi.fn();
    document.addEventListener('reading-scroll-restored', complete, { once: true });
    await restoreRouteScrollPosition('/never-visited');
    expect(complete).toHaveBeenCalled();
  });

  it('keeps the visible text fragment after restarting with changed wrapping and inserted introductory text', async () => {
    setRouteScrollAccount('text');
    let page: HTMLElement;
    let columns = 10;
    const text = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789这是一段不会重复的文章正文，用来验证可见文字的位置在换行变化之后依然正确。';
    const createPage = (prefix = '') => {
      document.body.innerHTML = `<main class="app-main-content"><section data-route-scroll data-route-scroll-key="article"><div class="feed-body"></div></section></main>`;
      page = document.querySelector('section')!;
      Object.defineProperties(page, { clientHeight: { value: 100 }, scrollHeight: { value: 1500 } });
      page.getBoundingClientRect = () => ({ top: 0, bottom: 100, height: 100 }) as DOMRect;
      const body = page.querySelector<HTMLElement>('.feed-body')!;
      body.textContent = prefix + text;
      body.getBoundingClientRect = () => ({ top: -page.scrollTop, bottom: 1500 - page.scrollTop, height: 1500 }) as DOMRect;
    };
    const prototype = Object.getPrototypeOf(document.createRange());
    const original = Object.getOwnPropertyDescriptor(prototype, 'getBoundingClientRect');
    Object.defineProperty(prototype, 'getBoundingClientRect', { configurable: true, value: function(this: Range) {
      const top = Math.floor(this.startOffset / columns) * 20 - page.scrollTop;
      const bottom = Math.ceil(this.endOffset / columns) * 20 - page.scrollTop;
      return { top, bottom, height: Math.max(20, bottom - top) } as DOMRect;
    } });
    try {
      createPage();
      page!.scrollTop = 70;
      saveRouteScrollPosition('/article');
      expect(JSON.parse(localStorage.getItem('coolapk_reading_positions_v1:text')!).routes[0][1][0].anchor.kind).toBe('fragment');
      setRouteScrollAccount('text');
      columns = 5;
      createPage('新增加的一段开头文字');
      await restoreRouteScrollPosition('/article');
      expect(page!.scrollTop).toBe(170);
    } finally {
      if (original) Object.defineProperty(prototype, 'getBoundingClientRect', original);
      else delete prototype.getBoundingClientRect;
    }
  });

  it('matches images by their original URL after a restart changes cached blob URLs', async () => {
    setRouteScrollAccount('images');
    const createPage = (imageTop: number, blob: string) => {
      document.body.innerHTML = `<main class="app-main-content"><section data-route-scroll data-route-scroll-key="photos"><div data-context-image-url="https://image.coolapk.com/original.jpg"><img src="${blob}" /></div></section></main>`;
      const page = document.querySelector<HTMLElement>('section')!;
      Object.defineProperties(page, { clientHeight: { value: 100 }, scrollHeight: { value: 1000 } });
      page.getBoundingClientRect = () => ({ top: 0, bottom: 100, height: 100 }) as DOMRect;
      page.firstElementChild!.getBoundingClientRect = () => ({ top: imageTop - page.scrollTop, bottom: imageTop + 300 - page.scrollTop, height: 300 }) as DOMRect;
      return page;
    };
    createPage(280, 'blob:old').scrollTop = 300;
    saveRouteScrollPosition('/photos');
    setRouteScrollAccount('images');
    const replacement = createPage(650, 'blob:new');
    await restoreRouteScrollPosition('/photos');
    expect(replacement.scrollTop).toBe(670);
  });

  it('ignores malformed persisted positions and gives an explicit reply deep link precedence', async () => {
    localStorage.setItem('coolapk_reading_positions_v1:damaged', JSON.stringify({ version: 1, routes: [null, ['/bad', [{ key: 'x', top: 'NaN', left: 0, ratio: 1 }]]] }));
    setRouteScrollAccount('damaged');
    expect(getRouteResumeReplyId('/bad')).toBe('');
    document.body.innerHTML = '<main class="app-main-content"><section data-route-scroll data-route-scroll-key="link"></section></main>';
    const page = document.querySelector<HTMLElement>('section')!;
    Object.defineProperties(page, { clientHeight: { value: 100 }, scrollHeight: { value: 1000 } });
    page.scrollTop = 500;
    saveRouteScrollPosition('/feed/1?replyId=44');
    page.scrollTop = 0;
    await restoreRouteScrollPosition('/feed/1?replyId=44');
    expect(page.scrollTop).toBe(0);
  });

  it('restores the recorded page scroll container without scanning every descendant style', async () => {
    const root = document.createElement('main');
    root.className = 'app-main-content';
    const page = document.createElement('section');
    page.className = 'page-container';
    for (let index = 0; index < 100; index += 1) page.append(document.createElement('div'));
    root.append(page);
    document.body.append(root);

    Object.defineProperties(page, {
      clientHeight: { configurable: true, value: 100 },
      scrollHeight: { configurable: true, value: 600 },
    });
    page.scrollTop = 240;

    const getComputedStyleSpy = vi.spyOn(window, 'getComputedStyle');
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    saveRouteScrollPosition('/scroll-test');
    page.scrollTop = 0;
    await restoreRouteScrollPosition('/scroll-test');

    expect(page.scrollTop).toBe(240);
    expect(getComputedStyleSpy).not.toHaveBeenCalled();
  });
});
