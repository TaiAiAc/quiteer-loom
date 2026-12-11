<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { SButton, SPopover } from '@vean/ui';
interface Tab { id: string; label: string; notice?: string }
const props = defineProps<{ tabs: Tab[]; active: string; pins: string[] }>();
const emit = defineEmits<{ navigate: [id: string]; arrange: [id: string, action: 'pin' | 'left' | 'right'] }>();
const container = ref<HTMLElement>();
const ruler = ref<HTMLElement>();
const width = ref(0);
const widths = ref<number[]>([]);
const menu = ref('');
const moreOpen = ref(false);
let observer: ResizeObserver;
onMounted(() => {
  observer = new ResizeObserver(() => {
    width.value = container.value!.clientWidth;
    widths.value = Array.from(ruler.value!.children, el => el.getBoundingClientRect().width);
  });
  observer.observe(container.value!);
  observer.observe(ruler.value!);
});
onBeforeUnmount(() => observer?.disconnect());
const visible = computed(() => {
  const tabs = props.tabs;
  const sizes = tabs.map((_, i) => widths.value[i] ?? 80);
  if (sizes.reduce((a, b) => a + b, 0) <= width.value) return tabs;
  let room = width.value - 80;
  const fit = tabs.filter((tab, i) => {
    room -= sizes[i];
    return room >= 0 || props.pins.includes(tab.id);
  });
  const active = tabs.find(t => t.id === props.active);
  if (active && !fit.includes(active)) {
    while (fit.length && !props.pins.includes(fit[fit.length - 1].id) &&
      fit.reduce((sum, t) => sum + sizes[tabs.indexOf(t)], sizes[tabs.indexOf(active)] + 80) > width.value) fit.pop();
    fit.push(active);
  }
  return fit;
});
const hidden = computed(() => props.tabs.filter(tab => !visible.value.includes(tab)));
</script>
<template>
  <div ref="container" class="dynamic-tabs">
    <div ref="ruler" class="tab-ruler" aria-hidden="true" inert>
      <SButton v-for="tab in tabs" :key="tab.id" variant="ghost" size="sm" class="loom-nav-item">{{ tab.label }}<i v-if="tab.notice" /></SButton>
    </div>
    <SPopover v-for="tab in visible" :key="tab.id" :open="menu === tab.id" @update:open="v => { if (!v) menu = '' }">
      <template #trigger>
        <SButton variant="ghost" size="sm" class="loom-nav-item" :aria-current="active === tab.id ? 'page' : undefined"
          @click="emit('navigate', tab.id)" @contextmenu.prevent="menu = tab.id" @keydown.shift.f10.prevent="menu = tab.id">
          {{ tab.label }}<i v-if="tab.notice" :aria-label="tab.notice" :title="tab.notice" />
        </SButton>
      </template>
      <SButton v-for="action in (['pin','left','right'] as const)" :key="action" size="sm" variant="ghost" @click="emit('arrange', tab.id, action); menu = ''">
        {{ action === 'pin' ? (pins.includes(tab.id) ? '取消固定' : '固定到最前') : action === 'left' ? '左移' : '右移' }}
      </SButton>
    </SPopover>
    <SPopover v-if="hidden.length" v-model:open="moreOpen">
      <template #trigger><SButton size="sm" variant="ghost">+{{ hidden.length }} 更多 ▾</SButton></template>
      <div v-for="tab in hidden" :key="tab.id" class="inline-group">
        <SButton size="sm" @click="moreOpen = false; emit('navigate', tab.id)">{{ tab.label }} {{ tab.notice }}</SButton>
        <SButton size="sm" variant="ghost" @click="emit('arrange', tab.id, 'pin')">固定到最前</SButton>
        <SButton size="sm" variant="ghost" @click="emit('arrange', tab.id, 'left')">左移</SButton>
        <SButton size="sm" variant="ghost" @click="emit('arrange', tab.id, 'right')">右移</SButton>
      </div>
    </SPopover>
  </div>
</template>
<style scoped>
.dynamic-tabs { position:relative; display:flex; align-items:center; min-width:0; flex:1; height:100%; }
.tab-ruler { position:fixed; inset-inline-start:0; display:flex; width:max-content; visibility:hidden; pointer-events:none; height:44px; }
i { width:6px; height:6px; border-radius:50%; background:var(--loom-muted); }
</style>
