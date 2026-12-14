import { beforeEach, describe, expect, it } from 'vitest';
import { clearHomePanelSession, getHomeReadingScope, loadHomeReadingSession, saveHomeActiveTab, saveHomePanelSession, HOME_READING_TTL, HOME_READING_MAX_ITEMS, type HomePanelSession } from '../homeReadingSession';

function panel(ids = ['10', '9']): HomePanelSession {
  return { tabKey: 'headline', page: 3, noMore: false, feeds: ids.map(id => ({ id, entityType: 'feed', message: `动态 ${id}` })), pageEntities: [], headlineDiscoveryItems: [], headlineUserItems: [], headlineQuickLinks: [], headlineNestedSubChannels: [], selectedFollowSubChannelKey: '', selectedHeadlineSubChannelUrl: '', selectedHeadlineNestedSubChannelUrl: '', headlineResolvedUrl: '', activeHotRank: 'week', headlineCursor: { firstItem: '10', lastItem: '9', pageContext: '' }, feedCursor: { firstItem: '', lastItem: '9', pageContext: 'next' }, pageEntityCursor: { firstItem: '', lastItem: '', pageContext: '' }, limited: false };
}

describe('首页阅读快照', () => {
  beforeEach(() => localStorage.clear());
  it('认证初始化前不读写会话，认证完成后按账号与游客隔离', () => {
    expect(getHomeReadingScope({ initialized: false, isLoggedIn: false, user: null })).toBeNull();
    expect(getHomeReadingScope({ initialized: true, isLoggedIn: false, user: null })).toBe('guest');
    expect(getHomeReadingScope({ initialized: true, isLoggedIn: true, user: { uid: 12 } })).toBe('user:12');
    saveHomeActiveTab(null, 'private');
    saveHomePanelSession(null, panel());
    expect(localStorage.length).toBe(0);
    saveHomeActiveTab('user:12', 'headline'); saveHomePanelSession('user:12', panel());
    expect(loadHomeReadingSession('guest')).toBeNull();
    expect(loadHomeReadingSession('user:13')).toBeNull();
    expect(loadHomeReadingSession('user:12')?.activeTab).toBe('headline');
    expect(loadHomeReadingSession('user:12')?.panels.headline?.feedCursor.pageContext).toBe('next');
  });
  it('显式刷新可移除当前列表快照并保留其他频道', () => {
    saveHomePanelSession('guest', panel()); saveHomePanelSession('guest', { ...panel(), tabKey: 'hot' });
    clearHomePanelSession('guest', 'headline');
    expect(loadHomeReadingSession('guest')?.panels.headline).toBeUndefined();
    expect(loadHomeReadingSession('guest')?.panels.hot).toBeDefined();
  });
  it('损坏、过期和不合法的分页数据回退到正常首屏', () => {
    saveHomePanelSession('guest', panel(), undefined, 1000);
    expect(loadHomeReadingSession('guest', 1000 + HOME_READING_TTL + 1)).toBeNull();
    saveHomePanelSession('guest', panel());
    const key = localStorage.key(0)!; localStorage.setItem(key, '{bad');
    expect(loadHomeReadingSession('guest')).toBeNull();
    saveHomePanelSession('guest', panel());
    const value = JSON.parse(localStorage.getItem(key)!); value.panels.headline.page = -1;
    localStorage.setItem(key, JSON.stringify(value));
    expect(loadHomeReadingSession('guest')?.panels.headline).toBeUndefined();
  });
  it('超过容量保留当前锚点所在连续片段，省略尾部时明确禁止沿旧游标续页', () => {
    const items = Array.from({ length: 300 }, (_, i) => String(i));
    saveHomePanelSession('guest', panel(items), '20');
    const early = loadHomeReadingSession('guest')!.panels.headline!;
    expect(early.feeds).toHaveLength(HOME_READING_MAX_ITEMS);
    expect(early.feeds.some(item => item.id === '20')).toBe(true);
    expect(early.limited).toBe(true); expect(early.noMore).toBe(true);
    saveHomePanelSession('guest', panel(items), '280');
    const tail = loadHomeReadingSession('guest')!.panels.headline!;
    expect(tail.feeds.some(item => item.id === '280')).toBe(true);
    expect(tail.feeds.at(-1)?.id).toBe('299');
    expect(tail.limited).toBe(false); expect(tail.page).toBe(3);
  });
  it('快照不保存认证字段、原始响应与无限实体，频道及账号数量有界', () => {
    for (let i = 0; i < 12; i++) saveHomePanelSession('guest', { ...panel(), tabKey: `tab${i}`, feeds: [{ id: '1', message: 'hello', cookie: 'secret', accessToken: 'secret', raw: { anything: 'secret' }, userInfo: { username: '可见作者', authorization: 'secret' } }] });
    const session = loadHomeReadingSession('guest')!;
    expect(Object.keys(session.panels).length).toBeLessThanOrEqual(8);
    expect(JSON.stringify(session)).not.toContain('secret');
    for (let i = 0; i < 10; i++) saveHomePanelSession(`user:${i}`, panel());
    expect(localStorage.length).toBeLessThanOrEqual(4);
  });
});
