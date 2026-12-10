<script setup lang="ts">
import { pluginIcon } from './pluginIcons';
import { computed, onMounted, reactive, shallowRef, useId, useTemplateRef, watch } from 'vue';
import { SAlert, SButton, SEmpty, SIcon, SInput, SSegment, SSwitch, STag } from '@vean/ui';
import type { ConfigField, PluginConfig, PluginDetails, PluginEntry } from '../../services/pluginMarketplaceApi';
import { PLUGIN_SECRET_MASK } from '@shadow/protocol';
import { formatBytes, inputType } from '../../modules/pluginMarketplace';

const props = defineProps<{
  plugin: PluginEntry;
  details?: PluginDetails;
  busy: boolean;
  error: string;
}>();
const emit = defineEmits<{
  close: [];
  toggle: [enabled: boolean];
  doctor: [];
  save: [config: PluginConfig];
  clear: [];
  sync: [];
  copy: [value: string, label: string];
  retry: [];
}>();
const prefix = useId();
const pageHeading = useTemplateRef<HTMLElement>('pageHeading');
onMounted(() => pageHeading.value?.focus());
const draft = reactive<PluginConfig>({});
const revealed = reactive<Record<string, boolean>>({});
const fieldError = shallowRef('');
const checkState = {
  pass: { label: '通过', color: 'success', icon: 'lucide:circle-check' },
  warning: { label: '警告', color: 'warning', icon: 'lucide:circle-alert' },
  missing: { label: '缺失', color: 'destructive', icon: 'lucide:circle-x' },
} as const;
const toolState = {
  synced: { label: '已同步', color: 'success' },
  pending: { label: '待同步', color: 'warning' },
  unavailable: { label: '不可用', color: 'secondary' },
} as const;

watch(() => props.details?.config, config => {
  if (!config) return;
  for (const key of Object.keys(draft)) delete draft[key];
  for (const key of Object.keys(revealed)) delete revealed[key];
  Object.assign(draft, config);
}, { immediate: true });

const dirty = computed(() => props.details?.configSchema.some(field =>
  Object.hasOwn(draft, field.key) && draft[field.key] !== props.details?.config[field.key],
));

function updateValue(field: ConfigField, value: unknown) {
  fieldError.value = '';
  if (field.type === 'number') draft[field.key] = value == null || value === '' ? '' : Number(value);
  else if (field.type === 'boolean') draft[field.key] = Boolean(value);
  else draft[field.key] = String(value ?? '');
}

