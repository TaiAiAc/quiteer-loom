import { computed, onUnmounted, ref, watch, type Ref } from 'vue';
import { configureHarness, isTauriRuntime, type HarnessReport } from './useShadowBridge';

export function useAutoHarness(project: Ref<string>, disabled: Ref<string>, enabled: Readonly<Ref<boolean>>) {
  const report = ref<HarnessReport | null>(null);
  const error = ref('');
  const busy = ref(false);
  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  let latest = 0;
  function run(action: 'on' | 'off' | 'sync') {
    if (!isTauriRuntime() || !enabled.value) return;
    const target = project.value.trim();
    const groups = disabled.value;
    const generation = ++latest;
    busy.value = true;
    queue = queue.then(async () => {
      if (!enabled.value || target !== project.value.trim() || (action === 'sync' && generation !== latest)) return;
      try {
        const result = await configureHarness(action, target, groups);
        if (generation === latest) { report.value = result; error.value = ''; }
      } catch (e) { if (generation === latest) error.value = String(e); }
      finally { if (generation === latest) busy.value = false; }
    });
  }
  watch([project, disabled, enabled], ([target, , isEnabled], [previous]) => {
    clearTimeout(timer);
    if (!isEnabled || target !== previous) {
      latest++;
      report.value = null;
      error.value = '';
      busy.value = false;
    }
    if (started && isEnabled) timer = setTimeout(() => run('sync'), 200);
  }, { flush: 'sync' });
  onUnmounted(() => { started = false; clearTimeout(timer); });
  const details = computed(() => {
    if (error.value) return error.value;
    const result = report.value;
    if (!result) return '正在读取本机接入设置…';
    if (result.errors.length) return result.errors.join('\n');
    if (!result.enabled) return '自动接入已关闭。';
    if (!result.agents.length) return '尚未发现已初始化的 Harness。打开客户端后可重新检测。';
    return '已配置 ' + result.agents.join('、') + (result.project ? '。' : '。选择项目后可调用 Loom。');
  });
  function stop() {
    started = false;
    clearTimeout(timer);
    latest++;
    report.value = null;
    busy.value = false;
  }
  return { stop, report, busy, details, run, start() { started = true; run('sync'); } };
}
