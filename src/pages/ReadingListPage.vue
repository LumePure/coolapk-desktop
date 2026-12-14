<template>
  <div class="reading-page custom-scrollbar">
    <div class="reading-content">
      <header class="reading-header">
        <div>
          <h1>稍后读</h1>
          <p>把想看的动态留在这里，按自己的节奏整理。</p>
        </div>
        <span v-if="store.isReady" class="reading-count">{{ store.unreadCount }} 条待看 · 共 {{ store.entries.length }} 条</span>
      </header>

      <div class="reading-filters" role="search" aria-label="筛选稍后读">
        <label class="search-field">
          <i class="fas fa-search" aria-hidden="true"></i>
          <input v-model="keyword" type="search" aria-label="搜索稍后读" placeholder="搜索动态、作者、标签或备注" />
        </label>
        <select v-model="statusFilter" aria-label="按阅读状态筛选">
          <option value="all">全部状态</option>
          <option value="unread">待看</option>
          <option value="read">已读</option>
        </select>
        <select v-model="tagFilter" aria-label="按标签筛选">
          <option value="">全部标签</option>
          <option v-for="tag in allTags" :key="tag" :value="tag">{{ tag }}</option>
        </select>
      </div>

      <p class="local-hint"><i class="fas fa-desktop" aria-hidden="true"></i> 保存在本机，{{ store.accountScope === 'guest' ? '当前为游客清单' : '与当前账号关联' }}。</p>
      <LoadingState v-if="store.loading && !store.isReady" text="正在读取稍后读..." />
      <ErrorState v-else-if="!store.isReady && store.error" title="无法读取稍后读" :message="store.error" @retry="store.initialize()" />
      <template v-else>
        <p v-if="store.error" class="save-error" role="alert">{{ store.error }}</p>
        <EmptyState v-if="!store.entries.length" icon="far fa-bookmark" title="还没有稍后读" description="在动态的更多菜单中选择“加入稍后读”，下次就能在这里接着看。" />
        <EmptyState v-else-if="!filteredEntries.length" icon="fas fa-search" title="没有匹配的稍后读" description="试试其他关键词，或清除筛选条件。">
          <AppButton variant="secondary" @click="resetFilters">清除筛选</AppButton>
        </EmptyState>
        <div v-else class="reading-list">
          <article v-for="entry in filteredEntries" :key="entry.id" class="reading-entry" :data-entry-id="entry.id">
            <div class="entry-main">
              <div class="entry-body">
                <div class="entry-meta">
                  <AppAvatar v-if="entry.avatar" :src="entry.avatar" :size="24" :alt="entry.author" />
                  <span class="entry-author">{{ entry.author }}</span>
                  <span class="entry-date">{{ formatDate(entry.createdAt) }}</span>
                  <span class="entry-status" :class="{ 'is-read': entry.status === 'read' }">{{ entry.status === 'read' ? '已读' : '待看' }}</span>
                </div>
                <h2><button type="button" class="entry-open" @click="openEntry(entry)">{{ entry.title }}</button></h2>
                <p v-if="entry.excerpt && entry.excerpt !== entry.title" class="entry-excerpt">{{ entry.excerpt }}</p>
                <div v-if="entry.tags.length" class="entry-tags" aria-label="标签">
                  <button v-for="tag in entry.tags" :key="tag" type="button" :aria-label="`筛选标签：${tag}`" @click="tagFilter = tag">{{ tag }}</button>
                </div>
                <p v-if="entry.note" class="entry-note"><i class="far fa-sticky-note" aria-hidden="true"></i><span>{{ entry.note }}</span></p>
              </div>
              <button v-if="entry.cover" type="button" class="entry-cover" :aria-label="`打开动态：${entry.title}`" @click="openEntry(entry)">
                <AppImage :src="entry.cover" :alt="entry.title" fit="cover" />
              </button>
            </div>
            <div class="entry-actions">
              <button type="button" class="entry-toggle" :disabled="pendingIds.has(entry.id)" @click="toggleStatus(entry)">
                <i :class="entry.status === 'read' ? 'fas fa-rotate-left' : 'fas fa-check'" aria-hidden="true"></i>{{ entry.status === 'read' ? '标为待看' : '标为已读' }}
              </button>
              <button type="button" class="entry-edit" :aria-expanded="editingId === entry.id" :disabled="pendingIds.has(entry.id)" @click="startEditing(entry)"><i class="fas fa-pen" aria-hidden="true"></i>标签与备注</button>
              <button type="button" class="entry-remove" :disabled="pendingIds.has(entry.id)" aria-label="从稍后读移除" @click="removeEntry(entry.id)"><i class="far fa-trash-alt" aria-hidden="true"></i>移除</button>
            </div>
            <form v-if="editingId === entry.id" class="entry-editor" @submit.prevent="saveEditor(entry.id)">
              <label :for="`reading-tags-${entry.id}`">标签 <span>用逗号分隔，最多 20 个</span></label>
              <input :id="`reading-tags-${entry.id}`" v-model="draftTags" aria-label="编辑标签" placeholder="例如：教程，选购，数码" maxlength="1000" />
              <label :for="`reading-note-${entry.id}`">备注</label>
              <textarea :id="`reading-note-${entry.id}`" v-model="draftNote" aria-label="编辑备注" placeholder="记下下次想看的重点" rows="3" maxlength="5000"></textarea>
              <div class="editor-actions">
                <AppButton type="button" variant="ghost" :disabled="pendingIds.has(entry.id)" @click="editingId = ''">取消</AppButton>
                <AppButton type="submit" :loading="pendingIds.has(entry.id)">保存</AppButton>
              </div>
            </form>
          </article>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import AppAvatar from '../components/common/AppAvatar.vue';
