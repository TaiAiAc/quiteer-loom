<script setup lang="ts">
import { watch } from 'vue';
import { SButton, SDialog } from '@vean/ui';

export interface ConfirmationRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
}

const props = defineProps<{ request: ConfirmationRequest | null }>();
let opener: HTMLElement | null = null;
watch(() => props.request, open => {
  if (open && document.activeElement instanceof HTMLElement) opener = document.activeElement;
}, { flush: 'sync' });
function restoreOpener(event: Event) {
  if (opener?.isConnected) {
    event.preventDefault();
    opener.focus();
  }
}


const emit = defineEmits<{
  cancel: [];
  confirm: [];
}>();
</script>

<template>
  <SDialog
    @close-auto-focus="restoreOpener"
    :open="Boolean(request)"
    :title="request?.title"
    :description="request?.message"
    class="confirm-popup loom-dialog"
    is-alert
    @update:open="(open) => { if (!open) emit('cancel') }"
  >
    <template #footer>
      <SButton variant="pure" size="sm" @click="emit('cancel')">{{ request?.cancelLabel ?? '取消' }}</SButton>
      <SButton :color="request?.danger ? 'destructive' : 'primary'" :class="{ 'loom-primary-action': !request?.danger }" size="sm" @click="emit('confirm')">
        {{ request?.confirmLabel ?? '确认执行' }}
      </SButton>
    </template>
  </SDialog>
</template>
