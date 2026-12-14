import { computed, ref, watch } from 'vue';
import { defineStore } from 'pinia';
import type { Store } from '@tauri-apps/plugin-store';
import { useAuthStore } from './auth';

export interface ReadingListEntry {
  id: string;
  title: string;
  excerpt: string;
  author: string;
  avatar: string;
  cover: string;
  route: string;
  tags: string[];
  note: string;
  status: 'unread' | 'read';
  createdAt: number;
  updatedAt: number;
}

export type ReadingListPatch = Partial<Pick<ReadingListEntry, 'tags' | 'note' | 'status'>>;

const STORE_FILE = 'reading_list.json';
const BROWSER_PREFIX = 'coolapk_reading_list_v1:';
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;
const MAX_NOTE_LENGTH = 5000;
// Every account shares the same JSON file: set/save must be one indivisible operation.
let nativeWriteQueue: Promise<unknown> = Promise.resolve();
let nativeRequiresReload = false;

function enqueueNativeWrite(operation: () => Promise<void>): Promise<void> {
  const next = nativeWriteQueue.catch(() => undefined).then(operation);
  nativeWriteQueue = next.catch(() => undefined);
  return next;
}

function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/** Keep the local index small and render API content as text, never markup. */
function plainText(value: unknown, limit: number): string {
  const source = text(value).slice(0, 30_000);
  if (!source) return '';
  const document = new DOMParser().parseFromString(source, 'text/html');
  document.querySelectorAll('script, style, iframe, object').forEach(element => element.remove());
  document.querySelectorAll('br').forEach(element => element.replaceWith('\n'));
  document.querySelectorAll('p, div, li').forEach(element => element.append('\n'));
  return (document.body.textContent || '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function feedId(value: unknown): string {
  const id = text(value).trim().replace(/^feed:/, '');
  return /^[1-9]\d*$/.test(id) ? id : '';
}

function imageUrl(value: unknown): string {
  const url = text(value).trim().slice(0, 2048);
  return /^https?:\/\//i.test(url) ? url : '';
}

function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(tag => text(tag).trim().slice(0, MAX_TAG_LENGTH)).filter(Boolean))].slice(0, MAX_TAGS);
}

function normalizeEntries(value: unknown): ReadingListEntry[] {
  if (value === undefined || value === null) return [];
  if (typeof value !== 'object' || (value as any).version !== 1 || !Array.isArray((value as any).entries)) {
    throw new Error('读取稍后读失败：本地清单格式无法识别');
  }
  const seen = new Set<string>();
  return (value as any).entries.flatMap((item: any) => {
    const id = feedId(item?.id);
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const createdAt = Number(item.createdAt) || Date.now();
    return [{
      id, route: `/feed/${id}`,
      title: plainText(item.title, 160) || '未命名动态',
      excerpt: plainText(item.excerpt, 1200),
      author: plainText(item.author, 100) || '酷友',
      avatar: imageUrl(item.avatar), cover: imageUrl(item.cover),
      tags: normalizeTags(item.tags), note: text(item.note).slice(0, MAX_NOTE_LENGTH),
      status: item.status === 'read' ? 'read' as const : 'unread' as const,
      createdAt, updatedAt: Number(item.updatedAt) || createdAt,
    }];
  });
}