import AppButton from '../components/common/AppButton.vue';
import AppImage from '../components/common/AppImage.vue';
import EmptyState from '../components/common/EmptyState.vue';
import ErrorState from '../components/common/ErrorState.vue';
import LoadingState from '../components/common/LoadingState.vue';
import { useReadingListStore, type ReadingListEntry } from '../stores/readingList';

const store = useReadingListStore();
const router = useRouter();
const keyword = ref('');
const statusFilter = ref('all');
const tagFilter = ref('');
const editingId = ref('');
const draftTags = ref('');
const draftNote = ref('');
const pendingIds = ref(new Set<string>());
const allTags = computed(() => [...new Set(store.entries.flatMap(entry => entry.tags))].sort((a, b) => a.localeCompare(b, 'zh-CN')));
const filteredEntries = computed(() => {
  const query = keyword.value.trim().toLocaleLowerCase();
  return store.entries.filter(entry =>
    (statusFilter.value === 'all' || entry.status === statusFilter.value)
    && (!tagFilter.value || entry.tags.includes(tagFilter.value))
    && (!query || [entry.title, entry.excerpt, entry.author, ...entry.tags, entry.note].join('\n').toLocaleLowerCase().includes(query))
  );
});

function resetFilters() { keyword.value = ''; statusFilter.value = 'all'; tagFilter.value = ''; }
function formatDate(timestamp: number) { return new Date(timestamp).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }); }
function openEntry(entry: ReadingListEntry) { void router.push(entry.route); }

async function startEditing(entry: ReadingListEntry) {
  editingId.value = entry.id;
  draftTags.value = entry.tags.join('，');
  draftNote.value = entry.note;
  await nextTick();
  document.getElementById(`reading-tags-${entry.id}`)?.focus();
}

async function runAction(id: string, action: () => Promise<void>): Promise<boolean> {
  if (pendingIds.value.has(id)) return false;
  const scope = store.accountScope;
  pendingIds.value.add(id);
  try { await action(); return true; }
  catch { return false; } // The store exposes a visible, actionable error and preserves the prior data.
  finally { if (store.accountScope === scope) pendingIds.value.delete(id); }
}

function toggleStatus(entry: ReadingListEntry) {
  return runAction(entry.id, () => store.updateEntry(entry.id, { status: entry.status === 'read' ? 'unread' : 'read' }));
}

async function saveEditor(id: string) {
  const scope = store.accountScope;
  const saved = await runAction(id, () => store.updateEntry(id, { tags: draftTags.value.split(/[,，\n]/), note: draftNote.value }));
  if (saved && store.accountScope === scope && editingId.value === id) editingId.value = '';
}

async function removeEntry(id: string) {
  const scope = store.accountScope;
  const removed = await runAction(id, () => store.remove(id));
  if (removed && store.accountScope === scope && editingId.value === id) editingId.value = '';
}

watch(() => store.accountScope, () => { resetFilters(); editingId.value = ''; draftTags.value = ''; draftNote.value = ''; pendingIds.value = new Set(); });
watch(allTags, tags => { if (tagFilter.value && !tags.includes(tagFilter.value)) tagFilter.value = ''; });
onMounted(() => { void store.initialize(); });
</script>

