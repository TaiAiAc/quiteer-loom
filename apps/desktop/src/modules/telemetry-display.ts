export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2).replace(/\.?0+$/, '')}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1).replace(/\.?0+$/, '')}K`;
  return String(tokens);
}

export function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return iso;
  }
}

const TOOL_LABELS: Record<string, string> = {
  get_diagnostics: '实时诊断（Lint + 类型）',
  trigger_lint: '增量 Lint 扫描',
  format_files: '代码格式化（oxfmt）',
  get_project_context: '项目技术栈速查',
  get_repo_map: '仓库目录与导出骨架',
  read_code_skeleton: '读取代码结构骨架',
  get_file_impact: '文件影响面分析',
  check_ipc_bridge: 'IPC 通信桥校验',
  create_snapshot: '创建 Git 安全快照',
  list_todos: '读取工作区待办',
  add_todo: '新增工作区待办',
  update_todo: '更新工作区待办',
  update_todo_status: '更新待办状态',
  delete_todo: '删除工作区待办',
  list_sources: '列出外部数据源',
  pull_source: '拉取外部数据源',
  report_back_source: '回写外部数据源',
  get_task_packet: '读取任务包详情',
  list_file_locks: '查看文件互斥锁',
  release_file_locks: '释放文件互斥锁',
  scan_branch_overlaps: '分支文件重叠扫描',
  generate_release_notes: '生成 QA 回归清单',
  config_hot_reload: '配置热重载',
  run_shadow_build: '影子隔离构建',
  start_shadow_dev: '启动影子开发服务',
  stop_shadow_dev: '停止影子开发服务',
  get_runtime_logs: '查看影子运行日志',
};

export function toolDisplayName(tool: string): string {
  return TOOL_LABELS[tool] ?? tool;
}
