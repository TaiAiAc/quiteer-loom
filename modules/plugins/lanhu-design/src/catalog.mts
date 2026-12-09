import type { PluginRuntimeContext } from '@shadow/protocol';
import {
  cancelLanhuQueue,
  enqueueLanhuSelectedPages,
  getLanhuCatalogState,
  pullLanhuSelectedPages,
  readLanhuCachedPage,
  retryFailedLanhuPages,
  syncLanhuCatalog,
  updateLanhuSelection,
} from './lanhu-policy.mjs';
import type { LanhuBatchFetcher, LanhuCatalogPage, LanhuPullResult } from './lanhu-policy.mjs';
import type { LanhuPage } from './lanhu-reader.mjs';

export interface LanhuCatalogParams {
  alias: string;
  action: 'get' | 'sync' | 'select' | 'pull' | 'refresh' | 'enqueue' | 'enqueue-refresh' | 'retry-failed' | 'cancel' | 'page';
  selectedUrls?: string[];
  pageUrl?: string;
}

interface CatalogHost {
  run<T>(action: string, task: (ctx: PluginRuntimeContext) => Promise<T>): Promise<T>;
  sync(ctx: PluginRuntimeContext): Promise<LanhuCatalogPage[]>;
  fetch(
    ctx: PluginRuntimeContext, targets: Parameters<LanhuBatchFetcher>[0],
    started: () => void, onPage: (page: LanhuPage) => void, shouldAbort: () => boolean,
  ): Promise<LanhuPage[]>;
}

function queueOperation<T>(
  host: CatalogHost, action: string,
  enqueue: (ctx: PluginRuntimeContext, track: (completion: Promise<LanhuPullResult>) => void) => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    void host.run('catalog:' + action, async ctx => {
      let completion: Promise<LanhuPullResult> | undefined;
      const accepted = enqueue(ctx, pending => { completion = pending; });
      resolve(accepted);
      await completion;
    }).catch(reject);
  });
}

export async function manageCatalog(projectDir: string, address: string, params: LanhuCatalogParams, host: CatalogHost) {
  if (params.action === 'get') {
    const state = getLanhuCatalogState(projectDir, address);
    const failedCount = state.queue?.failedPages?.length || state.catalog?.failedPages?.length || 0;
    const syncedCount = state.catalog?.pages.filter(p => Boolean(p.syncedAt)).length ?? 0;
    const compactText = state.queue?.running
      ? `正在队列拉取：${state.queue.completed} / ${state.queue.total} 页${state.queue.currentTitle ? `（${state.queue.currentTitle}）` : ''}…`
      : state.catalog
        ? (failedCount > 0
          ? `已同步 ${syncedCount} / ${state.catalog.pages.length} 页（${failedCount} 页待重试）。`
          : `已同步 ${state.catalog.pages.length} 个目录页。`)
        : '尚未同步蓝湖目录。';
    return { ...state, compactText };
  }
  if (params.action === 'sync') {
    const saved = await host.run('catalog:sync', ctx => syncLanhuCatalog(projectDir, address, () => host.sync(ctx)));
    return { ...saved, queue: null, compactText: `已同步蓝湖目录，共 ${saved.catalog.pages.length} 个页面。` };
  }
  if (params.action === 'select') {
    const saved = updateLanhuSelection(projectDir, address, params.selectedUrls ?? []);
    return { ...saved, queue: null, compactText: `已保存勾选 ${saved.catalog.selectedUrls.length} 个页面。` };
  }
  if (params.action === 'cancel') {
    const state = cancelLanhuQueue(projectDir, address);
    return { ...state, compactText: '已请求停止拉取队列，已保存已完成页面。' };
  }
  if (params.action === 'page') {
    if (!params.pageUrl) throw new Error('请指定要查看的蓝湖页面地址。');
    const page = readLanhuCachedPage(projectDir, address, params.pageUrl);
    return { page, compactText: page ? page.body : '该页面尚未拉取到本地。' };
  }
  const runBatch = (ctx: PluginRuntimeContext): LanhuBatchFetcher => async (
    targets: Array<{ title: string; url: string }>,
    started: () => void,
    onPage: Parameters<LanhuBatchFetcher>[2],
    shouldAbort: () => boolean,
  ) => {
    const fetched = await host.fetch(
      ctx,
      targets,
      started,
      item => onPage({ ...item, at: Date.now() }),
      shouldAbort,
    );
    return fetched.map(item => ({ ...item, at: Date.now() }));
  };
  const action = params.action;
  if (action === 'enqueue' || action === 'enqueue-refresh' || action === 'retry-failed') {
    // Keep polling, cancellation and duplicate enqueue available while the runtime owns the queue.
    const current = getLanhuCatalogState(projectDir, address);
    if (current.catalog && current.queue?.running) {
      return { ...current, compactText: `拉取队列正在执行中（${current.queue.completed} / ${current.queue.total}）。` };
    }
    return queueOperation(host, action, (ctx, track) => {
      const res = action === 'retry-failed'
        ? retryFailedLanhuPages(projectDir, address, runBatch(ctx), params.selectedUrls, track)
        : enqueueLanhuSelectedPages(projectDir, address, params.selectedUrls ?? [], runBatch(ctx),
          { skipCached: action === 'enqueue', track });
      const description = action === 'retry-failed'
        ? `已将 ${res.queue.total} 个失败页面重新加入串行队列…`
        : `已加入串行队列（${res.queue.total} 页），将自动控频逐页拉取…`;
      return { ...res, compactText: res.message || description };
    });
  }
  if (action === 'pull' || action === 'refresh') {
    const result = await host.run('catalog:' + action, ctx => pullLanhuSelectedPages(
      projectDir, address, params.selectedUrls ?? [], runBatch(ctx), { skipCached: action === 'pull' },
    ));
    return { ...result, compactText: result.message || `已拉取并保存 ${result.pulledCount} 个页面。` };
  }
  throw new Error('未知的蓝湖目录操作。');
}