<style scoped>
.reading-page { height: 100%; overflow-y: auto; background: var(--background); color: var(--text-primary); }
.reading-content { max-width: 1000px; margin: 0 auto; padding: 28px 28px 64px; }
.reading-header { display: flex; align-items: center; justify-content: space-between; gap: 20px; margin-bottom: 24px; }
.reading-header h1 { margin: 0 0 7px; font-size: 24px; font-weight: var(--font-weight-semibold); }
.reading-header p, .reading-count { margin: 0; color: var(--text-secondary); font-size: 13px; line-height: 1.6; }
.reading-count { white-space: nowrap; font-variant-numeric: tabular-nums; }
.reading-filters { display: flex; gap: 10px; }
.search-field { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; padding: 0 13px; border: 1px solid var(--border); border-radius: var(--radius-control); background: var(--surface); color: var(--text-secondary); }
.search-field input { min-width: 0; width: 100%; height: 40px; border: 0; background: transparent; color: var(--text-primary); outline: none; font-size: 14px; }
.search-field:focus-within { outline: 2px solid var(--brand-primary); outline-offset: 2px; }
select { max-width: 180px; min-width: 112px; padding: 0 10px; border: 1px solid var(--border); border-radius: var(--radius-control); color: var(--text-primary); background: var(--surface); font-size: 13px; }
.local-hint { margin: 12px 0 22px; color: var(--text-secondary); font-size: 12px; line-height: 1.6; }
.local-hint i { margin-right: 5px; }
.reading-list { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-card); overflow: hidden; }
.reading-entry { padding: 22px 24px 16px; }
.reading-entry + .reading-entry { border-top: 1px solid var(--border-light); }
.entry-main { display: flex; gap: 20px; }
.entry-body { flex: 1; min-width: 0; }
.entry-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; color: var(--text-secondary); font-size: 12px; }
.entry-author { max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.entry-date { margin-left: 2px; font-variant-numeric: tabular-nums; }
.entry-status { margin-left: auto; color: var(--brand-primary); background: var(--brand-soft); padding: 2px 7px; border-radius: 4px; }
.entry-status.is-read { color: var(--text-secondary); background: var(--surface-hover); }
h2 { margin: 11px 0 7px; font-size: 17px; line-height: 1.5; font-weight: var(--font-weight-semibold); overflow-wrap: anywhere; }
.entry-open { text-align: left; color: var(--text-primary); line-height: inherit; }
.entry-open:hover { color: var(--brand-primary); }
.entry-excerpt { margin: 0; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; color: var(--text-secondary); font-size: 14px; line-height: 1.75; overflow-wrap: anywhere; }
.entry-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
.entry-tags button { color: var(--brand-primary); background: var(--brand-soft); border-radius: 4px; padding: 3px 8px; font-size: 12px; max-width: 100%; overflow-wrap: anywhere; }
.entry-tags button:hover { background: var(--brand-soft-hover); }
.entry-note { display: flex; align-items: baseline; gap: 8px; margin: 12px 0 0; color: var(--text-secondary); font-size: 13px; line-height: 1.7; }
.entry-note span { white-space: pre-wrap; overflow-wrap: anywhere; min-width: 0; }
.entry-note i { flex-shrink: 0; }
.entry-cover { width: 100px; height: 100px; margin-top: 10px; flex-shrink: 0; border-radius: var(--radius-control); overflow: hidden; }
.entry-cover :deep(.app-image), .entry-cover :deep(img) { width: 100%; height: 100%; }
.entry-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.entry-actions button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 34px; padding: 6px 8px; border-radius: var(--radius-control); color: var(--text-secondary); font-size: 12px; }
.entry-actions button:hover:not(:disabled) { background: var(--surface-hover); color: var(--brand-primary); }
.entry-actions .entry-remove { margin-left: auto; }
.entry-actions .entry-remove:hover:not(:disabled) { color: var(--danger); }
button:disabled { cursor: wait; opacity: .55; }
button:focus-visible, select:focus-visible, .entry-editor input:focus-visible, textarea:focus-visible { outline: 2px solid var(--brand-primary); outline-offset: 2px; }
input::placeholder, textarea::placeholder { color: var(--text-secondary); }
input, textarea { caret-color: var(--brand-primary); }
::selection { background: var(--brand-soft); color: var(--text-primary); }
.entry-editor { display: flex; flex-direction: column; gap: 9px; border-top: 1px solid var(--border-light); margin-top: 12px; padding-top: 18px; }
.entry-editor label { font-size: 13px; color: var(--text-primary); font-weight: var(--font-weight-medium); }
.entry-editor label span { margin-left: 6px; color: var(--text-secondary); font-size: 12px; font-weight: normal; }
.entry-editor input, .entry-editor textarea { padding: 10px 12px; border: 1px solid var(--border); border-radius: var(--radius-control); background: var(--background); color: var(--text-primary); font: inherit; font-size: 14px; line-height: 1.6; }
.entry-editor textarea { min-height: 90px; resize: vertical; }
.entry-editor label:not(:first-child) { margin-top: 6px; }
.editor-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 4px; }
.save-error { color: var(--danger); background: var(--surface); padding: 12px 14px; border: 1px solid var(--danger); border-radius: var(--radius-control); margin-bottom: 16px; font-size: 13px; line-height: 1.6; }
@media (max-width: 640px) {
  .reading-content { padding: 20px 14px 40px; }
  .reading-header { align-items: flex-start; flex-direction: column; gap: 6px; margin-bottom: 18px; }
  .reading-header h1 { font-size: 21px; }
  .reading-filters { flex-wrap: wrap; gap: 8px; }
  .search-field { flex-basis: 100%; }
  .search-field input { height: 42px; }
  select { height: 42px; flex: 1; max-width: none; }
  .reading-entry { padding: 18px 15px 12px; }
  .entry-main { gap: 12px; }
  .entry-cover { width: 70px; height: 70px; }
  .entry-author { max-width: 130px; }
  .entry-actions { gap: 2px; }
  .entry-actions button { min-height: 42px; }
  .entry-tags button { min-height: 32px; }
  .entry-editor label span { display: block; margin: 3px 0 0; }
}
</style>
