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
    @click.self="event => { const box = dialog?.getBoundingClientRect(); if (box && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)) emit('dismiss') }"
    @keydown.tab="wrapTab">
    <slot />
  </dialog>
</template>

<style scoped>
.modal-layer {
  inline-size: min(40rem, calc(100vw - 2rem));
  max-block-size: calc(100dvh - 2rem);
  padding: 0;
  border: 1px solid var(--loom-dialog-line);
  border-radius: 12px;
  color: var(--loom-ink);
  background: var(--loom-panel);
  box-shadow: 0 24px 80px #0005;
}
.modal-layer::backdrop { background: rgb(0 0 0 / 48%); }
</style>
