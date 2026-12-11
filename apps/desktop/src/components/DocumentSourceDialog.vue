<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import {
  SAlert,
  SButton,
  SCheckbox,
  SClipboard,
  SDialog,
  SInput,
  SSegment,
  STag,
  STree,
  STreeItem,
} from '@vean/ui';
import {
  inspectWorkspaceDocument,
  manageLanhuCatalog,
  openWorkspaceSourceLink,
  type LanhuCatalogPage,
  type LanhuCatalogState,
  type LanhuFailedPage,
  type LanhuQueueState,
  type WorkspaceSourceItem,
} from '../composables/useShadowBridge';
import DesktopPaneEmpty from './DesktopPaneEmpty.vue';

const props = defineProps<{ projectRoot: string; source: WorkspaceSourceItem; inline?: boolean }>();
const emit = defineEmits<{
  close: [];
  requestConfirm: [value: { title: string; message: string; danger: boolean; confirmLabel: string; onConfirm: () => Promise<void> }];
}>();
const status = ref('');
const preview = ref('');
const previewTitle = ref('');
const error = ref('');
const loginStatus = ref('');
const busy = ref(false);
const lanhu = computed(() => props.source.kind === 'lanhu');
const catalog = ref<LanhuCatalogState | null>(null);
const queue = ref<LanhuQueueState | null>(null);
const selectedUrls = ref<string[]>([]);
const expandedKeys = ref<string[]>([]);
const treeFilter = ref('');
const treeScope = ref<'all' | 'selected' | 'synced'>('all');
const activePreviewUrl = ref('');
const screenshotPath = ref('');
const previewPending = ref(false);
const previewBlank = ref(false);
let previewRevision = 0;
const previewSearch = ref('');
const nextPullAt = ref(0);
const serviceNextPullAt = ref(0);
const now = ref(Date.now());
const remaining = computed(() => Math.max(0, Math.ceil((nextPullAt.value - now.value) / 60000)));
const serviceRemaining = computed(() => Math.max(0, Math.ceil((serviceNextPullAt.value - now.value) / 60000)));
let disposed = false;
let timer: ReturnType<typeof setTimeout>;
let queuePollTimer: ReturnType<typeof setTimeout>;
function updateDeadline(value = 0, serviceValue = 0) {
  clearTimeout(timer);
  if (disposed) return;
  nextPullAt.value = value;
  serviceNextPullAt.value = serviceValue;
  now.value = Date.now();
  const upcoming = [value, serviceValue].filter(ts => ts > now.value);
  if (upcoming.length) {
    const nearest = Math.min(...upcoming);
    timer = setTimeout(() => updateDeadline(value, serviceValue), Math.min(60000, nearest - now.value));
  }
}
onUnmounted(() => { disposed = true; clearTimeout(timer); clearTimeout(queuePollTimer); });

function isDeprecatedTitle(title: string): boolean {
  return /(?:^|\/\s*)废弃(?:\s*\/|$)/.test(title);
}

interface LanhuTreeNode {
  value: string;
  label: string;
  isFolder: boolean;
  leafCount: number;
  leafUrls: string[];
  page?: LanhuCatalogPage;
  children?: LanhuTreeNode[];
}

const FOLDER_PREFIX = 'folder:';

function collectTreeMeta(nodes: LanhuTreeNode[]): string[] {
  const urls: string[] = [];
  for (const node of nodes) {
    if (node.isFolder && node.children) {
      node.leafUrls = collectTreeMeta(node.children);
      node.leafCount = node.leafUrls.length;
      urls.push(...node.leafUrls);
    } else {
      node.leafUrls = [node.value];
      node.leafCount = 1;
      urls.push(node.value);
    }
  }
  return urls;
}

