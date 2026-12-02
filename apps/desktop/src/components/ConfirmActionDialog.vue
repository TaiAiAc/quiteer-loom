<script setup lang="ts">
import { SButton, SDialog } from '@vean/ui';

export interface ConfirmationRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
}

defineProps<{ request: ConfirmationRequest | null }>();

const emit = defineEmits<{
  cancel: [];
  confirm: [];
}>();
</script>

<template>
  <SDialog
    :open="Boolean(request)"
    :title="request?.title"
    :description="request?.message"
    class="confirm-popup"
    is-alert
    @update:open="(open) => { if (!open) emit('cancel') }"
  >
    <template #footer>
      <SButton variant="pure" size="sm" @click="emit('cancel')">{{ request?.cancelLabel ?? '取消' }}</SButton>
      <SButton :color="request?.danger ? 'destructive' : 'primary'" size="sm" @click="emit('confirm')">
        {{ request?.confirmLabel ?? '确认执行' }}
      </SButton>
    </template>
  </SDialog>
</template>
