import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ReadingListPage from '../ReadingListPage.vue';
import { useReadingListStore } from '../../stores/readingList';

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('vue-router', () => ({ useRouter: () => router }));
vi.mock('../../router', () => ({ router }));

beforeEach(() => { vi.restoreAllMocks(); router.push.mockReset(); });

async function mountPage(empty = false) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const store = useReadingListStore();
  await store.initialize();
  if (!empty) {
    await store.addFeed({ id: 11, title: '装机指南', message: '主板和机箱安装', username: '装机酷友' });
    await store.updateEntry('11', { tags: ['教程'], note: '周末照着做' });
    await store.addFeed({ id: 22, title: '桌面清单', message: '显示器选购', username: '数码玩家' });
    await store.updateEntry('22', { status: 'read', tags: ['选购'] });
  }
  const wrapper = mount(ReadingListPage, {
    global: { plugins: [pinia], stubs: { AppAvatar: true, AppImage: true } },
  });
  await flushPromises();
  return { wrapper, store };
}

describe('稍后读页面', () => {
  it('游客可直接使用，支持正文、作者、标签与备注搜索及组合筛选', async () => {
    const { wrapper } = await mountPage();
    expect(wrapper.findAll('.reading-entry')).toHaveLength(2);
    const search = wrapper.get('input[aria-label="搜索稍后读"]');
    for (const keyword of ['主板', '装机酷友', '教程', '周末']) {
      await search.setValue(keyword);
      expect(wrapper.findAll('.reading-entry')).toHaveLength(1);
      expect(wrapper.find('.reading-entry').text()).toContain('装机指南');
    }
    await search.setValue('');
    await wrapper.get('select[aria-label="按阅读状态筛选"]').setValue('read');
    expect(wrapper.findAll('.reading-entry')).toHaveLength(1);
    expect(wrapper.find('.reading-entry').text()).toContain('桌面清单');
    await wrapper.get('select[aria-label="按标签筛选"]').setValue('教程');
    expect(wrapper.findAll('.reading-entry')).toHaveLength(0);
    expect(wrapper.text()).toContain('没有匹配的稍后读');
  });

  it('可编辑多个标签与备注，切换已读并打开原动态', async () => {
    const { wrapper, store } = await mountPage();
    const entry = wrapper.get('[data-entry-id="11"]');
    await entry.get('.entry-edit').trigger('click');
    await wrapper.get('input[aria-label="编辑标签"]').setValue('教程，装机, 教程');
    await wrapper.get('textarea[aria-label="编辑备注"]').setValue('已经整理好配件');
    await wrapper.get('.entry-editor').trigger('submit');
    await flushPromises();
    expect(store.entries.find(item => item.id === '11')).toMatchObject({ tags: ['教程', '装机'], note: '已经整理好配件' });
    await entry.get('.entry-toggle').trigger('click');
    await flushPromises();
    expect(store.entries.find(item => item.id === '11')?.status).toBe('read');
    await entry.get('.entry-open').trigger('click');
    expect(router.push).toHaveBeenCalledWith('/feed/11');
  });

  it('保存失败保持编辑内容并显示错误，移除仅影响本地清单', async () => {
    const { wrapper, store } = await mountPage();
    await wrapper.get('[data-entry-id="11"] .entry-edit').trigger('click');
    await wrapper.get('textarea[aria-label="编辑备注"]').setValue('还未保存');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
    await wrapper.get('.entry-editor').trigger('submit');
    await flushPromises();
    expect((wrapper.get('textarea[aria-label="编辑备注"]').element as HTMLTextAreaElement).value).toBe('还未保存');
    expect(wrapper.find('[role="alert"]').text()).toContain('保存');
    expect(store.entries.find(item => item.id === '11')?.note).toBe('周末照着做');
    await wrapper.get('[data-entry-id="22"] .entry-remove').trigger('click');
    await flushPromises();
    expect(store.hasFeed(22)).toBe(false);
  });

  it('空清单明确说明入口，动态内容只作纯文本显示', async () => {
    const { wrapper, store } = await mountPage(true);
    expect(wrapper.text()).toContain('还没有稍后读');
    await store.addFeed({ id: 33, title: '<img src=x onerror=alert(1)>测试', message: '<b>正文</b>', username: '<svg>名字</svg>' });
    await flushPromises();
    expect(wrapper.find('.entry-open img').exists()).toBe(false);
    expect(wrapper.text()).toContain('测试');
  });
});