function buildLanhuTree(pages: LanhuCatalogPage[], filterText: string): LanhuTreeNode[] {
  const term = filterText.trim().toLowerCase();
  const rootNodes: LanhuTreeNode[] = [];
  const folderMap = new Map<string, LanhuTreeNode>();

  for (const page of pages) {
    if (term && !page.title.toLowerCase().includes(term)) continue;
    const parts = page.title.split(' / ').map(s => s.trim()).filter(Boolean);
    if (parts.length <= 1) {
      rootNodes.push({ value: page.url, label: page.title, isFolder: false, leafCount: 1, leafUrls: [page.url], page });
      continue;
    }
    let parentChildren = rootNodes;
    let pathPrefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      pathPrefix = pathPrefix ? `${pathPrefix} / ${parts[i]}` : parts[i];
      const folderKey = `${FOLDER_PREFIX}${pathPrefix}`;
      let folderNode = folderMap.get(folderKey);
      if (!folderNode) {
        folderNode = { value: folderKey, label: parts[i], isFolder: true, leafCount: 0, leafUrls: [], children: [] };
        folderMap.set(folderKey, folderNode);
        parentChildren.push(folderNode);
      }
      parentChildren = folderNode.children!;
    }
    parentChildren.push({
      value: page.url,
      label: parts[parts.length - 1],
      isFolder: false,
      leafCount: 1,
      leafUrls: [page.url],
      page,
    });
  }
  collectTreeMeta(rootNodes);
  return rootNodes;
}

function collectFolderKeys(nodes: LanhuTreeNode[]): string[] {
  const allFolders: string[] = [];
  const walk = (list: LanhuTreeNode[]) => {
    for (const node of list) {
      if (node.isFolder) {
        allFolders.push(node.value);
        if (node.children) walk(node.children);
      }
    }
  };
  walk(nodes);
  return allFolders;
}

const treeItems = computed<LanhuTreeNode[]>(() => buildLanhuTree(
  (catalog.value?.pages ?? []).filter(page => treeScope.value === 'all'
    || (treeScope.value === 'selected' ? selectedUrlSet.value.has(page.url) : Boolean(page.syncedAt))), treeFilter.value,
));

const effectiveExpandedKeys = computed<string[]>({
  get: () => (treeFilter.value.trim() ? collectFolderKeys(treeItems.value) : expandedKeys.value),
  set: value => {
    if (!treeFilter.value.trim()) expandedKeys.value = value;
  },
});

const pageByUrl = computed(() => {
  const map = new Map<string, LanhuCatalogPage>();
  for (const page of catalog.value?.pages ?? []) map.set(page.url, page);
  return map;
});

const selectedPages = computed<LanhuCatalogPage[]>(() =>
  selectedUrls.value
    .filter(v => !v.startsWith(FOLDER_PREFIX))
    .map(url => pageByUrl.value.get(url))
    .filter((p): p is LanhuCatalogPage => Boolean(p)),
);

const selectionCooldown = computed(() => selectedPages.value.some(page => page.syncedAt === undefined) ? remaining.value : 0);
const selectedUrlSet = computed(() => new Set(selectedUrls.value));

function isNodeChecked(node: LanhuTreeNode): boolean {
  return node.leafUrls.length > 0 && node.leafUrls.every(url => selectedUrlSet.value.has(url));
}

function isNodeIndeterminate(node: LanhuTreeNode): boolean {
  return node.isFolder && node.leafUrls.some(url => selectedUrlSet.value.has(url)) && !isNodeChecked(node);
}

function toggleNodeSelection(node: LanhuTreeNode) {
  if (busy.value) return;
  const target = new Set(node.leafUrls);
  if (isNodeChecked(node)) {
    selectedUrls.value = selectedUrls.value.filter(url => !target.has(url));
  } else {
    selectedUrls.value = [...new Set([...selectedUrls.value, ...node.leafUrls])];
  }
}

function toggleNodeExpanded(folderKey: string) {
  if (treeFilter.value.trim()) return;
  expandedKeys.value = expandedKeys.value.includes(folderKey)
    ? expandedKeys.value.filter(key => key !== folderKey)
    : [...expandedKeys.value, folderKey];
}

const syncedTotal = computed(() => (catalog.value?.pages ?? []).filter(p => Boolean(p.syncedAt)).length);

const activePreviewPage = computed(() => pageByUrl.value.get(activePreviewUrl.value));

const parsedPreviewBlocks = computed(() => {
  const normalized = preview.value.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!normalized) return [];
  const term = previewSearch.value.trim().toLowerCase();
  return normalized
    .split(/\n{2,}/)
    .map(block => block.trim())
    .filter(Boolean)
    .filter(block => !term || block.toLowerCase().includes(term));
});

const failedPages = computed<LanhuFailedPage[]>(() => {
  if (queue.value?.running) return [];
  if (queue.value?.failedPages?.length) return queue.value.failedPages;
  return catalog.value?.failedPages ?? [];
});
const failuresByUrl = computed(() => new Map(failedPages.value.map(page => [page.url, page.reason || '上次同步失败'])));

