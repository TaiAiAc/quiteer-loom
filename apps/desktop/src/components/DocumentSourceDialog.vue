<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { SAlert, SButton, SDialog } from '@vean/ui';
import { inspectWorkspaceDocument, type WorkspaceSourceItem } from '../composables/useShadowBridge';

const props = defineProps<{ projectRoot: string; source: WorkspaceSourceItem }>();
const emit = defineEmits<{
  close: [];
  requestConfirm: [value: { title: string; message: string; danger: boolean; confirmLabel: string; onConfirm: () => Promise<void> }];
}>();
const status = ref('');
const preview = ref('');
const error = ref('');
const busy = ref(false);
const lanhu = computed(() => props.source.kind === 'lanhu');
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
async function run(action: 'read' | 'refresh' | 'start' | 'finish' | 'status' | 'forget') {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  if (action === 'read' || action === 'forget') preview.value = '';
  try {
    const result = await inspectWorkspaceDocument(props.projectRoot, props.source.alias, action);
    if (action === 'read' || action === 'refresh') {
      preview.value = result.compactText;
      updateDeadline(result.nextPullAt);
    } else {
      status.value = result.compactText;
      if (action === 'finish') updateDeadline(0);
    }
  } catch (e) {
    error.value = String(e);
    if (lanhu.value && action === 'refresh') {
      try {
        const saved = await inspectWorkspaceDocument(props.projectRoot, props.source.alias, 'read');
        preview.value = saved.compactText;
        updateDeadline(saved.nextPullAt);
      } catch { preview.value = ''; }
    }
  }
  finally { busy.value = false; }
}
function forget() {
  emit('requestConfirm', { title: '清除本站登录？', message: '此工作区中同一站点的链接都将需要重新登录。',
    danger: true, confirmLabel: '清除登录', onConfirm: () => run('forget') });
}
onMounted(async () => { await run('status'); if (lanhu.value) await run('read'); });
</script>

<template>
  <SDialog :open="true" :title="source.label" :description="source.purpose || source.url" @update:open="open => { if (!open) emit('close') }">
    <div class="section-stack" :aria-busy="busy">
      <span class="muted" role="status">{{ busy ? '处理中…' : status === '等待完成登录' ? '请在独立浏览器中登录，保持窗口打开，再点击「完成登录」。' : status }}</span>
      <SAlert v-if="error" color="destructive" :description="error" role="alert" />
      <div class="inline-group">
        <SButton color="primary" size="sm" :disabled="busy" @click="run('read')">{{ lanhu ? '查看本地快照' : '试读文档' }}</SButton>
        <SButton v-if="lanhu" size="sm" :disabled="busy || remaining > 0" @click="run('refresh')">{{ remaining ? remaining + ' 分钟后可拉取' : '拉取最新' }}</SButton>
        <SButton variant="outline" size="sm" :disabled="busy" @click="run('start')">登录此站点</SButton>
        <SButton v-if="status === '等待完成登录'" variant="outline" size="sm" :disabled="busy" @click="run('finish')">完成登录</SButton>
        <SButton v-if="status.includes('已保存')" variant="ghost" size="sm" :disabled="busy" @click="forget">清除登录</SButton>
      </div>
      <pre v-if="preview" class="doc-preview" tabindex="0">{{ preview }}</pre>
    </div>
  </SDialog>
</template>

<style scoped>
.doc-preview { max-block-size: 45vh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
