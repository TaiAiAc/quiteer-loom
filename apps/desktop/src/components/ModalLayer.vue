<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

const emit = defineEmits<{ dismiss: [] }>();
const dialog = ref<HTMLDialogElement | null>(null);

onMounted(() => dialog.value?.showModal());
onBeforeUnmount(() => dialog.value?.close());

function wrapTab(event: KeyboardEvent): void {
  const stops = Array.from(dialog.value!.querySelectorAll<HTMLElement>(
    'button, input, select, textarea, a[href], [contenteditable="true"], [tabindex]',
  )).filter(el => el.tabIndex >= 0 || el.isContentEditable)
    .filter(el => !el.matches(':disabled') && !el.closest('[inert]') && el.getClientRects().length);
  const first = stops[0];
  const last = stops[stops.length - 1];
  const active = document.activeElement;
  if (!first || (event.shiftKey ? active === first : active === last) || !stops.includes(active as HTMLElement)) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}
</script>

<template>
  <dialog ref="dialog" class="modal-layer" @cancel.prevent="emit('dismiss')"
    @click.self="emit('dismiss')" @keydown.tab="wrapTab">
    <slot />
  </dialog>
</template>

<style scoped>
.modal-layer { margin: 0; width: 100%; height: 100%; max-width: none; max-height: none; border: 0; box-sizing: border-box; color: inherit; }
.modal-layer::backdrop { background: transparent; }
</style>
