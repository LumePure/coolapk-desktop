import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { useAuthStore } from '../../stores/auth';
import { usePageTabsStore } from '../../stores/pageTabs';
import { useAppStore } from '../../stores/app';
import { useReadingSession } from '../useReadingSession';
import { getRouteResumeReplyId, saveRouteScrollPosition, setRouteScrollAccount } from '../../utils/routeScroll';

vi.mock('../../api/coolapk', () => ({ CoolapkTauriAPI: {} }));

describe('reading session lifecycle', () => {
  let wrapper: ReturnType<typeof mount> | undefined;
  beforeEach(() => { localStorage.clear(); setActivePinia(createPinia()); });
  afterEach(() => { wrapper?.unmount(); wrapper = undefined; document.body.replaceChildren(); });
  const component = defineComponent({ setup: () => useReadingSession(), template: '<main class="app-main-content"><div :data-epoch="epoch" /></main>' });

  async function start(path = '/') {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/', name: 'Home', component: { template: '<div />' } },
      { path: '/feed/:feedId', name: 'FeedDetail', component: { template: '<div />' } },
      { path: '/history', name: 'History', component: { template: '<div />' } },
    ] });
    await router.push(path);
    await router.isReady();
    const pinia = createPinia();
    setActivePinia(pinia);
    wrapper = mount(component, { attachTo: document.body, global: { plugins: [pinia, router] } });
    return { router, auth: useAuthStore(), tabs: usePageTabsStore() };
  }

  function seed() {
    const tabs = usePageTabsStore();
    tabs.initializeSession('a', { path: '/', fullPath: '/', params: {}, query: {}, name: 'Home' } as any);
    tabs.syncRoute({ path: '/feed/8', fullPath: '/feed/8', params: { feedId: '8' }, query: {}, name: 'FeedDetail' } as any);
  }

  it('does not persist startup home as guest while waiting for auth and then restores the verified account', async () => {
    seed();
    const before = localStorage.getItem('coolapk_reading_session_v1:a');
    const { router, auth, tabs } = await start();
    expect(localStorage.getItem('coolapk_reading_session_v1:a')).toBe(before);
    expect(localStorage.getItem('coolapk_reading_session_v1:guest')).toBeNull();
    auth.user = { uid: 'a', username: 'A', userAvatar: '' };
    auth.initialized = true;
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/feed/8');
    expect(tabs.activeTab.route).toBe('/feed/8');
  });

  it('prioritizes a deep link received while auth is still resolving, then switches away from old account tabs', async () => {
    seed();
    const { router, auth, tabs } = await start();
    await router.push('/feed/99');
    auth.user = { uid: 'a', username: 'A', userAvatar: '' };
    auth.initialized = true;
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/feed/99');
    useAppStore().setFeedDetailContext('99', { id: '99', privateText: '旧账号页面正文' });
    auth.user = { uid: 'b', username: 'B', userAvatar: '' };
    await flushPromises();
    expect(useAppStore().getFeedDetailContext('99')).toBeNull();
    expect(router.currentRoute.value.fullPath).toBe('/');
    expect(tabs.tabs.map(tab => tab.route)).toEqual(['/']);
    auth.user = { uid: 'a', username: 'A', userAvatar: '' };
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/feed/99');
  });

  it('blocks old account DOM from being recorded by navigation guards into the new account', async () => {
    const { router, auth } = await start('/feed/8');
    auth.user = { uid: 'a', username: 'A', userAvatar: '' };
    auth.initialized = true;
    await flushPromises();
    const page = document.createElement('section');
    page.dataset.routeScroll = '';
    page.dataset.routeScrollKey = 'private-page';
    page.innerHTML = '<div data-context-comment-id="44" />';
    Object.defineProperties(page, { clientHeight: { value: 100 }, scrollHeight: { value: 1000 } });
    page.getBoundingClientRect = () => ({ top: 0, bottom: 100, height: 100 }) as DOMRect;
    page.firstElementChild!.getBoundingClientRect = () => ({ top: 0, bottom: 50, height: 50 }) as DOMRect;
    document.querySelector('.app-main-content')!.append(page);
    router.beforeEach((_to, from) => saveRouteScrollPosition(from.fullPath));
    auth.user = { uid: 'b', username: 'B', userAvatar: '' };
    await flushPromises();
    setRouteScrollAccount('b');
    expect(getRouteResumeReplyId('/feed/8')).toBe('');
    setRouteScrollAccount('a');
    expect(getRouteResumeReplyId('/feed/8')).toBe('44');
  });
});
