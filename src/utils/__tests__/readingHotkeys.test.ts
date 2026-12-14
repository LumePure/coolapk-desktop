import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerGlobalHotkeys } from '../hotkeys';

const mocks = vi.hoisted(() => ({ reopenClosed: vi.fn(), replace: vi.fn() }));
vi.mock('vue-router', () => ({ useRouter: () => ({ replace: mocks.replace }) }));
vi.mock('../../stores/settings', () => ({ useSettingsStore: () => ({ settings: { zoom: 100 } }) }));
vi.mock('../../stores/pageTabs', () => ({ usePageTabsStore: () => ({ reopenClosed: mocks.reopenClosed }) }));

describe('恢复关闭的阅读标签', () => {
  let unregister: (() => void) | undefined;
  afterEach(() => { unregister?.(); unregister = undefined; vi.clearAllMocks(); });

  it.each(['Control', 'Meta'])('%s+Shift+T 恢复最近关闭的标签', async modifier => {
    mocks.reopenClosed.mockReturnValue('/feed/123');
    unregister = registerGlobalHotkeys();
    window.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'T', shiftKey: true, ctrlKey: modifier === 'Control', metaKey: modifier === 'Meta', cancelable: true,
    }));
    expect(mocks.reopenClosed).toHaveBeenCalledOnce();
    expect(mocks.replace).toHaveBeenCalledWith('/feed/123');
  });

  it('没有已关闭标签时保留当前页面', () => {
    mocks.reopenClosed.mockReturnValue(null);
    unregister = registerGlobalHotkeys();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', ctrlKey: true, shiftKey: true, cancelable: true }));
    expect(mocks.reopenClosed).toHaveBeenCalledOnce();
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});
