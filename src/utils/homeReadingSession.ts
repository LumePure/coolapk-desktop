/** 首页只保存用于渲染的有限实体和分页状态，不保存请求或账号凭据。 */
export const HOME_READING_TTL = 7 * 24 * 60 * 60 * 1000;
export const HOME_READING_MAX_ITEMS = 120;
const PREFIX = 'coolapk-home-reading-v1:';
const MAX_PANELS = 8;
const MAX_SCOPES = 4;
const MAX_CHARS = 500_000;
type Entity = Record<string, any>;
type Cursor = { firstItem: string; lastItem: string; pageContext: string };
export interface HomePanelSession {
  tabKey: string;
  page: number;
  noMore: boolean;
  feeds: Entity[];
  pageEntities: Entity[];
  headlineDiscoveryItems: Entity[];
  headlineUserItems: Entity[];
  headlineQuickLinks: Entity[];
  headlineNestedSubChannels: Array<{ key: string; title: string; url: string }>;
  selectedFollowSubChannelKey: string;
  selectedHeadlineSubChannelUrl: string;
  selectedHeadlineNestedSubChannelUrl: string;
  headlineResolvedUrl: string;
  activeHotRank: 'week' | 'month' | 'favorite' | 'index' | 'picture';
  headlineCursor: Cursor;
  feedCursor: Cursor;
  pageEntityCursor: Cursor;
  /** 有尾部未保存时不能跳过它直接沿服务端旧游标翻页。 */
  limited: boolean;
}
interface HomeReadingSession { version: 1; updatedAt: number; activeTab: string; panels: Record<string, HomePanelSession> }

