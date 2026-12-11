<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { SButton, SCard, SSwitch, useTheme } from '@vean/ui';
import { dbGetStats, type DbStats } from '../composables/useShadowBridge';
import { formatBytes } from '../modules/pluginMarketplace';

defineProps<{
  projectRoot: string;
  version: string;
  notificationsEnabled: boolean;
  shortcutsEnabled: boolean;
  native: boolean;
  cacheBytes?: number;
}>();
const emit = defineEmits<{
  presets: []; onboard: [];
  notifications: [];
  shortcuts: [enabled: boolean];
  workspaces: [];
  update: [];
  copy: [value: string, label: string];
}>();

const { mode, setMode } = useTheme('DesktopSettings');
const themes = [
  { id: 'dark', label: 'Geist Dark 纯黑' },
  { id: 'light', label: 'Geist Light 极简白' },
  { id: 'auto', label: '跟随系统' },
] as const;
const sections = [
  { id: 'appearance', label: '通用与外观' },
  { id: 'workspace-paths', label: '工作区与路径' },
  { id: 'notifications', label: '通知与快捷键' },
  { id: 'storage', label: '缓存与隔离' },
  { id: 'software-update', label: '软件更新' },
];
const section = ref(sections[0].id);
const stats = ref<DbStats | null>(null);
const statsError = ref('');
onMounted(async () => {
  try { stats.value = await dbGetStats(); }
  catch (error) { statsError.value = String(error); }
});

function goTo(id: string) {
  section.value = id;
  const destination = document.getElementById(id);
  destination?.scrollIntoView({ block: 'start' });
  destination?.focus({ preventScroll: true });
}
</script>

<template>
  <div class="loom-settings">
    <nav aria-label="设置分类">
      <SButton v-for="item in sections" :key="item.id" variant="ghost" size="sm"
        :aria-current="section === item.id ? 'location' : undefined" @click="goTo(item.id)">{{ item.label }}</SButton>
    </nav>
    <div class="loom-settings-panels">
      <section id="appearance" tabindex="-1">
        <SCard split :scrollable="false" title="外观主题" title-as="h2" description="自定义 Quiteer Loom 的显示方式">
          <div class="loom-theme-options" role="group" aria-label="外观主题">
            <SButton v-for="item in themes" :key="item.id" variant="outline" :aria-pressed="mode === item.id" @click="setMode(item.id)">
              <span class="loom-theme-sample" :data-mode="item.id" aria-hidden="true"><i /><i /><i /></span>
              <span>{{ item.label }}</span>
            </SButton>
          </div>
          <div class="inline-group"><SButton variant="outline" size="sm" @click="emit('presets')">切换岗位预设</SButton>
            <SButton variant="ghost" size="sm" @click="emit('onboard')">重新引导</SButton></div>
        </SCard>
      </section>
      <section id="workspace-paths" tabindex="-1">
        <SCard split :scrollable="false" title="工作区与路径" title-as="h2">
          <div class="loom-settings-row">
            <div><strong>当前仓库</strong><code v-if="projectRoot">{{ projectRoot }}</code><small v-else>尚未选择工作区</small></div>
            <SButton size="sm" variant="outline" @click="emit('workspaces')">管理工作区</SButton>
          </div>
        </SCard>
      </section>
      <section id="notifications" tabindex="-1">
        <SCard split :scrollable="false" title="通知与快捷键" title-as="h2">
          <div class="loom-settings-row">
            <div><strong>系统通知</strong><small>在诊断与工作区操作完成时接收桌面通知</small></div>
            <SSwitch :model-value="notificationsEnabled" :control-props="{ 'aria-label': '系统通知' }" @update:model-value="emit('notifications')" />
          </div>
          <div class="loom-settings-row">
            <div><strong>全局命令面板 <kbd>Ctrl+K</kbd></strong><small>在工作台任意页面呼出命令面板</small></div>
            <SSwitch :model-value="shortcutsEnabled" :control-props="{ 'aria-label': '全局命令快捷键' }" @update:model-value="emit('shortcuts', $event)" />
          </div>
        </SCard>
      </section>
      <section id="storage" tabindex="-1">
        <SCard split :scrollable="false" title="零侵入影子存储" title-as="h2">
          <div class="loom-settings-row"><div><strong>工具链缓存路径</strong><code>~/.cache/shadow-toolchain</code></div></div>
          <div class="loom-settings-row"><div><strong>应用配置路径</strong><code>~/.config/quiteer-loom</code></div></div>
          <div v-if="stats" class="loom-settings-row">
            <div><strong>本机状态数据库 · {{ formatBytes(stats.sizeBytes) }}</strong><code>{{ stats.path }}</code></div>
            <SButton variant="outline" size="sm" @click="emit('copy', stats.path, '数据库路径')">复制路径</SButton>
          </div>
          <div v-if="cacheBytes !== undefined" class="loom-settings-row"><span>插件影子缓存</span><span>{{ formatBytes(cacheBytes) }}</span></div>
          <p v-if="statsError" role="alert">{{ statsError }}</p>
        </SCard>
      </section>
      <section id="software-update" tabindex="-1">
        <SCard split :scrollable="false" title="软件更新" title-as="h2">
          <div class="loom-settings-row">
            <div><strong>工作台版本 {{ version }}</strong><small v-if="!native">请在桌面应用中检查更新</small></div>
            <SButton class="loom-primary-action" size="sm" :disabled="!native" @click="emit('update')">检查更新</SButton>
          </div>
        </SCard>
      </section>
    </div>
  </div>
</template>