function save() {
  const config: PluginConfig = {};
  for (const field of props.details?.configSchema ?? []) {
    const value = draft[field.key];
    if (field.required && (value === undefined || (typeof value === 'string' && !value.trim()))) {
      fieldError.value = `请填写${field.label}。`;
      return;
    }
    if (field.type === 'number' && value !== undefined && value !== '') {
      if (typeof value !== 'number' || !Number.isFinite(value)
        || (field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) {
        fieldError.value = `${field.label}超出允许范围。`;
        return;
      }
    }
    if (field.type === 'string' && field.secret && value === PLUGIN_SECRET_MASK) continue;
    if (value !== undefined && value !== props.details?.config[field.key]) config[field.key] = value;
  }
  emit('save', config);
}
</script>

<template>
  <section class="marketplace-detail" aria-label="插件详情">
    <SButton type="button" size="sm" variant="ghost" class="marketplace-back" @click="emit('close')">← 返回插件列表</SButton>
    <div class="marketplace-detail-body">
      <header class="marketplace-detail-intro">
        <span class="marketplace-icon"><SIcon :icon="pluginIcon(plugin.icon)" aria-hidden="true" /></span>
        <div>
          <h1 ref="pageHeading" tabindex="-1">{{ plugin.name }}</h1>
          <div class="marketplace-tags">
            <STag size="md" color="secondary" variant="soft">v{{ plugin.version }}</STag>
            <STag size="md" color="secondary" variant="soft">{{ plugin.mode }}</STag>
            <STag v-if="plugin.recommended" size="md" color="primary" variant="soft">本项目推荐</STag>
          </div>
        </div>
        <SSwitch :model-value="plugin.enabled" :disabled="busy" :aria-label="`启用 ${plugin.name}`"
          @update:model-value="value => emit('toggle', Boolean(value))" />
      </header>

      <SAlert v-if="error" color="destructive" title="插件操作失败" :description="error" role="alert" />
      <section class="marketplace-detail-section">
        <div class="marketplace-section-heading">
          <h3>环境体检 <small>Doctor</small></h3>
          <SButton size="sm" variant="outline" color="secondary" :disabled="busy" @click="emit('doctor')">
            <SIcon :icon="pluginIcon('lucide:refresh-cw')" aria-hidden="true" /> 重新体检
          </SButton>
        </div>
        <SEmpty v-if="!plugin.doctor.length" size="sm" description="暂无环境检查项。" />
        <ul v-else class="marketplace-doctor">
          <li v-for="check in plugin.doctor" :key="check.id">
            <div class="marketplace-section-heading">
              <div class="marketplace-row">
                <SIcon :icon="pluginIcon(checkState[check.status].icon)" class="marketplace-check-icon" aria-hidden="true" />
                <strong>{{ check.label }}</strong><code v-if="check.version">{{ check.version }}</code>
              </div>
              <STag :color="checkState[check.status].color" variant="soft" size="md">{{ checkState[check.status].label }}</STag>
            </div>
            <small v-if="check.message">{{ check.message }}</small>
            <div v-if="check.installCommand" class="marketplace-command">
              <code>{{ check.installCommand }}</code>
              <SButton size="sm" variant="outline" color="secondary" @click="emit('copy', check.installCommand, '安装命令')">复制命令</SButton>
            </div>
          </li>
        </ul>
      </section>

      <div v-if="!details" class="marketplace-row" role="status">
        <span v-if="busy">正在读取插件配置…</span>
        <SButton v-else size="sm" variant="outline" color="secondary" @click="emit('retry')">重新读取配置</SButton>
      </div>
      <template v-else>
        <form class="marketplace-detail-section" @submit.prevent="save">
          <div class="marketplace-section-heading">
            <h2>配置与环境变量</h2>
            <SButton v-if="details.configSchema.length" type="submit" size="sm" color="primary" :disabled="busy || !dirty">保存配置</SButton>
          </div>
          <p v-if="!details.configSchema.length">此插件无需额外配置。</p>
          <div v-for="field in details.configSchema" :key="field.key" class="marketplace-field">
            <label :for="`${prefix}-${field.key}`">{{ field.label }}</label>
            <SSwitch v-if="field.type === 'boolean'" :id="`${prefix}-${field.key}`" :aria-label="field.label" :disabled="busy"
              :model-value="Boolean(draft[field.key])" @update:model-value="value => updateValue(field, value)" />
            <SSegment v-else-if="field.type === 'select'" :items="field.options" size="sm" :disabled="busy"
              :model-value="String(draft[field.key] ?? '')" :list-props="{ id: `${prefix}-${field.key}`, 'aria-label': field.label }"
              @update:model-value="value => updateValue(field, value)" />
            <div v-else class="marketplace-row">
              <SInput class="marketplace-field-input" size="sm" :disabled="busy" :type="inputType(field, revealed[field.key])"
                :model-value="String(draft[field.key] ?? '')"
                :control-props="{ id: `${prefix}-${field.key}`, required: field.required, autocomplete: field.type === 'string' && field.secret ? 'new-password' : 'off' }"
                @update:model-value="value => updateValue(field, value)" />
              <SButton v-if="field.type === 'string' && field.secret" type="button" size="sm" variant="outline"
                :aria-label="`${revealed[field.key] ? '隐藏' : '显示'}${field.label}`" :aria-pressed="Boolean(revealed[field.key])"
                @click="revealed[field.key] = !revealed[field.key]">
                <SIcon :icon="pluginIcon(revealed[field.key] ? 'lucide:eye-off' : 'lucide:eye')" aria-hidden="true" />
              </SButton>
            </div>
            <small v-if="field.description">{{ field.description }}</small>
          </div>
          <SAlert v-if="fieldError" color="destructive" :title="fieldError" role="alert" />
        </form>

        <section class="marketplace-detail-section">
          <div class="marketplace-section-heading">
            <h3>零侵入外置缓存</h3>
            <STag color="secondary" variant="soft" size="md">{{ formatBytes(plugin.cacheBytes) }}</STag>
          </div>
          <div v-if="details.cachePath" class="marketplace-command">
            <code>{{ details.cachePath }}</code>
            <SButton size="sm" variant="outline" color="secondary" @click="emit('copy', details.cachePath, '缓存路径')">复制路径</SButton>
          </div>
          <SButton size="sm" variant="outline" color="secondary" :disabled="busy || !plugin.cacheBytes" @click="emit('clear')">一键清理缓存</SButton>
        </section>

        <section v-if="details.aiTools" class="marketplace-detail-section">
          <div class="marketplace-section-heading">
            <h3>同步至 AI 工具</h3>
            <SButton size="sm" color="primary" :disabled="busy || !details.aiTools.some(tool => tool.status === 'pending')" @click="emit('sync')">立即同步配置</SButton>
          </div>
          <ul class="marketplace-sync-grid">
            <li v-for="tool in details.aiTools" :key="tool.name" class="marketplace-section-heading">
              {{ tool.name }}
              <STag :color="toolState[tool.status].color" variant="soft" size="md">{{ toolState[tool.status].label }}</STag>
            </li>
          </ul>
          <SEmpty v-if="!details.aiTools.length" size="sm" description="当前没有可同步的 AI 工具。" />
        </section>

        <section class="marketplace-detail-section">
          <h3>声明能力</h3>
          <ul v-if="details.capabilities.length" class="marketplace-capabilities">
            <li v-for="tool in details.capabilities" :key="tool"><code>{{ tool }}</code></li>
          </ul>
          <p v-else>该插件未声明工具。</p>
        </section>
      </template>
    </div>
  </section>
</template>
