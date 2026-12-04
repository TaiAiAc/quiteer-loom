<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import {
  SAlert,
  SButton,
  SCheckbox,
  SDialog,
  SEmpty,
  SInput,
  SList,
  SListItem,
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
  type WorkspaceSourceItem,
} from '../composables/useShadowBridge';

const props = defineProps<{ projectRoot: string; source: WorkspaceSourceItem; autoSync?: boolean }>();
const emit = defineEmits<{
  close: [];
  requestConfirm: [value: { title: string; message: string; danger: boolean; confirmLabel: string; onConfirm: () => Promise<void> }];
}>();
const status = ref('');
const preview = ref('');
const previewTitle = ref('');
const error = ref('');
const busy = ref(false);
const lanhu = computed(() => props.source.kind === 'lanhu');
const catalog = ref<LanhuCatalogState | null>(null);
const selectedUrls = ref<string[]>([]);
const expandedKeys = ref<string[]>([]);
const treeFilter = ref('');
const selectedFilter = ref('');
const activeStep = ref<'select' | 'preview'>('select');
const activePreviewUrl = ref('');
const previewSearch = ref('');
const nextPullAt = ref(0);
const now = ref(Date.now());
const remaining = computed(() => Math.max(0, Math.ceil((nextPullAt.value - now.value) / 60000)));
let disposed = false;
let timer: ReturnType<typeof setTimeout>;
function updateDeadline(value = 0) {
  clearTimeout(timer);
  if (disposed) return;
  nextPullAt.value = value;
  now.value = Date.now();
  if (value > now.value) timer = setTimeout(() => updateDeadline(value), Math.min(60000, value - now.value));
}
onUnmounted(() => { disposed = true; clearTimeout(timer); });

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

const treeItems = computed<LanhuTreeNode[]>(() => {
  const pages = catalog.value?.pages ?? [];
  const term = treeFilter.value.trim().toLowerCase();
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
});

