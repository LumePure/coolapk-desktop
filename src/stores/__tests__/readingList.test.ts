import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { useAuthStore } from '../auth';
import { useReadingListStore } from '../readingList';

const storage = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  read: vi.fn(),
  write: vi.fn(),
  save: vi.fn(),
  load: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-store', () => ({
  Store: { load: storage.load },
}));

const feed = (id: number, message = '值得保存的教程') => ({
  id, message, username: '酷友', userAvatar: 'https://avatar.coolapk.com/a.jpg',
  pic: 'https://image.coolapk.com/cover.jpg', extraPrivatePayload: 'never persist this',
});

function freshStore(uid?: string) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const auth = useAuthStore();
  if (uid) {
    auth.user = { uid, username: '测试账号', userAvatar: '' };
    auth.isLoggedIn = true;
  }
  return { store: useReadingListStore(), auth };
}

beforeEach(() => {
  storage.values.clear();
  storage.read.mockReset().mockImplementation(async (file: string, key: string) => structuredClone(storage.values.get(`${file}:${key}`)));
  storage.write.mockReset().mockImplementation(async (file: string, key: string, value: unknown) => {
    storage.values.set(`${file}:${key}`, JSON.parse(JSON.stringify(value)));
  });
  storage.save.mockReset().mockResolvedValue(undefined);
  storage.load.mockReset().mockImplementation(async (file: string) => ({
    get: (key: string) => storage.read(file, key),
    set: (key: string, value: unknown) => storage.write(file, key, value),
    delete: async (key: string) => { storage.values.delete(`${file}:${key}`); },
    save: () => storage.save(),
  }));
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
});

afterEach(() => {
  delete (window as any).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
});