const failedAlertDescription = computed(() => {
  if (!failedPages.value.length) return '';
  const base = queue.value?.lastError || `上次队列有 ${failedPages.value.length} 页未拉取成功。`;
  const sampleNames = failedPages.value
    .slice(0, 3)
    .map(page => page.title.split(' / ').at(-1)?.trim() || page.title);
  const suffix = failedPages.value.length > 3 ? ` 等 ${failedPages.value.length} 页` : '';
  return `${base} 失败页面：${sampleNames.join('、')}${suffix}`;
});

const showSeparateError = computed(() =>
  Boolean(error.value) &&
  !(lanhu.value && !queue.value?.running && failedPages.value.length > 0 && error.value === queue.value?.lastError),
);

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatSyncTime(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const currentYear = new Date().getFullYear();
  const mmdd = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return d.getFullYear() === currentYear ? mmdd : `${d.getFullYear()}-${mmdd}`;
}

function formatFullSyncTime(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function selectActivePages() {
  const pages = catalog.value?.pages ?? [];
  selectedUrls.value = pages.filter(p => !isDeprecatedTitle(p.title)).map(p => p.url);
}

function selectAllPages() {
  selectedUrls.value = (catalog.value?.pages ?? []).map(p => p.url);
}

function clearSelection() {
  selectedUrls.value = [];
}

function initExpandedFolders(pages: LanhuCatalogPage[]) {
  const keys = new Set<string>();
  for (const page of pages) {
    const parts = page.title.split(' / ').map(s => s.trim()).filter(Boolean);
    if (parts.length > 1 && !isDeprecatedTitle(parts[0])) {
      keys.add(`${FOLDER_PREFIX}${parts[0]}`);
    }
  }
  expandedKeys.value = [...keys];
}

function scheduleQueuePoll(autoOpenUrls?: string[]) {
  clearTimeout(queuePollTimer);
  if (disposed) return;
  queuePollTimer = setTimeout(async () => {
    if (disposed) return;
    try {
      const res = await manageLanhuCatalog(props.projectRoot, props.source.alias, 'get');
      if (res.catalog) catalog.value = res.catalog;
      queue.value = res.queue ?? null;
      updateDeadline(res.nextPullAt, res.serviceNextPullAt);
      if (res.queue?.running) {
        status.value = res.compactText;
        scheduleQueuePoll(autoOpenUrls);
        return;
      }
      if (res.queue?.lastError) {
        error.value = res.queue.lastError;
        status.value = res.compactText;
      } else if (res.queue && res.queue.completed > 0) {
        status.value = `已完成队列拉取，本次同步 ${res.queue.completed} 页${res.queue.skipped ? `（跳过已缓存 ${res.queue.skipped} 页）` : ''}。`;
        if (autoOpenUrls?.length && res.catalog) {
          const firstSynced = res.catalog.pages.find(p => autoOpenUrls.includes(p.url) && p.syncedAt);
          if (firstSynced && (!activePreviewPage.value?.syncedAt || autoOpenUrls.includes(activePreviewUrl.value))) {
            await previewCachedPage(firstSynced);
          }
        }
      } else {
        status.value = res.compactText;
      }
    } catch (e) {
      error.value = String(e);
    }
  }, 1200);
}

async function loadCatalog(syncNow = false) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  if (syncNow) status.value = '正在拉取蓝湖目录树…';
  try {
    const res = await manageLanhuCatalog(props.projectRoot, props.source.alias, syncNow ? 'sync' : 'get');
    catalog.value = res.catalog ?? null;
    queue.value = res.queue ?? null;
    if (res.catalog) {
      selectedUrls.value = [...res.catalog.selectedUrls];
      initExpandedFolders(res.catalog.pages);
    }
    updateDeadline(res.nextPullAt, res.serviceNextPullAt);
    status.value = res.compactText;
    if (res.queue?.running) scheduleQueuePoll();
    const cached = res.catalog?.pages.find(page => page.syncedAt && page.url === activePreviewUrl.value)
      ?? res.catalog?.pages.find(page => page.syncedAt);
    if (cached) void previewCachedPage(cached);
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
}

async function pullSelected(refresh = false) {
  if (busy.value || queue.value?.running || selectedPages.value.length === 0) return;
  busy.value = true;
  error.value = '';
  const urls = selectedPages.value.map(p => p.url);
  try {
    const res = await manageLanhuCatalog(props.projectRoot, props.source.alias, refresh ? 'enqueue-refresh' : 'enqueue', { selectedUrls: urls });
    if (res.catalog) {
      catalog.value = res.catalog;
      selectedUrls.value = [...res.catalog.selectedUrls];
    }
    queue.value = res.queue ?? null;
    updateDeadline(res.nextPullAt, res.serviceNextPullAt);
    status.value = res.compactText;
    if (res.queue?.running) {
      scheduleQueuePoll(urls);
    }
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
}

async function retryFailedPages() {
  if (busy.value || queue.value?.running || !failedPages.value.length) return;
  busy.value = true;
  error.value = '';
  const retryUrls = failedPages.value.map(p => p.url);
  try {
    const res = await manageLanhuCatalog(props.projectRoot, props.source.alias, 'retry-failed');
    if (res.catalog) catalog.value = res.catalog;
    queue.value = res.queue ?? null;
    updateDeadline(res.nextPullAt, res.serviceNextPullAt);
    status.value = res.compactText;
    if (res.queue?.running) {
      scheduleQueuePoll(retryUrls);
    }
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
}

async function cancelQueue() {
  try {
    const res = await manageLanhuCatalog(props.projectRoot, props.source.alias, 'cancel');
    queue.value = res.queue ?? null;
    status.value = res.compactText;
  } catch (e) {
    error.value = String(e);
  }
}

async function previewCachedPage(page: LanhuCatalogPage) {
  const revision = ++previewRevision;
  error.value = '';
  activePreviewUrl.value = page.url;
  preview.value = '';
  previewBlank.value = false;
  previewSearch.value = '';
  screenshotPath.value = '';
  previewPending.value = Boolean(page.syncedAt);
  if (!page.syncedAt) return;
  try {
    const res = await manageLanhuCatalog(props.projectRoot, props.source.alias, 'page', { pageUrl: page.url });
    if (disposed || revision !== previewRevision) return;
    previewTitle.value = res.page?.title ?? page.title;
    preview.value = res.page?.body ?? '';
    previewBlank.value = res.page?.blank === true && res.page.body === '';
    screenshotPath.value = res.page?.screenshotPath ?? '';
  } catch (e) {
    if (!disposed && revision === previewRevision) error.value = String(e);
  } finally {
    if (!disposed && revision === previewRevision) previewPending.value = false;
  }
}

async function openPreviewPageUrl(page: { url: string; playerUrl?: string }) {
  try {
    const target = page.playerUrl
      || (/^https:\/\/axure-file\.lanhuapp\.com\//i.test(page.url) ? props.source.url : page.url);
    await openWorkspaceSourceLink(target);
  } catch (e) {
    error.value = String(e);
  }
}

async function run(action: 'read' | 'refresh' | 'start' | 'finish' | 'status' | 'forget') {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  if (action === 'read' || action === 'forget') {
    preview.value = '';
    previewTitle.value = '';
  }
  try {
    const result = await inspectWorkspaceDocument(props.projectRoot, props.source.alias, action);
    if (action === 'read' || action === 'refresh') {
      preview.value = result.compactText;
      previewTitle.value = '文档正文';
      updateDeadline(result.nextPullAt);
    } else {
      loginStatus.value = result.compactText;
      status.value = result.compactText;
      if (action === 'finish') updateDeadline(0);
    }
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }

}

function forget() {
  emit('requestConfirm', { title: '清除本站登录？', message: '此工作区中同一站点的链接都将需要重新登录。',
    danger: true, confirmLabel: '清除登录', onConfirm: () => run('forget') });
}

onMounted(async () => {
  await run('status');
  if (lanhu.value && !disposed) await loadCatalog(false);
});
</script>

<template>
  <component :is="inline ? 'section' : SDialog"
    v-bind="inline ? { 'aria-label': '蓝湖原型工作区' } : { open: true, title: source.label, class: 'loom-dialog' }"
    @update:open="(open: boolean) => { if (!open && !busy) emit('close') }">
    <div class="section-stack" :aria-busy="busy">
      <div class="lanhu-topbar">
        <div class="inline-group">
          <STag v-if="catalog?.updatedAt" variant="soft" size="sm" :title="formatFullSyncTime(catalog.updatedAt)">
            缓存更新于 {{ formatSyncTime(catalog.updatedAt) }}
          </STag>
          <STag v-if="serviceRemaining" color="warning" variant="soft" size="sm">HTTP 429 · {{ serviceRemaining }} 分钟后重试</STag>
          <span v-if="!lanhu || !catalog || queue?.running" class="muted" role="status">{{ busy ? (status || '处理中…') : status }}</span>
        </div>
        <div class="inline-group">
          <SButton v-if="lanhu && failedPages.length" variant="outline" size="sm" :disabled="busy || serviceRemaining > 0" @click="retryFailedPages">
            仅重试失败页 ({{ failedPages.length }})
          </SButton>
          <SButton v-if="lanhu" class="loom-primary-action" size="sm" :disabled="busy || queue?.running || serviceRemaining > 0" @click="loadCatalog(true)">同步目录</SButton>
          <SButton v-else class="loom-primary-action" size="sm" :disabled="busy" @click="run('read')">试读文档</SButton>
          <SButton variant="outline" size="sm" :disabled="busy" @click="run('start')">登录此站点</SButton>
          <SButton v-if="loginStatus === '等待完成登录'" variant="outline" size="sm" :disabled="busy" @click="run('finish')">完成登录</SButton>
          <SButton v-if="loginStatus.includes('已保存')" variant="ghost" size="sm" :disabled="busy" @click="forget">清除登录</SButton>
        </div>
      </div>

      <p v-if="loginStatus === '等待完成登录'" class="muted" role="status">请在独立浏览器中登录并保持窗口打开，再点击「完成登录」。</p>
      <SAlert v-if="showSeparateError" color="destructive" :description="error" role="alert" />
      <SAlert v-if="lanhu && failedPages.length" color="destructive" variant="soft" :description="failedAlertDescription" role="alert" />
      <SAlert v-if="lanhu && queue?.running" color="info" variant="soft" :description="`已完成 ${queue.completed} / ${queue.total} 页`">
        <template #trailing><SButton size="sm" variant="outline" @click="cancelQueue">停止队列</SButton></template>
      </SAlert>

      <div v-if="lanhu" class="loom-lanhu-grid">
        <section class="loom-lanhu-panel" aria-label="原型目录树">
          <header class="lanhu-pane-head">
            <SInput v-model="treeFilter" size="sm" placeholder="搜索页面…" :control-props="{ 'aria-label': '筛选蓝湖目录' }" clearable />
            <SSegment v-model="treeScope" size="sm" :list-props="{ 'aria-label': '蓝湖目录范围' }"
              :items="[{ value: 'all', label: '全部' }, { value: 'selected', label: '已勾选' }, { value: 'synced', label: '已同步' }]" />
          </header>
          <div class="lanhu-pane-body">
            <DesktopPaneEmpty v-if="!treeItems.length" :description="catalog?.pages.length ? '没有匹配的目录或页面' : '同步目录后可在这里选择原型页面'" />
            <STree v-else v-model:expanded="effectiveExpandedKeys" :items="treeItems" multiple aria-label="原型页面">
              <template #item="{ item }">
                <STreeItem :value="item.value" :level="item.level" disabled-select disabled-toggle>
                  <div class="lanhu-tree-row" :data-active="item.value === activePreviewUrl"
                    :style="{ paddingInlineStart: `${(item.level - 1) * .8}rem` }">
                    <SButton v-if="item.data.isFolder" size="xs" variant="ghost"
                      :aria-label="effectiveExpandedKeys.includes(item.value) ? '收起目录' : '展开目录'"
                      :aria-expanded="effectiveExpandedKeys.includes(item.value)" @click.stop="toggleNodeExpanded(item.value)">
                      {{ effectiveExpandedKeys.includes(item.value) ? '▾' : '▸' }}
                    </SButton>
                    <SCheckbox :model-value="isNodeChecked(item.data)" :indeterminate="isNodeIndeterminate(item.data)"
                      shape="square" size="sm" :disabled="busy" :aria-label="'勾选 ' + item.data.label"
                      @click.stop @update:model-value="toggleNodeSelection(item.data)" />
                    <SButton v-if="item.data.page" class="loom-lanhu-label" size="sm" variant="ghost" :title="item.data.page.title"
                      :aria-pressed="item.value === activePreviewUrl" @click.stop="previewCachedPage(item.data.page)">
                      {{ item.data.label }}
                    </SButton>
                    <span v-else class="lanhu-tree-label" :title="item.data.label">{{ item.data.label }}</span>
                    <span v-if="item.data.isFolder" class="lanhu-tree-count">{{ item.data.leafCount }}</span>
                    <STag v-else-if="failuresByUrl.has(item.value)" color="destructive" variant="soft" size="sm" :title="failuresByUrl.get(item.value)">失败</STag>
                    <STag v-else-if="item.data.page?.syncedAt" :color="item.data.page.blank ? 'accent' : 'success'" variant="soft" size="sm"
                      :title="formatFullSyncTime(item.data.page.syncedAt)">{{ item.data.page.blank ? '空白页' : '已同步' }}</STag>
                  </div>
                </STreeItem>
              </template>
            </STree>
          </div>
          <footer v-if="catalog?.pages.length" class="loom-lanhu-footer">
            <span class="muted">勾选 {{ selectedPages.length }} 页 · 已同步 {{ syncedTotal }} 页</span>
            <div class="inline-group">
              <SButton size="xs" variant="ghost" :disabled="busy" @click="selectActivePages">全选有效</SButton>
              <SButton size="xs" variant="ghost" :disabled="busy" @click="selectAllPages">全选</SButton>
              <SButton size="xs" variant="ghost" :disabled="busy" @click="clearSelection">清空</SButton>
            </div>
          </footer>
        </section>
        <section class="loom-lanhu-panel" aria-label="原型缓存预览">
          <header class="lanhu-pane-head">
            <div class="inline-group">
              <strong>{{ activePreviewPage?.title || '原型缓存预览' }}</strong>
              <span v-if="activePreviewPage?.charCount != null" class="muted">{{ activePreviewPage.charCount }} 字</span>
            </div>
            <SInput v-if="preview" v-model="previewSearch" size="sm" placeholder="搜索当前页解析内容…" :control-props="{ 'aria-label': '搜索当前页解析内容' }" clearable />
          </header>
          <div class="loom-lanhu-canvas">
            <DesktopPaneEmpty v-if="previewPending" description="正在读取本地缓存…" />
            <DesktopPaneEmpty v-else-if="!activePreviewPage" description="选择目录中的页面查看本地缓存" />
            <DesktopPaneEmpty v-else-if="previewBlank" description="原型已同步，此页为已确认的空白页。" />
            <DesktopPaneEmpty v-else-if="!parsedPreviewBlocks.length" :description="previewSearch ? '没有匹配的内容片段' : failuresByUrl.get(activePreviewUrl) || (activePreviewPage.syncedAt ? '页面缓存没有可显示的正文' : '该页面尚未拉取到本地')" />
            <article v-else class="loom-lanhu-preview-text" aria-label="缓存正文">
              <p v-for="(block, index) in parsedPreviewBlocks" :key="index">{{ block }}</p>
            </article>
          </div>
          <footer class="loom-lanhu-footer">
            <SClipboard v-if="screenshotPath" class="loom-cache-path" size="sm" variant="outline"
              :value="screenshotPath" :copy-text="screenshotPath" copied-text="已复制截图路径" :title="screenshotPath" aria-label="复制本地截图路径" />
            <div class="inline-group">
              <SButton v-if="activePreviewPage" size="sm" variant="outline" @click="openPreviewPageUrl(activePreviewPage)">打开原页</SButton>
              <SClipboard v-if="preview.trim()" size="sm" variant="outline" :value="preview" copy-text="复制缓存正文" copied-text="已复制正文" />
            </div>
          </footer>
        </section>
      </div>
      <div v-if="lanhu && catalog?.pages.length" class="inline-group loom-source-actions">
        <SButton variant="ghost" size="sm" :disabled="busy" @click="emit('close')">收起来源</SButton>
        <SButton v-if="!queue?.running && selectedPages.some(page => page.syncedAt !== undefined)" variant="outline" size="sm"
          :disabled="busy || remaining > 0" @click="pullSelected(true)">
          {{ remaining ? `刷新所选（${remaining} 分钟后）` : '刷新所选页面' }}
        </SButton>
        <SButton v-if="!queue?.running" class="loom-primary-action" size="sm"
          :disabled="busy || !selectedPages.length || selectionCooldown > 0" @click="pullSelected()">
          {{ selectionCooldown ? `${selectionCooldown} 分钟后可拉取` : `拉取所选 (${selectedPages.length})` }}
        </SButton>
      </div>
      <div v-if="!lanhu && preview" class="section-stack">
        <strong>{{ previewTitle }}</strong>
        <pre class="doc-preview" tabindex="0">{{ preview }}</pre>
      </div>
    </div>
  </component>
</template>

<style scoped>
.doc-preview { max-block-size: 22vh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