const effectiveExpandedKeys = computed<string[]>({
  get: () => {
    if (treeFilter.value.trim()) {
      const allFolders: string[] = [];
      const walk = (nodes: LanhuTreeNode[]) => {
        for (const node of nodes) {
          if (node.isFolder) {
            allFolders.push(node.value);
            if (node.children) walk(node.children);
          }
        }
      };
      walk(treeItems.value);
      return allFolders;
    }
    return expandedKeys.value;
  },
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

const filteredSelectedPages = computed(() => {
  const term = selectedFilter.value.trim().toLowerCase();
  return selectedPages.value
    .filter(p => !term || p.title.toLowerCase().includes(term))
    .map(p => {
      const parts = p.title.split(' / ').map(s => s.trim()).filter(Boolean);
      return {
        ...p,
        name: parts.length > 1 ? parts[parts.length - 1] : p.title,
        folderPath: parts.length > 1 ? parts.slice(0, -1).join(' / ') : '',
      };
    });
});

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

async function loadCatalog(syncNow = false) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  if (syncNow) status.value = '正在拉取蓝湖目录树…';
  try {
    const res = await manageLanhuCatalog(props.projectRoot, props.source.alias, syncNow ? 'sync' : 'get');
    catalog.value = res.catalog ?? null;
    if (res.catalog) {
      selectedUrls.value = [...res.catalog.selectedUrls];
      initExpandedFolders(res.catalog.pages);
    }
    updateDeadline(res.nextPullAt);
    status.value = res.compactText;
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
}

async function pullSelected() {
  if (busy.value || selectedPages.value.length === 0 || selectedPages.value.length > 30) return;
  busy.value = true;
  error.value = '';
  const count = selectedPages.value.length;
  status.value = count > 10
    ? `正在按低频节流拉取已勾选的 ${count} 个页面（自动控频防风控，请稍候）…`
    : `正在批量拉取已勾选的 ${count} 个页面…`;
  try {
    const urls = selectedPages.value.map(p => p.url);
    const res = await manageLanhuCatalog(props.projectRoot, props.source.alias, 'pull', { selectedUrls: urls });
    if (res.catalog) {
      catalog.value = res.catalog;
      selectedUrls.value = [...res.catalog.selectedUrls];
    }
    updateDeadline(res.nextPullAt);
    status.value = res.compactText;
    if (res.pulledCount && res.pulledCount > 0 && res.catalog) {
      const firstSynced = res.catalog.pages.find(p => urls.includes(p.url) && p.syncedAt);
      if (firstSynced) {
        activeStep.value = 'preview';
        await previewCachedPage(firstSynced);
      }
    }
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
}

async function previewCachedPage(page: LanhuCatalogPage) {
  error.value = '';
  activePreviewUrl.value = page.url;
  activeStep.value = 'preview';
  try {
    const res = await manageLanhuCatalog(props.projectRoot, props.source.alias, 'page', { pageUrl: page.url });
    previewTitle.value = res.page?.title ?? page.title;
    preview.value = res.page?.body || '该页面暂未提取到可见正文文本。';
  } catch (e) {
    error.value = String(e);
  }
}

async function openPreviewPageUrl(url: string) {
  try {
    await openWorkspaceSourceLink(url);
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
      status.value = result.compactText;
      if (action === 'finish') updateDeadline(0);
    }
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
  if (lanhu.value && action === 'finish' && !error.value && (!catalog.value || !catalog.value.pages.length)) {
    await loadCatalog(true);
  }
}

function forget() {
  emit('requestConfirm', { title: '清除本站登录？', message: '此工作区中同一站点的链接都将需要重新登录。',
    danger: true, confirmLabel: '清除登录', onConfirm: () => run('forget') });
}

onMounted(async () => {
  await run('status');
  if (lanhu.value) {
    await loadCatalog(false);
    if (!error.value && (!catalog.value || !catalog.value.pages.length) && (props.autoSync || status.value.includes('已保存'))) {
      await loadCatalog(true);
    }
  }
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
          <SButton v-if="status === '等待完成登录'" variant="outline" size="sm" :disabled="busy" @click="run('finish')">完成登录</SButton>
          <SButton v-if="status.includes('已保存')" variant="ghost" size="sm" :disabled="busy" @click="forget">清除登录</SButton>
        </div>
      </div>

      <SAlert v-if="error" color="destructive" :description="error" role="alert" />

      <template v-if="lanhu && catalog?.pages.length && activeStep === 'select'">
        <SAlert v-if="selectedPages.length > 30" color="warning" variant="soft"
          :description="`为避免触发蓝湖风控，单次最多拉取 30 个页面（当前已选 ${selectedPages.length} 页），请先精简勾选或分批拉取。`" />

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
                <div v-if="!treeItems.length" class="lanhu-pane-empty">
                  <SEmpty size="sm" description="没有匹配的目录或页面" />
                </div>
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
                        <STag v-if="item.data.page?.syncedAt" color="primary" variant="soft" size="sm">已同步</STag>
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
                <SInput v-model="selectedFilter" size="sm" placeholder="筛选已选页面…" :control-props="{ 'aria-label': '筛选已选页面' }" clearable />
              </div>
              <div class="lanhu-pane-body">
                <div v-if="!selectedPages.length" class="lanhu-pane-empty">
                  <SEmpty size="sm" description="请在左侧勾选需要拉取的目录或页面" />
                </div>
                <div v-else-if="!filteredSelectedPages.length" class="lanhu-pane-empty">
                  <SEmpty size="sm" description="没有匹配的已选页面" />
                </div>
                <SList v-else size="sm">
                  <SListItem v-for="page in filteredSelectedPages" :key="page.url">
                    <div class="lanhu-selected-row">
                      <div class="lanhu-selected-meta" :title="page.title">
                        <span class="lanhu-selected-name">{{ page.name }}</span>
                        <span v-if="page.folderPath" class="lanhu-selected-path">{{ page.folderPath }}</span>
                      </div>
                      <div class="lanhu-pane-actions">
                        <STag v-if="page.syncedAt" color="primary" variant="soft" size="sm">已同步</STag>
                        <SButton v-if="page.syncedAt" size="sm" variant="pure" :disabled="busy" @click="previewCachedPage(page)">预览</SButton>
                        <SButton size="sm" variant="pure" :disabled="busy" @click="removeSelectedUrl(page.url)">移除</SButton>
                      </div>
                    </div>
                  </SListItem>
                </SList>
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
              </div>
              <div class="lanhu-pane-body">
                <div v-if="!syncedPages.length" class="lanhu-pane-empty">
                  <SEmpty size="sm" description="尚未拉取任何页面，请先在「1. 选择目录」中勾选并拉取" />
                </div>
                <div v-else class="section-stack">
                  <button
                    v-for="page in syncedPages"
                    :key="page.url"
                    type="button"
                    class="lanhu-preview-nav-item"
                    :data-active="page.url === activePreviewUrl"
                    @click="previewCachedPage(page)"
                  >
                    <span class="lanhu-selected-name">{{ page.name }}</span>
                    <span class="lanhu-selected-path">
                      {{ page.folderPath || '根目录' }} · {{ page.charCount ?? 0 }} 字
                    </span>
                  </button>
                </div>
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
                    <STag v-if="activePreviewPage?.charCount != null" color="primary" variant="soft" size="sm">
                      共 {{ activePreviewPage.charCount }} 字
                    </STag>
                    <SButton
                      v-if="activePreviewPage"
                      size="sm"
                      variant="outline"
                      @click="openPreviewPageUrl(activePreviewPage.url)"
                    >打开原页</SButton>
                  </div>
                </div>
                <SInput v-model="previewSearch" size="sm" placeholder="搜索当前页解析内容…" :control-props="{ 'aria-label': '搜索当前页解析内容' }" clearable />
              </div>
              <div class="lanhu-pane-body">
                <div v-if="!syncedPages.length || (!activePreviewPage && !preview)" class="lanhu-pane-empty">
                  <SEmpty size="sm" description="点击左侧已同步页面即可查看解析后的原型正文" />
                </div>
                <div v-else-if="!parsedPreviewBlocks.length" class="lanhu-pane-empty">
                  <SEmpty size="sm" :description="previewSearch.trim() ? '当前页没有匹配的内容片段' : '该页面暂未提取到可见文本'" />
                </div>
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
            <SButton size="sm" color="primary" :disabled="busy || selectedPages.length === 0 || selectedPages.length > 30 || remaining > 0" @click="pullSelected">
              {{ remaining ? `${remaining} 分钟后可拉取` : selectedPages.length > 30 ? `超出上限 (${selectedPages.length}/30)` : `下一步：拉取所选 (${selectedPages.length})` }}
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
