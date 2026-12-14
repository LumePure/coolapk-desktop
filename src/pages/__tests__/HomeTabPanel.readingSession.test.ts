import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { defineComponent, ref, watch } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import HomeTabPanel from '../HomeTabPanel.vue';
import { useAuthStore } from '../../stores/auth';
import { loadHomeReadingSession } from '../../utils/homeReadingSession';
const api = vi.hoisted(() => ({ getIndexV8EntitiesPaged: vi.fn(), getDiscoveryPageData: vi.fn(), getRankFeeds: vi.fn(), getBoardFeeds: vi.fn(), getHotSearches: vi.fn().mockResolvedValue({ data: [] }) }));
vi.mock('../../api/coolapk', () => ({ CoolapkTauriAPI: api }));
const headline = { title: '头条', page_name: 'V9_HOME_TAB_HEADLINE', url: '/main/headline' };
const video = { title: '视频', page_name: 'V9_HOME_TAB_VIDEO', url: 'V9_HOME_TAB_VIDEO' };
const feed = (id: string) => ({ id, entityId: id, entityType: 'feed', message: `动态 ${id}`, uid: '123', username: '酷友' });
async function render(tab = headline, initialized = true) {
  const pinia = createPinia();
  const auth = useAuthStore(pinia); (auth as any).initialized = initialized;
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] });
  await router.push('/');
  const wrapper = mount(HomeTabPanel, { props: { embedded: true, selected: true, tabKey: tab.page_name, tabs: [tab] }, global: { plugins: [router, pinia], stubs: { FeedCard: { props: ['feed'], template: '<article :data-feed-id="feed.id">{{ feed.message }}</article>' }, AppImage: true } } });
  await flushPromises();
  return { wrapper, auth };
}
describe('首页跨重启还原内容与游标', () => {
  beforeEach(() => { localStorage.clear(); api.getIndexV8EntitiesPaged.mockReset(); api.getDiscoveryPageData.mockReset(); api.getRankFeeds.mockReset(); api.getBoardFeeds.mockReset(); });
  it('恢复真实列表后跳过重抓第一页，下一次请求沿头条末条游标继续', async () => {
    api.getIndexV8EntitiesPaged.mockResolvedValueOnce({ data: [feed('100'), feed('90')] }).mockResolvedValueOnce({ data: [feed('80'), feed('70')] }).mockResolvedValueOnce({ data: [feed('60')] });
    const first = await render();
    await first.wrapper.get('.feed-scroll-container').trigger('scroll'); await flushPromises(); first.wrapper.unmount();
    const second = await render();
    expect(api.getIndexV8EntitiesPaged).toHaveBeenCalledTimes(2);
    expect(second.wrapper.text()).toContain('动态 100'); expect(second.wrapper.text()).toContain('动态 70');
    second.wrapper.get('.feed-scroll-container').element.dispatchEvent(new Event('reading-scroll-restored'));
    await second.wrapper.get('.feed-scroll-container').trigger('scroll'); await flushPromises();
    expect(api.getIndexV8EntitiesPaged).toHaveBeenLastCalledWith({ page: 3, firstItem: '', lastItem: '70' });
    second.wrapper.unmount();
  });
  it('显式刷新清除旧快照，失败后重启正常请求首屏', async () => {
    api.getIndexV8EntitiesPaged.mockResolvedValueOnce({ data: [feed('100')] }).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: [feed('200')] });
    const first = await render(); window.dispatchEvent(new Event('refresh-feeds')); await flushPromises(); first.wrapper.unmount();
    const second = await render();
    expect(api.getIndexV8EntitiesPaged).toHaveBeenCalledTimes(3);
    expect(second.wrapper.text()).toContain('动态 200'); expect(second.wrapper.text()).not.toContain('动态 100'); second.wrapper.unmount();
  });
  it('未初始化照常加载，晚到认证恢复已有快照并丢弃上一个账号的异步响应', async () => {
    api.getIndexV8EntitiesPaged.mockResolvedValueOnce({ data: [feed('saved')] });
    const first = await render(); first.wrapper.unmount();
    let resolveOld!: (value: unknown) => void;
    api.getIndexV8EntitiesPaged.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    const second = await render(headline, false);
    expect(api.getIndexV8EntitiesPaged).toHaveBeenCalledTimes(2);
    (second.auth as any).initialized = true; await flushPromises();
    expect(second.wrapper.text()).toContain('动态 saved');
    resolveOld({ data: [feed('stale')] }); await flushPromises();
    expect(second.wrapper.text()).not.toContain('动态 stale');
    api.getIndexV8EntitiesPaged.mockResolvedValueOnce({ data: [feed('private')] });
    second.auth.user = { uid: '456', username: '另一个账号', userAvatar: '' }; second.auth.isLoggedIn = true; await flushPromises();
    expect(second.wrapper.text()).toContain('动态 private'); expect(second.wrapper.text()).not.toContain('动态 saved'); second.wrapper.unmount();
  });
  it('账号同步 watcher 先重建父级 KeepAlive 时，旧面板卸载仍只保存到原账号', async () => {
    const pinia = createPinia();
    const auth = useAuthStore(pinia);
    auth.initialized = true; auth.user = { uid: 'A', username: '账号 A', userAvatar: '' }; auth.isLoggedIn = true;
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] });
    await router.push('/');
    const Parent = defineComponent({
      components: { HomeTabPanel },
      setup() {
        const epoch = ref(0);
        // 与 App/useReadingSession 一样先同步触发父级 keyed 重建，子面板 pre watcher 来不及执行。
        watch(() => auth.user?.uid, () => { epoch.value += 1; }, { flush: 'sync' });
        return { epoch, tab: headline };
      },
      template: '<KeepAlive :key="epoch"><HomeTabPanel embedded selected :tab-key="tab.page_name" :tabs="[tab]" /></KeepAlive>',
    });
    api.getIndexV8EntitiesPaged.mockResolvedValueOnce({ data: [feed('account-A')] }).mockResolvedValueOnce({ data: [feed('account-B')] });
    const wrapper = mount(Parent, { global: { plugins: [router, pinia], stubs: { FeedCard: { props: ['feed'], template: '<article :data-feed-id="feed.id">{{ feed.message }}</article>' }, AppImage: true } } });
    try {
      await flushPromises();
      expect(wrapper.text()).toContain('动态 account-A');
      auth.user = { uid: 'B', username: '账号 B', userAvatar: '' };
      await flushPromises();
      expect(wrapper.text()).toContain('动态 account-B');
      expect(wrapper.text()).not.toContain('动态 account-A');
      expect(api.getIndexV8EntitiesPaged).toHaveBeenCalledTimes(2);
      expect(loadHomeReadingSession('user:A')?.panels[headline.page_name]?.feeds[0]?.id).toBe('account-A');
      expect(loadHomeReadingSession('user:B')?.panels[headline.page_name]?.feeds[0]?.id).toBe('account-B');
    } finally { wrapper.unmount(); }
  });
  it('普通游标栏目恢复 pageContext 并沿下一页继续', async () => {
    api.getDiscoveryPageData.mockResolvedValueOnce({ data: ['v1', 'v2', 'v3'].map(feed), pageContext: 'context' }).mockResolvedValueOnce({ data: [] });
    const first = await render(video); first.wrapper.unmount();
    const second = await render(video);
    expect(api.getDiscoveryPageData).toHaveBeenCalledTimes(1);
    second.wrapper.get('.feed-scroll-container').element.dispatchEvent(new Event('reading-scroll-restored'));
    await second.wrapper.get('.feed-scroll-container').trigger('scroll'); await flushPromises();
    expect(api.getDiscoveryPageData).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, lastItem: 'v3', pageContext: 'context' }));
    second.wrapper.unmount();
  });
  it('恢复月榜选择和列表，继续请求月榜下一页', async () => {
    const hot = { title: '热榜', page_name: 'V9_HOME_TAB_RANKING', url: 'V9_HOME_TAB_RANKING' };
    api.getRankFeeds.mockResolvedValue({ data: ['a', 'b', 'c'].map(feed) });
    const first = await render(hot);
    await first.wrapper.findAll('.rank-action-item')[1]!.trigger('click'); await flushPromises(); first.wrapper.unmount();
    const calls = api.getRankFeeds.mock.calls.length;
    const second = await render(hot);
    expect(second.wrapper.get('.rank-action-item.active').text()).toBe('月榜');
    expect(api.getRankFeeds).toHaveBeenCalledTimes(calls);
    second.wrapper.get('.feed-scroll-container').element.dispatchEvent(new Event('reading-scroll-restored'));
    await second.wrapper.get('.feed-scroll-container').trigger('scroll'); await flushPromises();
    expect(api.getRankFeeds).toHaveBeenLastCalledWith('month', 2, false); second.wrapper.unmount();
  });
  it('恢复头条子栏目选择和数据，继续使用相同子栏目地址分页', async () => {
    const tab = { ...headline, entities: [{ title: '投票', url: '/feed/digestList?type=vote' }] };
    api.getIndexV8EntitiesPaged.mockResolvedValue({ data: [feed('headline')] });
    api.getBoardFeeds.mockResolvedValue({ data: ['a', 'b', 'c'].map(feed) });
    const first = await render(tab);
    await first.wrapper.get('.icon-btn-item').trigger('click'); await flushPromises(); first.wrapper.unmount();
    const second = await render(tab);
    expect(second.wrapper.get('.icon-btn-item.selected').text()).toBe('投票');
    expect(api.getBoardFeeds).toHaveBeenCalledTimes(1);
    expect(second.wrapper.get('.feed-scroll-container').attributes('data-route-scroll-key')).toContain('/feed/digestList?type=vote');
    second.wrapper.get('.feed-scroll-container').element.dispatchEvent(new Event('reading-scroll-restored'));
    await second.wrapper.get('.feed-scroll-container').trigger('scroll'); await flushPromises();
    expect(api.getBoardFeeds).toHaveBeenLastCalledWith('/feed/digestList?type=vote', 2); second.wrapper.unmount();
  });
});
