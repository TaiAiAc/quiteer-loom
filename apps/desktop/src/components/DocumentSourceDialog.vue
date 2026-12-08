<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, type Ref } from 'vue';
import {
  SAlert,
  SButton,
  SCheckbox,
  SDialog,
  SInput,
  SSegment,
  SSplitterGroup,
  SSplitterPanel,
  SSplitterResizeHandle,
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

const props = defineProps<{ projectRoot: string; source: WorkspaceSourceItem }>();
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
const selectedFilter = ref('');
const syncedFilter = ref('');
const activeStep = ref<'select' | 'preview'>('select');
const activePreviewUrl = ref('');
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

function useExpandedFolders(items: Readonly<Ref<LanhuTreeNode[]>>, filter: Readonly<Ref<string>>) {
  const collapsedKeys = ref(new Set<string>());
  const folderKeys = computed(() => collectFolderKeys(items.value));
  return computed<string[]>({
    get: () => filter.value.trim()
      ? folderKeys.value
      : folderKeys.value.filter(key => !collapsedKeys.value.has(key)),
    set: value => {
      if (filter.value.trim()) return;
      const expanded = new Set(value);
      for (const key of folderKeys.value) {
        if (expanded.has(key)) collapsedKeys.value.delete(key);
        else collapsedKeys.value.add(key);
      }
    },
  });
}

const treeItems = computed<LanhuTreeNode[]>(() => buildLanhuTree(catalog.value?.pages ?? [], treeFilter.value));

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
const selectedTreeItems = computed(() => buildLanhuTree(selectedPages.value, selectedFilter.value));
const selectedExpandedKeys = useExpandedFolders(selectedTreeItems, selectedFilter);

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

function toggleFolderKey(target: typeof expandedKeys, filterRef: typeof treeFilter, folderKey: string) {
  if (filterRef.value.trim()) return;
  target.value = target.value.includes(folderKey)
    ? target.value.filter(key => key !== folderKey)
    : [...target.value, folderKey];
}

function toggleNodeExpanded(folderKey: string) {
  toggleFolderKey(expandedKeys, treeFilter, folderKey);
}

function togglePreviewNodeExpanded(folderKey: string) {
  toggleFolderKey(effectivePreviewExpandedKeys, syncedFilter, folderKey);
}

const syncedTotal = computed(() => (catalog.value?.pages ?? []).filter(p => Boolean(p.syncedAt)).length);

const syncedPages = computed(() =>
  (catalog.value?.pages ?? [])
    .filter(p => Boolean(p.syncedAt))
    .map(p => {
      const parts = p.title.split(' / ').map(s => s.trim()).filter(Boolean);
      return {
        ...p,
        name: parts.length > 1 ? parts[parts.length - 1] : p.title,
        folderPath: parts.length > 1 ? parts.slice(0, -1).join(' / ') : '',
      };
    }),
);

const syncedTreeItems = computed<LanhuTreeNode[]>(() => buildLanhuTree(syncedPages.value, syncedFilter.value));

const effectivePreviewExpandedKeys = useExpandedFolders(syncedTreeItems, syncedFilter);

const activePreviewPage = computed(() =>
  syncedPages.value.find(p => p.url === activePreviewUrl.value) ?? null,
);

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

function removeSelectedUrl(url: string) {
  selectedUrls.value = selectedUrls.value.filter(u => u !== url);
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
          if (firstSynced && activeStep.value === 'select') {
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
  error.value = '';
  activePreviewUrl.value = page.url;
  preview.value = '';
  activeStep.value = 'preview';
  try {
    const res = await manageLanhuCatalog(props.projectRoot, props.source.alias, 'page', { pageUrl: page.url });
    if (activePreviewUrl.value !== page.url) return;
    previewTitle.value = res.page?.title ?? page.title;
    preview.value = res.page?.body ?? '该页面尚未拉取到本地。';
  } catch (e) {
    if (activePreviewUrl.value === page.url) error.value = String(e);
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
  <SDialog :open="true" :title="source.label" :description="source.purpose || source.url"
    :show-fullscreen="lanhu"
    :class="lanhu ? 'lanhu-dialog-popup' : undefined"
    :ui="lanhu ? { content: 'lanhu-dialog-content' } : undefined"
    @update:open="open => { if (!open && !busy) emit('close') }">
    <div :class="lanhu ? 'lanhu-shell' : 'section-stack'" :aria-busy="busy">
      <div class="lanhu-topbar">
        <div class="inline-group">
          <SSegment
            v-if="lanhu && catalog?.pages.length"
            v-model="activeStep"
            size="sm"
            :list-props="{ 'aria-label': '蓝湖处理步骤' }"
            :items="[{ value: 'select', label: '1. 选择目录' }, { value: 'preview', label: `2. 内容预览 (${syncedPages.length})` }]"
          />
          <span class="muted" role="status">{{ busy ? (status || '处理中…') : status === '等待完成登录' ? '请在独立浏览器中登录，保持窗口打开，再点击「完成登录」。' : status }}</span>
        </div>
        <div class="inline-group">
          <SButton v-if="lanhu" color="primary" size="sm" :disabled="busy" @click="loadCatalog(true)">同步目录</SButton>
          <SButton v-if="!lanhu" color="primary" size="sm" :disabled="busy" @click="run('read')">试读文档</SButton>
          <SButton variant="outline" size="sm" :disabled="busy" @click="run('start')">登录此站点</SButton>
          <SButton v-if="loginStatus === '等待完成登录'" variant="outline" size="sm" :disabled="busy" @click="run('finish')">完成登录</SButton>
          <SButton v-if="loginStatus.includes('已保存')" variant="ghost" size="sm" :disabled="busy" @click="forget">清除登录</SButton>
        </div>
      </div>

      <SAlert v-if="showSeparateError" color="destructive" :description="error" role="alert" />
      <SAlert v-if="lanhu && !queue?.running && failedPages.length" color="destructive" variant="soft"
        :description="failedAlertDescription" role="alert">
        <template #trailing>
          <SButton size="sm" variant="outline" :disabled="busy || serviceRemaining > 0" @click="retryFailedPages">
            {{ serviceRemaining ? `限流中（${serviceRemaining} 分钟后可重试）` : `重新拉取失败项 (${failedPages.length})` }}
          </SButton>
        </template>
      </SAlert>
      <SAlert v-if="lanhu && queue?.running" color="info" variant="soft"
        :description="`串行队列拉取中（并发 1 · 已完成 ${queue.completed} / ${queue.total} 页${queue.skipped ? `，跳过已同步 ${queue.skipped} 页` : ''}）${queue.currentTitle ? `：${queue.currentTitle}` : ''}`">
        <template #trailing>
          <SButton size="sm" variant="outline" @click="cancelQueue">停止队列</SButton>
        </template>
      </SAlert>

      <template v-if="lanhu && catalog?.pages.length && activeStep === 'select'">
        <SAlert v-if="!queue?.running && selectedPages.length > 20" color="info" variant="soft"
          :description="`已选 ${selectedPages.length} 页，将自动进入单通道控频队列逐页拉取并跳过已缓存页面；拉取期间可随时预览已同步内容。`" />

        <SSplitterGroup direction="horizontal" class="lanhu-transfer">
          <SSplitterPanel :default-size="52" :min-size="35">
            <div class="lanhu-pane">
              <div class="lanhu-pane-head">
                <div class="lanhu-pane-head-row">
                  <span class="lanhu-pane-title">可选目录树 ({{ catalog.pages.length }})</span>
                  <div class="lanhu-pane-actions">
                    <SButton size="sm" variant="outline" title="勾选全部非废弃页面" :disabled="busy" @click="selectActivePages">全选有效</SButton>
                    <SButton size="sm" variant="pure" :disabled="busy" @click="selectAllPages">全选</SButton>
                  </div>
                </div>
                <SInput v-model="treeFilter" size="sm" placeholder="筛选目录或页面…" :control-props="{ 'aria-label': '筛选蓝湖目录' }" clearable />
              </div>
              <div class="lanhu-pane-body">
                <DesktopPaneEmpty v-if="!treeItems.length" description="没有匹配的目录或页面" />
                <STree
                  v-else
                  v-model:expanded="effectiveExpandedKeys"
                  :items="treeItems"
                  multiple
                  :disabled="busy"
                >
                  <template #item="{ item }">
                    <STreeItem :value="item.value" :level="item.level" disabled-select disabled-toggle>
                      <div class="lanhu-tree-row" :style="{ paddingInlineStart: `${(item.level - 1) * 1.1}rem` }">
                        <button
                          v-if="item.data.isFolder"
                          type="button"
                          class="lanhu-expand-btn"
                          :aria-label="effectiveExpandedKeys.includes(item.value) ? '收起目录' : '展开目录'"
                          @click.stop="toggleNodeExpanded(item.value)"
                        >{{ effectiveExpandedKeys.includes(item.value) ? '▾' : '▸' }}</button>
                        <span v-else class="lanhu-expand-spacer" />
                        <SCheckbox
                          :model-value="isNodeChecked(item.data)"
                          :indeterminate="isNodeIndeterminate(item.data)"
                          shape="square"
                          size="sm"
                          :ui="{ control: 'lanhu-checkbox-box' }"
                          :disabled="busy"
                          :aria-label="item.data.label"
                          @click.stop
                          @update:model-value="() => toggleNodeSelection(item.data)"
                        />
                        <span
                          class="lanhu-tree-label"
                          :title="item.data.label"
                          @click.stop="item.data.isFolder ? toggleNodeExpanded(item.value) : toggleNodeSelection(item.data)"
                        >{{ item.data.label }}</span>
                        <span v-if="item.data.isFolder" class="lanhu-tree-count">{{ item.data.leafCount }}</span>
                        <STag v-if="item.data.page?.syncedAt" color="primary" variant="soft" size="sm"
                          :title="`最后更新：${formatFullSyncTime(item.data.page.syncedAt)}`">已同步</STag>
                      </div>
                    </STreeItem>
                  </template>
                </STree>
              </div>
            </div>
          </SSplitterPanel>

          <SSplitterResizeHandle with-handle />

          <SSplitterPanel :default-size="48" :min-size="32">
            <div class="lanhu-pane">
              <div class="lanhu-pane-head">
                <div class="lanhu-pane-head-row">
                  <span class="lanhu-pane-title">已选页面 ({{ selectedPages.length }})</span>
                  <div class="lanhu-pane-actions">
                    <SButton v-if="selectedPages.length" size="sm" variant="pure" :disabled="busy" @click="clearSelection">清空</SButton>
                  </div>
                </div>
                <SInput v-model="selectedFilter" size="sm" placeholder="筛选已选目录或页面…" :control-props="{ 'aria-label': '筛选已选目录或页面' }" clearable />
              </div>
              <div class="lanhu-pane-body">
                <DesktopPaneEmpty v-if="!selectedPages.length" description="请在左侧勾选需要拉取的目录或页面" />
                <DesktopPaneEmpty v-else-if="!selectedTreeItems.length" description="没有匹配的已选页面" />
                <STree v-else v-model:expanded="selectedExpandedKeys" :items="selectedTreeItems" :disabled="busy" aria-label="已选目录或页面">
                  <template #item="{ item, expanded }">
                    <STreeItem :value="item.value" :level="item.level" disabled-select :disabled-toggle="!item.data.isFolder || Boolean(selectedFilter.trim())">
                      <div class="lanhu-tree-row" :style="{ paddingInlineStart: `${(item.level - 1) * 1.1}rem` }">
                        <button
                          v-if="item.data.isFolder"
                          type="button"
                          class="lanhu-expand-btn"
                          :aria-label="item.data.label"
                          :aria-expanded="expanded.includes(item.value)"
                          :disabled="busy || Boolean(selectedFilter.trim())"
                        >{{ expanded.includes(item.value) ? '▾' : '▸' }}</button>
                        <span v-else class="lanhu-expand-spacer" />
                        <span class="lanhu-tree-label" :title="item.data.page?.title ?? item.data.label">{{ item.data.label }}</span>
                        <span v-if="item.data.isFolder" class="lanhu-tree-count">{{ item.data.leafCount }}</span>
                        <div v-else-if="item.data.page" class="lanhu-pane-actions">
                          <STag v-if="item.data.page.syncedAt" color="primary" variant="soft" size="sm"
                            :title="`最后更新：${formatFullSyncTime(item.data.page.syncedAt)}`">已同步</STag>
                          <SButton v-if="item.data.page.syncedAt" size="sm" variant="pure" :disabled="busy" @click.stop="previewCachedPage(item.data.page)">预览</SButton>
                          <SButton size="sm" variant="pure" :disabled="busy" @click.stop="removeSelectedUrl(item.value)">移除</SButton>
                        </div>
                      </div>
                    </STreeItem>
                  </template>
                </STree>
              </div>
            </div>
          </SSplitterPanel>
        </SSplitterGroup>
      </template>

      <template v-else-if="lanhu && catalog?.pages.length && activeStep === 'preview'">
        <SSplitterGroup direction="horizontal" class="lanhu-transfer">
          <SSplitterPanel :default-size="36" :min-size="25">
            <div class="lanhu-pane">
              <div class="lanhu-pane-head">
                <div class="lanhu-pane-head-row">
                  <span class="lanhu-pane-title">已同步页面 ({{ syncedPages.length }})</span>
                  <SButton size="sm" variant="outline" :disabled="busy" @click="activeStep = 'select'">继续选页</SButton>
                </div>
                <SInput v-model="syncedFilter" size="sm" placeholder="筛选已同步目录或页面…" :control-props="{ 'aria-label': '筛选已同步目录' }" clearable />
              </div>
              <div class="lanhu-pane-body">
                <DesktopPaneEmpty v-if="!syncedPages.length" description="尚未拉取任何页面，请先在「1. 选择目录」中勾选并拉取" />
                <DesktopPaneEmpty v-else-if="!syncedTreeItems.length" description="没有匹配的已同步页面" />
                <STree
                  v-else
                  v-model:expanded="effectivePreviewExpandedKeys"
                  :items="syncedTreeItems"
                  :disabled="busy"
                >
                  <template #item="{ item }">
                    <STreeItem :value="item.value" :level="item.level" disabled-select disabled-toggle>
                      <div
                        class="lanhu-tree-row"
                        :data-active="!item.data.isFolder && item.value === activePreviewUrl"
                        :style="{ paddingInlineStart: `${(item.level - 1) * 1.1}rem` }"
                        @click.stop="item.data.isFolder ? togglePreviewNodeExpanded(item.value) : (item.data.page && previewCachedPage(item.data.page))"
                      >
                        <button
                          v-if="item.data.isFolder"
                          type="button"
                          class="lanhu-expand-btn"
                          :aria-label="effectivePreviewExpandedKeys.includes(item.value) ? '收起目录' : '展开目录'"
                          @click.stop="togglePreviewNodeExpanded(item.value)"
                        >{{ effectivePreviewExpandedKeys.includes(item.value) ? '▾' : '▸' }}</button>
                        <span v-else class="lanhu-expand-spacer" />
                        <span class="lanhu-tree-label" :title="item.data.label">{{ item.data.label }}</span>
                        <span v-if="item.data.isFolder" class="lanhu-tree-count">{{ item.data.leafCount }}</span>
                        <template v-else-if="item.data.page">
                          <span v-if="item.data.page.syncedAt" class="lanhu-tree-time"
                            :title="`最后更新：${formatFullSyncTime(item.data.page.syncedAt)}`">{{ formatSyncTime(item.data.page.syncedAt) }}</span>
                          <span v-if="item.data.page.charCount != null" class="lanhu-tree-count lanhu-tree-chars">{{ item.data.page.charCount }} 字</span>
                        </template>
                      </div>
                    </STreeItem>
                  </template>
                </STree>
              </div>
            </div>
          </SSplitterPanel>

          <SSplitterResizeHandle with-handle />

          <SSplitterPanel :default-size="64" :min-size="40">
            <div class="lanhu-pane">
              <div class="lanhu-pane-head">
                <div class="lanhu-pane-head-row">
                  <span class="lanhu-pane-title">{{ activePreviewPage?.name || previewTitle || '解析内容预览' }}</span>
                  <div class="lanhu-pane-actions">
                    <span v-if="activePreviewPage?.syncedAt" class="lanhu-preview-updated"
                      :title="`最后更新：${formatFullSyncTime(activePreviewPage.syncedAt)}`">更新于 {{ formatSyncTime(activePreviewPage.syncedAt) }}</span>
                    <STag v-if="activePreviewPage?.charCount != null" color="primary" variant="soft" size="sm">
                      共 {{ activePreviewPage.charCount }} 字
                    </STag>
                    <SButton
                      v-if="activePreviewPage"
                      size="sm"
                      variant="outline"
                      @click="openPreviewPageUrl(activePreviewPage)"
                    >打开原页</SButton>
                  </div>
                </div>
                <SInput v-model="previewSearch" size="sm" placeholder="搜索当前页解析内容…" :control-props="{ 'aria-label': '搜索当前页解析内容' }" clearable />
              </div>
              <div class="lanhu-pane-body">
                <DesktopPaneEmpty v-if="!syncedPages.length || (!activePreviewPage && !preview)" description="点击左侧已同步页面即可查看解析后的原型正文" />
                <DesktopPaneEmpty v-else-if="activePreviewPage?.charCount !== 0 && !parsedPreviewBlocks.length" :description="previewSearch.trim() ? '当前页没有匹配的内容片段' : '该页面暂未提取到可见文本'" />
                <div v-else class="lanhu-preview-article">
                  <p v-for="(block, index) in parsedPreviewBlocks" :key="index" class="lanhu-preview-block">{{ block }}</p>
                </div>
              </div>
            </div>
          </SSplitterPanel>
        </SSplitterGroup>
      </template>

      <div v-if="!lanhu && preview" class="lanhu-preview-bar">
        <strong v-if="previewTitle" class="muted">{{ previewTitle }}</strong>
        <pre class="doc-preview" tabindex="0">{{ preview }}</pre>
      </div>

      <div v-if="lanhu && catalog?.pages.length" class="lanhu-dialog-footer">
        <template v-if="activeStep === 'select'">
          <span class="muted">已选 {{ selectedPages.length }} 页 · 已同步 {{ syncedTotal }} / {{ catalog.pages.length }} 页</span>
          <div class="inline-group">
            <SButton variant="ghost" size="sm" :disabled="busy" @click="emit('close')">关闭</SButton>
            <SButton v-if="syncedTotal > 0" variant="outline" size="sm" :disabled="busy" @click="activeStep = 'preview'; if (!activePreviewUrl && syncedPages[0]) previewCachedPage(syncedPages[0])">
              查看预览
            </SButton>
            <SButton v-if="!queue?.running && selectedPages.some(page => page.syncedAt !== undefined)" variant="outline" size="sm"
              :disabled="busy || remaining > 0" @click="pullSelected(true)">
              {{ remaining ? `刷新所选（${remaining} 分钟后）` : '刷新所选页面' }}
            </SButton>
            <SButton v-if="queue?.running" size="sm" variant="outline" @click="cancelQueue">停止队列 ({{ queue.completed }}/{{ queue.total }})</SButton>
            <SButton v-else size="sm" color="primary" :disabled="busy || selectedPages.length === 0 || selectionCooldown > 0" @click="pullSelected()">
              {{ selectionCooldown ? `${selectionCooldown} 分钟后可拉取` : `下一步：拉取所选 (${selectedPages.length})` }}
            </SButton>
          </div>
        </template>
        <template v-else>
          <span class="muted">共已同步 {{ syncedTotal }} / {{ catalog.pages.length }} 页 · 已保存本地分页缓存供 AI 读取</span>
          <div class="inline-group">
            <SButton variant="outline" size="sm" :disabled="busy" @click="activeStep = 'select'">返回选择目录</SButton>
            <SButton color="primary" size="sm" :disabled="busy" @click="emit('close')">完成</SButton>
          </div>
        </template>
      </div>
    </div>
  </SDialog>
</template>

<style scoped>
.doc-preview { max-block-size: 22vh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
