<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { SButton, SIcon } from '@vean/ui';
import { activePaletteCommand } from '../modules/palette-selection';
import ModalLayer from './ModalLayer.vue';
import { pluginIcon } from './plugins/pluginIcons';

export interface PaletteCommand {
  id: string;
  group: '快捷操作' | '切换页面' | '插件' | '未启用插件（回车前往开启）';
  label: string;
  icon: string;
  keywords?: string;
}

const props = defineProps<{ commands: PaletteCommand[]; version: string }>();
const emit = defineEmits<{ dismiss: []; execute: [id: string] }>();
const id = useId();
const query = ref('');
const selectedId = ref<string>();
const groups = ['快捷操作', '切换页面', '插件', '未启用插件（回车前往开启）'] as const;
const matches = computed(() => {
  const term = query.value.trim().toLowerCase();
  return props.commands.filter(command => (term || command.group !== '未启用插件（回车前往开启）') && (command.label + ' ' + (command.keywords ?? '')).toLowerCase().includes(term));
});
const active = computed(() => activePaletteCommand(query.value, matches.value, selectedId.value));
const optionId = (command: PaletteCommand) => id + '-' + command.id;

watch(query, () => { selectedId.value = undefined; }, { flush: 'sync' });

function move(event: KeyboardEvent, step: number) {
  if (event.isComposing || !matches.value.length) return;
  event.preventDefault();
  const items = matches.value;
  const current = active.value;
  const index = current ? (items.indexOf(current) + step + items.length) % items.length : step > 0 ? 0 : items.length - 1;
  const item = items[index];
  selectedId.value = item.id;
  document.getElementById(optionId(item))?.scrollIntoView({ block: 'nearest' });
}

function execute(event: KeyboardEvent) {
  if (event.isComposing) return;
  event.preventDefault();
  if (active.value) emit('execute', active.value.id);
}
</script>

<template>
  <ModalLayer class="command-layer" aria-label="命令面板" @dismiss="emit('dismiss')">
    <div class="command-search">
      <SIcon :icon="pluginIcon('lucide:search')" aria-hidden="true" />
      <input v-model="query" autofocus role="combobox" aria-label="搜索命令" aria-expanded="true"
        :aria-controls="id" :aria-activedescendant="active ? optionId(active) : undefined"
        autocomplete="off" placeholder="输入命令、插件名或页面跳转…"
        @keydown.down="move($event, 1)" @keydown.up="move($event, -1)" @keydown.enter="execute" />
      <SButton variant="outline" size="xs" aria-label="关闭命令面板" @click="emit('dismiss')">Esc</SButton>
    </div>
    <div :id="id" role="listbox" aria-label="可用命令" class="command-results">
      <template v-for="group in groups" :key="group">
        <div v-if="matches.some(item => item.group === group)" role="group" :aria-label="group">
          <div class="command-group-title" aria-hidden="true">{{ group }}</div>
          <div v-for="item in matches.filter(command => command.group === group)" :id="optionId(item)" :key="item.id"
            role="option" :aria-selected="active?.id === item.id" class="command-result" :class="{ muted: item.group.startsWith('未启用') || item.label.endsWith('已隔离') }"
            @mousedown.prevent @click="emit('execute', item.id)">
            <SIcon :icon="pluginIcon(item.icon)" aria-hidden="true" />
            <span>{{ item.label }}</span><kbd v-if="active?.id === item.id" aria-hidden="true">↵</kbd>
          </div>
        </div>
      </template>
    </div>
    <p v-if="!matches.length" class="command-empty" role="status">没有符合条件的命令。</p>
    <footer class="command-footer"><span>↑ ↓ 选择 · ↵ 执行 · Esc 关闭</span><span>Quiteer Loom {{ version }}</span></footer>
  </ModalLayer>
</template>