describe('稍后读持久化与账号边界', () => {
  it('保存最小纯文本摘要，重建 Store 后恢复标签、备注和阅读状态', async () => {
    const { store } = freshStore('101');
    await store.addFeed({ ...feed(88), title: '<b>安装指南</b>', message: '<p>第一步 &amp; 第二步</p><script>bad()</script>' });
    await store.updateEntry('88', { tags: ['教程', ' 教程 ', '装机'], note: '周末再看', status: 'read' });
    store.$dispose();

    const restarted = freshStore('101').store;
    await restarted.initialize();
    expect(restarted.entries).toHaveLength(1);
    expect(restarted.entries[0]).toMatchObject({
      id: '88', route: '/feed/88', title: '安装指南', excerpt: '第一步 & 第二步',
      author: '酷友', tags: ['教程', '装机'], note: '周末再看', status: 'read',
    });
    expect(JSON.stringify([...storage.values.values()])).not.toContain('extraPrivatePayload');
    expect(JSON.stringify([...storage.values.values()])).not.toContain('bad()');
  });

  it('重复加入同一动态保留用户备注、标签和已读状态', async () => {
    const { store } = freshStore();
    await store.addFeed(feed(1));
    await store.updateEntry('1', { tags: ['待买'], note: '先比较价格', status: 'read' });
    await store.addFeed(feed(1, '后来变更的正文'));
    expect(store.entries).toHaveLength(1);
    expect(store.entries[0]).toMatchObject({ tags: ['待买'], note: '先比较价格', status: 'read' });
    expect(store.hasFeed(1)).toBe(true);
  });

  it('并发加入、编辑和移除不会用旧快照覆盖新内容', async () => {
    const { store } = freshStore();
    await Promise.all([store.addFeed(feed(1)), store.addFeed(feed(2)), store.addFeed(feed(3))]);
    await Promise.all([store.updateEntry('1', { note: '第一条' }), store.updateEntry('2', { tags: ['标签'] }), store.remove('3')]);
    store.$dispose();
    const restarted = freshStore().store;
    await restarted.initialize();
    expect(restarted.entries.map(entry => entry.id).sort()).toEqual(['1', '2']);
    expect(restarted.entries.find(entry => entry.id === '1')?.note).toBe('第一条');
    expect(restarted.entries.find(entry => entry.id === '2')?.tags).toEqual(['标签']);
  });

  it('登录、切号、退出后分别恢复本账号或游客清单', async () => {
    const { store, auth } = freshStore();
    await store.addFeed(feed(1));
    auth.user = { uid: '101', username: '甲', userAvatar: '' };
    auth.isLoggedIn = true;
    await store.initialize();
    expect(store.entries).toEqual([]);
    await store.addFeed(feed(2));
    auth.user = { uid: '202', username: '乙', userAvatar: '' };
    await store.initialize();
    expect(store.entries).toEqual([]);
    await store.addFeed(feed(3));
    auth.user = { uid: '101', username: '甲', userAvatar: '' };
    await store.initialize();
    expect(store.entries.map(entry => entry.id)).toEqual(['2']);
    auth.isLoggedIn = false;
    await store.initialize();
    expect(store.entries.map(entry => entry.id)).toEqual(['1']);
  });

  it('旧账号的慢读取不会覆盖切号后已经加载的新账号', async () => {
    let resolveOld!: (value: unknown) => void;
    storage.read.mockImplementation((_file: string, key: string) => key.includes('101')
      ? new Promise(resolve => { resolveOld = resolve; })
      : Promise.resolve({ version: 1, entries: [{ ...feed(2), id: '2', title: '乙的内容', excerpt: '', author: '乙', route: '/feed/2', tags: [], note: '', status: 'unread', createdAt: 1, updatedAt: 1 }] }));
    const { store, auth } = freshStore('101');
    const old = store.initialize();
    auth.user = { uid: '202', username: '乙', userAvatar: '' };
    await store.initialize();
    resolveOld({ version: 1, entries: [] });
    await old;
    await nextTick();
    expect(store.entries.map(entry => entry.id)).toEqual(['2']);
    expect(store.loading).toBe(false);
    expect(store.isReady).toBe(true);
  });

  it('切号时尚在等待保存的操作只写入发起操作的账号', async () => {
    const { store, auth } = freshStore('101');
    await store.initialize();
    let finishWrite!: () => void;
    const write = storage.write.getMockImplementation()!;
    storage.write.mockImplementationOnce(async (...args: unknown[]) => {
      await new Promise<void>(resolve => { finishWrite = resolve; });
      return write(...args);
    });
    const saving = store.addFeed(feed(1));
    await vi.waitFor(() => expect(finishWrite).toBeTypeOf('function'));
    auth.user = { uid: '202', username: '乙', userAvatar: '' };
    await store.initialize();
    finishWrite();
    await saving;
    expect(store.entries).toEqual([]);
    auth.user = { uid: '101', username: '甲', userAvatar: '' };
    await store.initialize();
    expect(store.hasFeed(1)).toBe(true);
  });

  it('持久化失败显示错误并保留原条目，下一次操作仍可成功', async () => {
    const { store } = freshStore();
    await store.addFeed(feed(1));
    storage.write.mockRejectedValueOnce(new Error('disk full'));
    await expect(store.updateEntry('1', { note: '未保存备注' })).rejects.toThrow();
    expect(store.entries[0].note).toBe('');
    expect(store.error).toContain('保存');
    await store.updateEntry('1', { note: '成功保存' });
    expect(store.entries[0].note).toBe('成功保存');
    expect(store.error).toBe('');
  });

  it('读取失败不允许用空清单覆盖磁盘数据，重试后可正常加载', async () => {
    storage.read.mockRejectedValueOnce(new Error('read denied'));
    const { store } = freshStore();
    await store.initialize();
    expect(store.isReady).toBe(false);
    expect(store.error).toContain('读取');
    expect(storage.write).not.toHaveBeenCalled();
    await store.initialize();
    expect(store.isReady).toBe(true);
    expect(store.error).toBe('');
  });

  it('浏览器刷新后从本功能的 localStorage 恢复，无需 Tauri', async () => {
    delete (window as any).__TAURI_INTERNALS__;
    const { store } = freshStore();
    await store.addFeed(feed(55));
    await store.updateEntry('55', { note: '浏览器持久化' });
    store.$dispose();
    const restarted = freshStore().store;
    await restarted.initialize();
    expect(restarted.entries[0]).toMatchObject({ id: '55', note: '浏览器持久化' });
    expect(storage.write).not.toHaveBeenCalled();
  });

  it('浏览器存储被拒绝时不会宣称加入成功', async () => {
    delete (window as any).__TAURI_INTERNALS__;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    const { store } = freshStore();
    await expect(store.addFeed(feed(9))).rejects.toThrow();
    expect(store.hasFeed(9)).toBe(false);
    expect(store.error).toContain('保存');
  });

  it('损坏的本地清单不会被当成空清单覆盖', async () => {
    delete (window as any).__TAURI_INTERNALS__;
    localStorage.setItem('coolapk_reading_list_v1:guest', JSON.stringify({ version: 1, entries: 'broken' }));
    const { store } = freshStore();
    await store.initialize();
    expect(store.isReady).toBe(false);
    await expect(store.addFeed(feed(1))).rejects.toThrow('读取');
    expect(JSON.parse(localStorage.getItem('coolapk_reading_list_v1:guest')!)).toEqual({ version: 1, entries: 'broken' });
  });

  it('原生 Store.load 失败不会误报保存成功，下一次操作重新加载后可保存', async () => {
    storage.load.mockRejectedValueOnce(new Error('native unavailable'));
    const { store } = freshStore();
    await expect(store.addFeed(feed(66))).rejects.toThrow('读取');
    expect(store.hasFeed(66)).toBe(false);
    expect(store.isReady).toBe(false);
    expect(storage.write).not.toHaveBeenCalled();
    await store.addFeed(feed(66));
    expect(store.hasFeed(66)).toBe(true);
    expect(storage.load).toHaveBeenCalledTimes(2);
    expect(storage.save).toHaveBeenCalledTimes(1);
  });

  it('原生保存失败回滚内存值，其他账号保存不会顺带写入失败修改', async () => {
    const { store, auth } = freshStore('101');
    await store.addFeed(feed(1));
    storage.save.mockRejectedValueOnce(new Error('disk full'));
    await expect(store.updateEntry('1', { note: '失败修改' })).rejects.toThrow('保存');
    auth.user = { uid: '202', username: '乙', userAvatar: '' };
    await store.addFeed(feed(2));
    const firstAccount = storage.values.get('reading_list.json:account:101') as any;
    expect(firstAccount.entries[0].note).toBe('');
    expect(store.hasFeed(2)).toBe(true);
  });

  it('不同账号的原生 set/save 按整个文件串行，避免交叉保存', async () => {
    const { store, auth } = freshStore('101');
    await store.initialize();
    let finishSave!: () => void;
    storage.save.mockImplementationOnce(() => new Promise<void>(resolve => { finishSave = resolve; }));
    const savingFirst = store.addFeed(feed(1));
    await vi.waitFor(() => expect(finishSave).toBeTypeOf('function'));
    auth.user = { uid: '202', username: '乙', userAvatar: '' };
    const savingSecond = store.addFeed(feed(2));
    await nextTick();
    expect(storage.write).toHaveBeenCalledTimes(1);
    finishSave();
    await Promise.all([savingFirst, savingSecond]);
    expect(storage.write).toHaveBeenCalledTimes(2);
    expect(storage.save).toHaveBeenCalledTimes(2);
    expect(store.entries.map(entry => entry.id)).toEqual(['2']);
  });
});
