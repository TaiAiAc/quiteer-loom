<script setup lang="ts">
import { pluginIcon } from './pluginIcons';
import { computed, nextTick, reactive, shallowRef, useId, useTemplateRef, watch } from 'vue';
import { SAlert, SButton, SEmpty, SIcon, SInput, SSheet, SSkeleton, SSwitch, STag } from '@vean/ui';
import type { ConfigField, PluginConfig, PluginDetails, PluginEntry } from '../../services/pluginMarketplaceApi';
import { PLUGIN_SECRET_MASK } from '@shadow/protocol';
import { formatBytes, inputType } from '../../modules/pluginMarketplace';

const props = defineProps<{
  plugin: PluginEntry;
  details?: PluginDetails;
  busy: boolean;
  doctorPending: boolean;
  error: string;
  initialView: 'doctor' | 'config';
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
const configHeading = useTemplateRef('configHeading');
const draft = reactive<PluginConfig>({});
const revealed = reactive<Record<string, boolean>>({});
const initialized = shallowRef(false);
const fieldError = shallowRef('');
const databaseTypes = [
  { value: 'postgres', label: 'PostgreSQL' },
  { value: 'mysql', label: 'MySQL' },
  { value: 'sqlite', label: 'SQLite' },
  { value: 'sqlserver', label: 'SQL Server' },
];
const configFields = computed(() => (props.details?.configSchema ?? []).map((field): ConfigField =>
  props.plugin.id === 'dbhub' && field.key === 'dbType' && field.type === 'string'
    ? { ...field, label: '数据库类型', type: 'select', options: databaseTypes }
    : field,
));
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

watch(() => props.details?.config, async config => {
  if (!config) return;
  for (const key of Object.keys(draft)) delete draft[key];
  for (const key of Object.keys(revealed)) delete revealed[key];
  Object.assign(draft, config);
  if (!initialized.value && props.initialView === 'config') {
    await nextTick();
    configHeading.value?.focus({ preventScroll: true });
  }
  initialized.value = true;
}, { immediate: true });

const dirty = computed(() => props.details?.configSchema.some(field =>
  draft[field.key] !== props.details?.config[field.key],
));

function updateValue(field: ConfigField, value: unknown) {
  fieldError.value = '';
  if (field.type === 'number') draft[field.key] = value == null || value === '' ? '' : Number(value);
  else if (field.type === 'boolean') draft[field.key] = Boolean(value);
  else draft[field.key] = String(value ?? '');
}

function save() {
  const config: PluginConfig = {};
  for (const field of configFields.value) {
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
  <SSheet open side="right" :title="plugin.name" :show-close="false" class="marketplace-drawer"
    :ui="{ header: 'marketplace-drawer-accessible-title', content: 'marketplace-drawer-content' }"
    @update:open="open => { if (!open) emit('close'); }">
    <template #default="{ close }">
      <header class="marketplace-drawer-header">
        <div class="marketplace-drawer-title">
          <span class="marketplace-icon"><SIcon :icon="pluginIcon(plugin.icon)" aria-hidden="true" /></span>
          <div class="marketplace-drawer-name">
            <strong>{{ plugin.name }}</strong>
            <div class="marketplace-tags">
              <STag size="md" color="secondary" variant="soft">v{{ plugin.version }}</STag>
              <STag size="md" color="primary" variant="soft">{{ plugin.category }}</STag>
              <STag v-if="plugin.recommended" size="md" color="primary" variant="soft">本项目推荐</STag>
            </div>
          </div>
        </div>
        <div class="marketplace-drawer-controls">
          <SSwitch size="sm" :model-value="plugin.enabled" :disabled="busy" :control-props="{ 'aria-label': `启用 ${plugin.name}` }"
            @update:model-value="value => emit('toggle', Boolean(value))" />
          <SButton type="button" variant="ghost" color="secondary" size="sm" aria-label="关闭插件详情" @click="close">
            <SIcon :icon="pluginIcon('lucide:x')" aria-hidden="true" />
          </SButton>
        </div>
      </header>
      <div class="marketplace-drawer-body">
        <SAlert v-if="error" color="destructive" title="插件操作失败" :description="error" role="alert" />
        <section class="marketplace-drawer-section" :aria-busy="doctorPending">
          <div class="marketplace-section-heading">
            <h3>环境体检</h3>
            <SButton size="sm" variant="outline" color="secondary" :disabled="busy || doctorPending" @click="emit('doctor')">
              <SIcon :icon="pluginIcon('lucide:refresh-cw')" aria-hidden="true" /> 重新体检
            </SButton>
          </div>
          <div v-if="doctorPending" class="marketplace-doctor-progress" role="status">
            <SSkeleton aria-hidden="true" class="marketplace-doctor-skeleton" />
            <small>正在检查插件运行环境…</small>
          </div>
          <p v-else-if="!plugin.doctor.length">{{ error ? '未能读取体检结果。' : '体检完成，无额外环境检查项。' }}</p>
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
          <form class="marketplace-drawer-section" :aria-labelledby="`${prefix}-config`" @submit.prevent="save">
            <div class="marketplace-section-heading">
              <h3 :id="`${prefix}-config`" ref="configHeading" tabindex="-1">插件配置</h3>
              <SButton v-if="configFields.length" type="submit" size="sm" color="primary" class="marketplace-save"
                :disabled="busy || !dirty">保存配置</SButton>
            </div>
            <p v-if="!details.configSchema.length">此插件无需额外配置。</p>
            <div v-for="field in configFields" :key="field.key" class="marketplace-field"
              :class="{ 'marketplace-field-switch': field.type === 'boolean' }">
              <div class="marketplace-field-label">
                <label :id="`${prefix}-${field.key}-label`" :for="`${prefix}-${field.key}`">{{ field.label }}</label>
                <small v-if="field.description" :id="`${prefix}-${field.key}-help`">{{ field.description }}</small>
              </div>
              <SSwitch v-if="field.type === 'boolean'" :name="field.key" size="sm" :disabled="busy"
                :control-props="{ id: `${prefix}-${field.key}`, 'aria-labelledby': `${prefix}-${field.key}-label`,
                  'aria-describedby': field.description ? `${prefix}-${field.key}-help` : undefined }"
                :model-value="Boolean(draft[field.key])" @update:model-value="value => updateValue(field, value)" />
              <select v-else-if="field.type === 'select'" :id="`${prefix}-${field.key}`" :name="field.key"
                class="marketplace-field-select" :disabled="busy" :required="field.required" :value="draft[field.key] ?? ''"
                :aria-describedby="field.description ? `${prefix}-${field.key}-help` : undefined"
                @change="updateValue(field, ($event.target as HTMLSelectElement).value)">
                <option value="" :disabled="field.required">请选择</option>
                <option v-if="draft[field.key] && !field.options.some(option => option.value === draft[field.key])"
                  :value="draft[field.key]" disabled>{{ draft[field.key] }}</option>
                <option v-for="option in field.options" :key="option.value" :value="option.value">{{ option.label }}</option>
              </select>
              <div v-else class="marketplace-row">
                <SInput class="marketplace-field-input" size="sm" :disabled="busy" :type="inputType(field, revealed[field.key])"
                  :model-value="String(draft[field.key] ?? '')"
                  :control-props="{ id: `${prefix}-${field.key}`, name: field.key, required: field.required,
                    'aria-describedby': field.description ? `${prefix}-${field.key}-help` : undefined,
                    autocomplete: field.type === 'string' && field.secret ? 'new-password' : 'off' }"
                  @update:model-value="value => updateValue(field, value)" />
                <SButton v-if="field.type === 'string' && field.secret" type="button" size="sm" variant="outline"
                  :aria-label="`${revealed[field.key] ? '隐藏' : '显示'}${field.label}`" :aria-pressed="Boolean(revealed[field.key])"
                  @click="revealed[field.key] = !revealed[field.key]">
                  <SIcon :icon="pluginIcon(revealed[field.key] ? 'lucide:eye-off' : 'lucide:eye')" aria-hidden="true" />
                </SButton>
              </div>
            </div>
            <SAlert v-if="fieldError" color="destructive" :title="fieldError" role="alert" />
          </form>

          <section class="marketplace-drawer-section">
            <div class="marketplace-section-heading">
              <h3>零侵入外置缓存</h3>
              <STag color="secondary" variant="soft" size="md">{{ formatBytes(plugin.cacheBytes) }}</STag>
            </div>
            <div v-if="details.cachePath" class="marketplace-command marketplace-cache-path">
              <code :title="details.cachePath">{{ details.cachePath }}</code>
              <SButton size="sm" variant="ghost" color="secondary" @click="emit('copy', details.cachePath, '缓存路径')">
                <SIcon :icon="pluginIcon('lucide:copy')" aria-hidden="true" /> 复制路径
              </SButton>
            </div>
            <SButton size="sm" variant="outline" color="secondary" :disabled="busy || !plugin.cacheBytes" @click="emit('clear')">一键清理缓存</SButton>
          </section>

          <section v-if="details.aiTools" class="marketplace-drawer-section">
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

          <section class="marketplace-drawer-section">
            <h3>声明能力</h3>
            <ul v-if="details.capabilities.length" class="marketplace-capabilities">
              <li v-for="tool in details.capabilities" :key="tool"><code>{{ tool }}</code></li>
            </ul>
            <p v-else>该插件未声明工具。</p>
          </section>
      </template>
    </div>
    </template>
  </SSheet>
</template>