function fromFeed(feed: any): ReadingListEntry {
  const id = feedId(feed?.id || feed?.feedId);
  if (!id) throw new Error('未找到有效的动态编号，无法加入稍后读');
  const excerpt = plainText(feed?.message || feed?.description || feed?.message_raw_output, 1200);
  const title = plainText(feed?.title || feed?.message_title, 160) || excerpt.slice(0, 80) || '未命名动态';
  const cover = feed?.pic || feed?.picArr?.[0] || feed?.picList?.[0]?.url;
  const now = Date.now();
  return {
    id, title, excerpt, author: plainText(feed?.username || feed?.userInfo?.username, 100) || '酷友',
    avatar: imageUrl(feed?.userAvatar || feed?.userInfo?.userAvatar), cover: imageUrl(cover),
    route: `/feed/${id}`, tags: [], note: '', status: 'unread', createdAt: now, updatedAt: now,
  };
}

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export const useReadingListStore = defineStore('readingList', () => {
  const auth = useAuthStore();
  const accountScope = computed(() => auth.isLoggedIn && auth.user?.uid ? String(auth.user.uid) : 'guest');
  const entries = ref<ReadingListEntry[]>([]);
  const loading = ref(false);
  const isReady = ref(false);
  const error = ref('');
  const unreadCount = computed(() => entries.value.filter(entry => entry.status === 'unread').length);
  const snapshots = new Map<string, ReadingListEntry[]>();
  const loads = new Map<string, Promise<ReadingListEntry[]>>();
  const queues = new Map<string, Promise<unknown>>();
  let visibleScope = accountScope.value;
  let visibleLoad: Promise<void> | null = null;
  let loadVersion = 0;
  let nativeStorePromise: Promise<Store> | null = null;

  function getNativeStore(): Promise<Store> {
    if (!nativeStorePromise) {
      nativeStorePromise = import('@tauri-apps/plugin-store')
        .then(({ Store }) => Store.load(STORE_FILE, { autoSave: false }))
        .catch(reason => {
          // A failed native load must remain an error and be retried, never become an in-memory store.
          nativeStorePromise = null;
          throw reason;
        });
    }
    return nativeStorePromise;
  }

  async function readEntries(scope: string): Promise<ReadingListEntry[]> {
    const value = isTauri()
      ? await (await getNativeStore()).get<unknown>(`account:${scope}`)
      : JSON.parse(localStorage.getItem(`${BROWSER_PREFIX}${scope}`) || 'null');
    return normalizeEntries(value);
  }

  async function persistEntries(scope: string, nextEntries: ReadingListEntry[]): Promise<void> {
    const value = { version: 1, entries: nextEntries };
    if (!isTauri()) {
      localStorage.setItem(`${BROWSER_PREFIX}${scope}`, JSON.stringify(value));
      return;
    }
    await enqueueNativeWrite(async () => {
      const store = await getNativeStore();
      if (nativeRequiresReload) {
        await store.reload();
        nativeRequiresReload = false;
      }
      const key = `account:${scope}`;
      const previous = await store.get<unknown>(key);
      try {
        await store.set(key, value);
        await store.save();
      } catch (reason) {
        // Undo the plugin's in-memory mutation so another account's save cannot commit a failed edit.
        try {
          if (previous === undefined) await store.delete(key);
          else await store.set(key, previous);
        } catch {
          nativeRequiresReload = true;
        }
        throw reason;
      }
    });
  }

  function loadScope(scope: string): Promise<ReadingListEntry[]> {
    if (snapshots.has(scope)) return Promise.resolve(snapshots.get(scope)!);
    const existing = loads.get(scope);
    if (existing) return existing;
    const promise = readEntries(scope).then(value => {
      snapshots.set(scope, value);
      return value;
    }).finally(() => { loads.delete(scope); });
    loads.set(scope, promise);
    return promise;
  }

  function initialize(): Promise<void> {
    const scope = accountScope.value;
    if (visibleScope === scope && visibleLoad) return visibleLoad;
    if (visibleScope === scope && isReady.value) return Promise.resolve();
    const version = ++loadVersion;
    visibleScope = scope;
    entries.value = [];
    isReady.value = false;
    loading.value = true;
    error.value = '';
    visibleLoad = loadScope(scope).then(value => {
      if (version !== loadVersion || scope !== accountScope.value) return;
      entries.value = value;
      isReady.value = true;
    }).catch(() => {
      if (version === loadVersion && scope === accountScope.value) error.value = '读取稍后读失败，请重试；原有清单未被更改。';
    }).finally(() => {
      if (version === loadVersion) {
        loading.value = false;
        visibleLoad = null;
      }
    });
    return visibleLoad;
  }

  function mutate<T>(updater: (current: ReadingListEntry[]) => { entries: ReadingListEntry[]; result: T; changed?: boolean }): Promise<T> {
    // Capture the initiating account before any await; never apply its writes to a later account.
    const scope = accountScope.value;
    const initialization = initialize();
    const previous = queues.get(scope) || Promise.resolve();
    const operation = previous.catch(() => undefined).then(async () => {
      await initialization;
      const current = snapshots.get(scope);
      if (!current) throw new Error('读取稍后读失败，请重试后再保存');
      const update = updater(current);
      if (update.changed !== false) {
        await persistEntries(scope, update.entries);
        snapshots.set(scope, update.entries);
      }
      if (scope === accountScope.value) {
        entries.value = snapshots.get(scope)!;
        error.value = '';
      }
      return update.result;
    }).catch(reason => {
      const message = reason instanceof Error && reason.message.startsWith('读取')
        ? reason.message : '保存稍后读失败，请检查本机存储后重试；本次修改未保存。';
      if (scope === accountScope.value) error.value = message;
      throw new Error(message);
    });
    queues.set(scope, operation.catch(() => undefined));
    return operation;
  }

  function addFeed(feed: any): Promise<ReadingListEntry> {
    let entry: ReadingListEntry;
    try { entry = fromFeed(feed); }
    catch (reason) {
      error.value = reason instanceof Error ? reason.message : '无法加入稍后读';
      return Promise.reject(reason);
    }
    return mutate(current => {
      const existing = current.find(item => item.id === entry.id);
      return existing
        ? { entries: current, result: existing, changed: false }
        : { entries: [entry, ...current], result: entry };
    });
  }

  function hasFeed(id: string | number): boolean {
    return entries.value.some(entry => entry.id === String(id));
  }

  async function updateEntry(id: string | number, patch: ReadingListPatch): Promise<void> {
    await mutate(current => ({
      entries: current.map(entry => entry.id !== String(id) ? entry : {
        ...entry,
        ...(patch.tags !== undefined ? { tags: normalizeTags(patch.tags) } : {}),
        ...(patch.note !== undefined ? { note: text(patch.note).slice(0, MAX_NOTE_LENGTH) } : {}),
        ...(patch.status === 'read' || patch.status === 'unread' ? { status: patch.status } : {}),
        updatedAt: Date.now(),
      }),
      result: undefined,
    }));
  }

  async function remove(id: string | number): Promise<void> {
    await mutate(current => ({ entries: current.filter(entry => entry.id !== String(id)), result: undefined }));
  }

  watch(accountScope, () => { void initialize(); }, { flush: 'sync' });

  return { entries, loading, isReady, error, accountScope, unreadCount, initialize, addFeed, hasFeed, updateEntry, remove };
});
