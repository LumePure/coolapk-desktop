import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import FeedCard from '../FeedCard.vue';

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../../../router', () => ({ router: { push: vi.fn(), resolve: vi.fn(() => ({ matched: [] })) } }));
vi.mock('../../../api/coolapk', () => ({
  CoolapkTauriAPI: {
    getFeedChangeHistory: vi.fn().mockResolvedValue({ data: [] }),
    getHotReplies: vi.fn().mockResolvedValue({ data: [] }),
    getFeedReplies: vi.fn().mockResolvedValue({ data: [] }),
    openUrl: vi.fn(),
  },
}));

const stubs = {
  FeedHeader: { template: '<button class="reading-test-more" @click="$emit(\'more\')">更多</button>' },
  FeedContent: true, FeedImageGrid: true, FeedVideoCard: true, FeedActionBar: true,
  FeedCommentSection: true, FeedDyhShareDialog: true, FeedShareImageDialog: true,
  FeedInteractionListDialog: true, FeedCollectionPickerDialog: true, AppDialog: true,
  ForwardDialog: true,
};

describe('动态稍后读入口', () => {
  let wrapper: ReturnType<typeof mount> | undefined;
  beforeEach(() => { setActivePinia(createPinia()); });
  afterEach(() => { wrapper?.unmount(); wrapper = undefined; });

  it.each([false, true])('桌面和移动详情菜单均可加入稍后读并显示已加入状态（移动=%s）', async officialMobileDetail => {
    wrapper = mount(FeedCard, {
      attachTo: document.body,
      props: {
        feed: { id: '93001', uid: '456', username: '资料作者', message: '值得稍后阅读的教程' } as any,
        detailMode: true, officialMobileDetail,
      },
      global: { stubs },
    });
    await wrapper.get('.reading-test-more').trigger('click');
    await flushPromises();
    const add = Array.from(document.body.querySelectorAll('button')).find(button => button.textContent?.trim() === '加入稍后读');
    expect(add, '更多菜单应提供加入稍后读操作').toBeDefined();
    add!.click();
    await flushPromises();
    await wrapper.get('.reading-test-more').trigger('click');
    await flushPromises();
    expect(document.body.textContent).toContain('已加入稍后读');
  });
});
