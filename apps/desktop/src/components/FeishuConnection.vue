<script setup lang="ts">
import { computed } from 'vue';
import { SAlert, SButton, SCard, SSeparator, STag } from '@vean/ui';
import type { FeishuProgress, FeishuSessionState } from '../composables/useShadowBridge';

export type FeishuAction = 'check' | 'bind' | 'logout' | 'install' | 'uninstall';
const props = defineProps<{
  session: FeishuSessionState; progress: FeishuProgress | null; action: FeishuAction | null; error: string;
}>();
defineEmits<{ bind: []; logout: []; install: []; uninstall: []; check: []; copy: [url: string]; open: [url: string] }>();
const installation = computed(() => props.session.cliInstallation);
const cliLabel = computed(() => {
  if (props.action === 'install') return '正在安装…';
  if (props.action === 'uninstall') return '正在卸载…';
  if (installation.value && props.session.cliInstalled === false) return '需要重新安装';
  if (installation.value?.source === 'managed') return '由工作台安装';
  if (installation.value?.source === 'npm') return '由 npm 全局安装';
  if (installation.value?.source === 'external') return '由其他工具安装';
  if (installation.value === null) return '未安装';
  return props.action === 'check' ? '正在检测…' : '等待检测';
});
const stepTitle = computed(() => {
  if (props.progress?.stage === 'install') return '正在安装飞书 CLI';
  if (props.progress?.stage === 'setup') return '第一步：在飞书确认创建或选择应用';
  if (props.progress?.stage === 'authorize') return '在飞书确认个人账号授权';
  return '正在检查飞书连接';
});
</script>

<template>
  <SCard :scrollable="false">
    <div class="record-row">
      <div class="section-stack">
        <h2 class="panel-title">飞书账号</h2>
        <div class="inline-group">
          <STag :color="session.loggedIn ? 'primary' : 'accent'" variant="soft" size="sm">
            {{ session.authMode === 'self-built' ? '自建应用已配置' :
              session.loggedIn ? `已绑定 · ${session.userName || '飞书用户'}` :
              session.cliInstalled ? '个人账号未绑定' : '账号状态待检测' }}
          </STag>
          <span v-if="!session.loggedIn" class="muted">点击绑定后，按飞书提示扫码或确认授权。首次使用会自动安装所需工具。</span>
        </div>
      </div>
      <div class="inline-group">
        <SButton color="primary" size="sm" :disabled="!!action" @click="$emit('bind')">
          {{ action === 'bind' ? '绑定中…' : session.loggedIn && session.authMode !== 'self-built' ? '重新授权' : '绑定飞书' }}
        </SButton>
        <SButton v-if="session.loggedIn" size="sm" variant="pure" :disabled="!!action" @click="$emit('logout')">退出登录</SButton>
      </div>
    </div>
    <div v-if="action === 'bind'" class="section-stack binding-progress" role="status" aria-live="polite">
      <strong>{{ stepTitle }}</strong>
      <template v-if="progress?.url">
        <img v-if="progress.qr" :src="progress.qr" width="160" height="160" alt="使用飞书扫描此授权二维码" />
        <div class="inline-group">
          <span class="muted">用飞书扫码，或打开授权页。确认后这里会自动更新。</span>
          <SButton variant="outline" size="sm" @click="$emit('open', progress.url)">打开授权页</SButton>
          <SButton variant="outline" size="sm" @click="$emit('copy', progress.url)">复制授权链接</SButton>
        </div>
      </template>
    </div>
    <SSeparator class="cli-separator" />
    <div class="record-row">
      <div class="section-stack cli-details">
        <div class="inline-group">
          <strong>飞书 CLI</strong>
          <span class="muted" role="status">{{ cliLabel }}</span>
        </div>
        <span v-if="installation?.source === 'external'" class="muted cli-path">请通过原安装工具卸载。安装位置为 <code>{{ installation.executable }}</code></span>
      </div>
      <div class="inline-group">
        <SButton v-if="installation === null || session.cliInstalled === false" size="sm" variant="outline" :disabled="!!action" @click="$emit('install')">安装飞书 CLI</SButton>
        <SButton v-if="installation && installation.source !== 'external'" size="sm" variant="outline" :disabled="!!action" @click="$emit('uninstall')">卸载飞书 CLI</SButton>
        <SButton size="sm" variant="pure" :disabled="!!action" @click="$emit('check')">重新检测</SButton>
      </div>
    </div>
    <SAlert v-if="error" class="binding-progress" color="warning" variant="soft" title="飞书连接提示" :description="error" />
  </SCard>
</template>

<style scoped>
.binding-progress { margin-block-start: 0.875rem; }
.cli-separator { margin-block: 0.875rem; }
.cli-details { min-width: 0; }
.cli-path { overflow-wrap: anywhere; }
</style>