export function getHomeReadingScope(auth: { initialized?: boolean; isLoggedIn: boolean; user: { uid: string | number } | null }): string | null {
  if (!auth.initialized) return null;
  if (!auth.isLoggedIn) return 'guest';
  return auth.user?.uid ? `user:${auth.user.uid}` : null;
}
const text = (value: unknown, max = 2048) => typeof value === 'string' ? value.slice(0, max) : '';
function cursor(value: any): Cursor {
  return { firstItem: text(value?.firstItem), lastItem: text(value?.lastItem), pageContext: text(value?.pageContext, 16000) };
}
const privateField = /cookie|token|authorization|password|credential|secret|^(raw|response|request|headers|__proto__|constructor|prototype)$/i;
function boundedValue(value: unknown, depth = 0): any {
  if (typeof value === 'string') return value.slice(0, 16000);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  if (!value || typeof value !== 'object' || depth >= 6) return undefined;
  if (Array.isArray(value)) return value.slice(0, 60).map(item => boundedValue(item, depth + 1));
  const result: Entity = {};
  for (const [key, child] of Object.entries(value).slice(0, 100)) {
    if (privateField.test(key)) continue;
    const safe = boundedValue(child, depth + 1);
    if (safe !== undefined) result[key] = safe;
  }
  return result;
}
function normalizePanel(value: any, anchorId?: string): HomePanelSession | null {
  if (!value || typeof value !== 'object' || !text(value.tabKey) || !Number.isSafeInteger(value.page) || value.page < 1 || value.page > 100000) return null;
  let limited = value.limited === true;
  const list = (name: string, max = HOME_READING_MAX_ITEMS): Entity[] => {
    const source: Entity[] = Array.isArray(value[name]) ? value[name].filter((item: any) => item && typeof item === 'object' && !Array.isArray(item)) : [];
    const anchor = anchorId ? source.findIndex(item => [item.id, item.entityId, item.entity_id, item.uid].some(id => id !== undefined && String(id) === anchorId)) : -1;
    const start = source.length > max ? Math.max(0, Math.min(source.length - max, (anchor < 0 ? source.length - max : anchor - 30))) : 0;
    if (max === HOME_READING_MAX_ITEMS && start + max < source.length) limited = true;
    return source.slice(start, start + max).map(item => boundedValue(item));
  };
  const feeds = list('feeds'), pageEntities = list('pageEntities'), headlineDiscoveryItems = list('headlineDiscoveryItems'), headlineUserItems = list('headlineUserItems');
  return {
    tabKey: text(value.tabKey), page: value.page, noMore: value.noMore === true || limited, limited,
    feeds, pageEntities, headlineDiscoveryItems, headlineUserItems,
    headlineQuickLinks: list('headlineQuickLinks', 40),
    headlineNestedSubChannels: list('headlineNestedSubChannels', 40).map(item => ({ key: text(item.key), title: text(item.title), url: text(item.url) })),
    selectedFollowSubChannelKey: text(value.selectedFollowSubChannelKey), selectedHeadlineSubChannelUrl: text(value.selectedHeadlineSubChannelUrl),
    selectedHeadlineNestedSubChannelUrl: text(value.selectedHeadlineNestedSubChannelUrl), headlineResolvedUrl: text(value.headlineResolvedUrl),
    activeHotRank: ['week', 'month', 'favorite', 'index', 'picture'].includes(value.activeHotRank) ? value.activeHotRank : 'week',
    headlineCursor: cursor(value.headlineCursor), feedCursor: cursor(value.feedCursor), pageEntityCursor: cursor(value.pageEntityCursor),
  };
}
export function loadHomeReadingSession(scope: string | null, now = Date.now()): HomeReadingSession | null {
  if (!scope) return null;
  try {
    const raw = localStorage.getItem(PREFIX + encodeURIComponent(scope));
    if (!raw || raw.length > MAX_CHARS) return null;
    const value = JSON.parse(raw);
    if (value.version !== 1 || !Number.isFinite(value.updatedAt) || now - value.updatedAt > HOME_READING_TTL || value.updatedAt > now + 60000 || !value.panels || typeof value.panels !== 'object') return null;
    const panels: Record<string, HomePanelSession> = Object.create(null);
    for (const [key, item] of Object.entries(value.panels).slice(-MAX_PANELS)) {
      const panel = normalizePanel(item);
      if (panel && panel.tabKey === key) panels[key] = panel;
    }
    return { version: 1, updatedAt: value.updatedAt, activeTab: text(value.activeTab), panels };
  } catch { return null; }
}
function write(scope: string | null, mutate: (session: HomeReadingSession) => void, now: number) {
  if (!scope) return;
  try {
    const session = loadHomeReadingSession(scope, now) || { version: 1 as const, updatedAt: now, activeTab: '', panels: Object.create(null) };
    mutate(session); session.updatedAt = now;
    const keys = Object.keys(session.panels);
    while (keys.length > MAX_PANELS) delete session.panels[keys.shift()!];
    let serialized = JSON.stringify(session);
    while (serialized.length > MAX_CHARS && keys.length > 1) { delete session.panels[keys.shift()!]; serialized = JSON.stringify(session); }
    // 超大单页回退正常首屏，不能留下更早的旧快照或截断正文后声称完整续读。
    if (serialized.length > MAX_CHARS) { session.panels = Object.create(null); serialized = JSON.stringify(session); }
    const key = PREFIX + encodeURIComponent(scope);
    const others = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter(item => item.startsWith(PREFIX) && item !== key);
    others.sort((a, b) => {
      try { return JSON.parse(localStorage.getItem(a)!).updatedAt - JSON.parse(localStorage.getItem(b)!).updatedAt; } catch { return 0; }
    });
    while (others.length >= MAX_SCOPES) localStorage.removeItem(others.shift()!);
    localStorage.setItem(key, serialized);
  } catch { /* 隐私模式或存储已满不阻止正常浏览。 */ }
}
export function saveHomeActiveTab(scope: string | null, tabKey: string, now = Date.now()) {
  if (tabKey) write(scope, session => { session.activeTab = text(tabKey); }, now);
}
export function saveHomePanelSession(scope: string | null, panel: HomePanelSession, anchorId?: string, now = Date.now()) {
  const normalized = normalizePanel(panel, anchorId);
  if (normalized) write(scope, session => { delete session.panels[normalized.tabKey]; session.panels[normalized.tabKey] = normalized; }, now);
}
export function clearHomePanelSession(scope: string | null, tabKey: string) {
  write(scope, session => { delete session.panels[tabKey]; }, Date.now());
}
