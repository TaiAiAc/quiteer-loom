<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Channel, invoke } from '@tauri-apps/api/core';
import { SButton, SDialog } from '@vean/ui';
import { isTauriRuntime } from '../composables/useShadowBridge';

type Phase = 'idle' | 'checking' | 'current' | 'unconfigured' | 'available' | 'downloading' | 'ready' | 'installing' | 'failed';
interface Release { status: 'current' | 'unconfigured' | 'available' | 'ready'; current: string; version?: string; notes?: string }
const phase = ref<Phase>('idle');
const release = ref<Release>();
const open = ref(false);
const issue = ref('');
const received = ref(0);
const total = ref(0);
const busy = computed(() => ['checking','downloading','installing'].includes(phase.value));
const label = computed(() => ({
  available: '发现新版本 ' + release.value?.version, ready: '重启更新', downloading: '正在下载更新', installing: '正在安装',
} as Partial<Record<Phase,string>>)[phase.value] || '软件更新');
async function check() {
  if (!isTauriRuntime()) { phase.value = 'unconfigured'; return; }
  if (busy.value) return;
  issue.value = '';
  phase.value = 'checking';
  try {
    release.value = await invoke<Release>('check_desktop_update');
    phase.value = release.value.status;
  } catch (e) { issue.value = String(e); phase.value = 'failed'; }
}
async function download() {
  if (!release.value?.version || busy.value) return;
  const version = release.value.version;
  issue.value = ''; received.value = total.value = 0;
  phase.value = 'downloading';
  const progress = new Channel<{received: number; total?: number}>();
  progress.onmessage = p => { received.value = p.received; total.value = p.total || 0; };
  try { await invoke('download_desktop_update', { version, progress }); phase.value = 'ready'; }
  catch (e) { issue.value = String(e); phase.value = 'available'; }
}
async function install() {
  if (phase.value !== 'ready') return;
  phase.value = 'installing'; issue.value = '';
  try { await invoke('restart_desktop_update', { version: release.value?.version }); }
  catch (e) { issue.value = String(e); phase.value = 'ready'; }
}
function show() {
  open.value = true;
  if (['idle','current','failed'].includes(phase.value)) void check();
}
const mb = (value: number) => (value / (1024 * 1024)).toFixed(1) + ' MB';
defineExpose({ show });
onMounted(() => void check());
</script>

<template>
  <SButton :variant="phase === 'available' || phase === 'ready' ? 'outline' : 'pure'" size="sm" @click="show">{{ label }}</SButton>
  <SDialog :open="open" title="Quiteer Loom 软件更新" :description="release ? '当前版本 ' + release.current : '检查正式发布版本'" @update:open="open = $event">
    <div class="update-status" role="status" aria-live="polite">
      <p v-if="phase === 'checking'">正在检查新版本…</p>
      <p v-else-if="phase === 'current'">你已在使用最新版本。</p>
      <p v-else-if="phase === 'unconfigured'">此构建未配置签名更新。可从官方发布页下载安装包。</p>
      <p v-else-if="phase === 'failed'">暂时无法检查更新，可以继续使用当前版本。</p>
      <template v-if="release?.version">
        <strong>版本 {{ release.version }}</strong>
        <p v-if="release.notes" class="release-notes">{{ release.notes }}</p>
        <p v-if="phase === 'available'">下载期间可以继续工作，准备好后再重启。</p>
        <template v-if="phase === 'downloading'">
          <p>正在下载 {{ mb(received) }}<span v-if="total"> / {{ mb(total) }}</span></p>
          <progress aria-label="更新包下载进度" :max="total || 1" :value="total ? received : undefined" />
        </template>
        <p v-if="phase === 'ready'">更新包已下载并通过签名校验。保存当前编辑后，点击「重启更新」完成安装。</p>
        <p v-if="phase === 'installing'">正在安装，应用将重新启动…</p>
      </template>
      <p v-if="issue" role="alert">{{ issue }}</p>
    </div>
    <template #footer>
      <SButton variant="pure" size="sm" @click="open = false">{{ phase === 'available' || phase === 'ready' ? '稍后再说' : '关闭' }}</SButton>
      <SButton v-if="phase === 'failed'" size="sm" @click="check">重试检查</SButton>
      <SButton v-if="phase === 'unconfigured' || phase === 'failed'" size="sm" @click="invoke('open_source_url', { url: 'https://github.com/TaiAiAc/quiteer-loom/releases/latest' })">官方发布页</SButton>
      <SButton v-if="phase === 'available' || (phase === 'ready' && issue)" color="primary" size="sm" @click="download">{{ issue ? '重新下载' : '下载更新' }}</SButton>
      <SButton v-if="phase === 'ready'" color="primary" size="sm" @click="install">重启更新</SButton>
    </template>
  </SDialog>
</template>

<style scoped>
.release-notes { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 14rem; overflow: auto; }
.update-status progress { width: 100%; }
</style>
