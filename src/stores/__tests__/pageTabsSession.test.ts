import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { RouteLocationNormalizedLoaded } from 'vue-router';
import { usePageTabsStore } from '../pageTabs';

const route = (path: string, name = 'Home', params = {}) => ({ path, fullPath: path, name, params, query: {} }) as RouteLocationNormalizedLoaded;
const fresh = () => { setActivePinia(createPinia()); return usePageTabsStore(); };

describe('account reading sessions', () => {
  beforeEach(() => localStorage.clear());

  it('restores ordinary tabs and active route after a new store starts without startup / overwriting it', () => {
    const first = fresh();
    first.initializeSession('123', route('/'));
    first.syncRoute(route('/feed/8', 'FeedDetail', { feedId: '8' }));
    first.syncRoute(route('/history', 'History'));
    const restored = fresh();
    restored.syncRoute(route('/'));
    expect(restored.initializeSession('123', route('/'))).toBe('/history');
    expect(restored.tabs.map(tab => tab.route)).toEqual(['/', '/feed/8', '/history']);
  });

  it('gives an explicit incoming route precedence and isolates accounts, favorites and closed tabs', () => {
    const store = fresh();
    store.initializeSession('a', route('/'));
    store.syncRoute(route('/feed/8', 'FeedDetail', { feedId: '8' }));
    store.toggleFavorite('FeedDetail:8');
    store.close('FeedDetail:8');
    expect(store.switchSession('b')).toBe('/');
    expect(store.favoritePages).toEqual([]);
    expect(store.reopenClosed()).toBeNull();
    expect(store.switchSession('a')).toBe('/');
    expect(store.reopenClosed()).toBe('/feed/8');
    const restarted = fresh();
    expect(restarted.initializeSession('a', route('/feed/99', 'FeedDetail', { feedId: '99' }))).toBeNull();
    expect(restarted.activeTab.route).toBe('/feed/99');
  });

  it('drops unknown or malformed routes and tolerates damaged local storage', () => {
    localStorage.setItem('coolapk_reading_session_v1:bad', '{broken');
    const store = fresh();
    expect(store.initializeSession('bad', route('/'))).toBeNull();
    store.syncRoute(route('/removed', 'Removed'));
    store.syncRoute(route('/history', 'History'));
    const restarted = fresh();
    restarted.initializeSession('bad', route('/'), path => path === '/');
    expect(restarted.tabs.map(tab => tab.route)).toEqual(['/']);
  });
});
