import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { toolchainRequire } from './dependencies.js';
import { assertExternalConfig } from './paths.js';
import type { PluginDoctorCheck } from '@shadow/protocol';

const lockfile: typeof import('proper-lockfile') = toolchainRequire('proper-lockfile');
import { editHostConfig, type Fields, type Format } from './harness-config.js';
import { type Contribution, type HarnessState, harnessDir, harnessStateFile, readHarnessState } from './harness-state.js';

type Target = { agent: string; format: Format; desired: Fields };
type Claim = Omit<Target, 'desired'> & { fields: Fields; manualProject?: string };
type Journal = { files: Record<string, Claim>; pending?: { file: string; hash: string; next: Claim } };
export type HarnessAction = 'sync' | 'on' | 'off' | 'status' | 'reconcile';
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
function read(file: string) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}
function hooks(agent: string, binary: string): Fields {
  // These paths are installed by Loom. Quote them for the client's command shell.
  if (process.platform === 'win32' && /[%!\r\n"]/u.test(binary)) throw new Error('CLI 路径无法安全用于 Windows 命令钩子。');
  const exe = process.platform === 'win32' ? '"' + binary + '"' : "'" + binary.replaceAll("'", "'\\''") + "'";
  const hook = (event: string, sub: string, matcher?: string) => ({
    ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: exe + ' ' + sub + ' --agent ' + agent + ' --loom-managed',
      ...(event === 'UserPromptSubmit' ? { timeout: 310 } : {}) }],
  });
  const edit = agent === 'codex' ? 'apply_patch' : agent === 'antigravity' ? 'Edit|Write|MultiEdit|edit_file|write_file|replace_file_content|write_to_file' : 'Edit|Write|MultiEdit';
  const shell = agent === 'antigravity' ? 'Bash|run_command' : 'Bash';
  return { SessionStart: hook('SessionStart', 'bootstrap'), PreToolUse: hook('PreToolUse', 'guard', agent === 'codex' ? 'shell|exec_command|apply_patch' : shell + '|' + edit),
    PostToolUse: hook('PostToolUse', '--fresh', edit),
    ...(agent === 'antigravity' ? {} : { UserPromptSubmit: hook('UserPromptSubmit', 'source-prompt') }) };
}
function clientConfigs(includeMissing = false) {
  const home = os.homedir();
  const codex = process.env.CODEX_HOME || path.join(home, '.codex');
  const claude = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const dsh = process.env.DSH_HOME || path.join(home, '.dsh');
  const files: Array<{ agent: string; file: string; format: Format }> = [];
  const add = (agent: string, file: string, format: Format) => files.push({ agent, file: path.resolve(file), format });
  if (includeMissing || fs.existsSync(claude) || fs.existsSync(path.join(home, '.claude.json'))) {
    add('claude-code', path.join(process.env.CLAUDE_CONFIG_DIR || home, '.claude.json'), 'json');
    add('claude-code', path.join(claude, 'settings.json'), 'hooks');
  }
  if (includeMissing || fs.existsSync(codex)) {
    add('codex', path.join(codex, 'config.toml'), 'toml');
    add('codex', path.join(codex, 'hooks.json'), 'hooks');
  }
  if (includeMissing || fs.existsSync(path.join(home, '.cursor'))) add('cursor', path.join(home, '.cursor/mcp.json'), 'json');
  if (includeMissing || fs.existsSync(path.join(home, '.gemini'))) {
    add('antigravity', path.join(home, '.gemini/config/mcp_config.json'), 'json');
    add('antigravity', path.join(home, '.gemini/config/hooks.json'), 'hooks');
  }
  if (includeMissing || fs.existsSync(dsh)) add('deepseek', path.join(dsh, 'cordis.patch.yml'), 'dsh');
  return files;
}

function pluginEntries(format: Format, contributions: Record<string, Contribution>): Fields {
  const entries: Fields = Object.create(null);
  for (const [id, contribution] of Object.entries(contributions)) {
    if (!contribution.server) continue;
    const name = 'loom-' + id;
    entries[id] = format === 'dsh' ? { mcp: { insert: [{ id: name, name: '@deepseek-ai/dsh-mcp-client',
      config: { serverName: name, transport: 'stdio', ...contribution.server } }] } } : { mcp: contribution.server };
  }
  return entries;
}

function targets(binary: string, entry: string, contributions: Record<string, Contribution>) {
  const plans = new Map<string, Target>();
  if (!fs.existsSync(entry)) throw new Error('缺少已编译的 Loom MCP 入口。');
  function add(agent: string, file: string, format: Format) {
    const mcp = { command: process.execPath, args: [entry, agent] };
    const desired = format === 'hooks' ? hooks(agent, binary)
      : format === 'dsh' ? { mcp: { insert: [{ id: 'quiteer-loom', name: '@deepseek-ai/dsh-mcp-client',
        config: { serverName: 'loom', transport: 'stdio', ...mcp, toolCallTimeoutMs: 310_000 } }] } } : { mcp };
    if (format !== 'hooks') {
      Object.assign(desired, { plugins: pluginEntries(format, contributions) });
    }
    plans.set(path.resolve(file), { agent, format, desired });
  }
  for (const { agent, file, format } of clientConfigs()) add(agent, file, format);
  return plans;
}
function replaceConfig(file: string, before: string | undefined, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = path.join(path.dirname(file), '.loom-' + randomUUID() + '.tmp');
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx', mode: before === undefined ? 0o600 : fs.statSync(file).mode & 0o777 });
    if (read(file) !== before) throw new Error('配置刚被其他程序更新，请重试。');
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}
export type HarnessHost = {
  catalog?(project: string): { enabled: boolean; contributions: Record<string, Contribution> };
  managedEntry: string; atomicJson(file: string, value: unknown): void };

export async function configureHarness(host: HarnessHost, action: HarnessAction, project: string | undefined, binary: string, disabled?: string[]) {
  const { atomicJson } = host;
  if (!['sync', 'on', 'off', 'status', 'reconcile'].includes(action)) throw new Error('支持 status、sync、on、off。');
  const dir = harnessDir();
  let selected = '';
  if (project && (action === 'sync' || action === 'on')) {
    if (!fs.statSync(project, { throwIfNoEntry: false })?.isDirectory()) throw new Error('项目目录无效：' + project);
    selected = fs.realpathSync(project);
  }
  if (selected) assertExternalConfig(selected, harnessStateFile());
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const release = await lockfile.lock(dir, { retries: { retries: 20, minTimeout: 15, maxTimeout: 100 }, stale: 30_000 });
  try {
    const state: HarnessState = fs.existsSync(harnessStateFile()) ? readHarnessState() : { enabled: true, project: '' };

    const journalFile = path.join(dir, 'managed-files.json');
    const journal: Journal = JSON.parse(read(journalFile) ?? '{"files":{}}');
    const errors: string[] = [];
    function record(file: string, claim: Claim) {
      if (claim.manualProject || Object.keys(claim.fields).length) journal.files[file] = claim; else delete journal.files[file];
    }
    if (journal.pending) {
      const { file, hash, next } = journal.pending;
      if (digest(read(file) ?? '') === hash) record(file, next);
      delete journal.pending;
      atomicJson(journalFile, journal);
    }
    if (action !== 'status') {
      if (action === 'on' || action === 'off') state.enabled = action === 'on';
      if (disabled !== undefined) state.disabled = disabled;
      if (project !== undefined && action !== 'off' && action !== 'reconcile') state.project = selected;
      if (action !== 'reconcile') state.binary = binary;
      const manualOnly = action === 'reconcile' && (!state.enabled || project !== state.project);
      const catalog = state.project && state.enabled ? host.catalog?.(state.project) : undefined;
      const enabled = state.enabled && catalog?.enabled !== false;
      state.contributions = enabled ? catalog?.contributions ?? {} : {};
      // Disable live sessions before touching client files, even if a client file is read-only.
      const encoded = JSON.stringify(state) + '\n';
      if (read(harnessStateFile()) !== encoded) atomicJson(harnessStateFile(), state);
      const plans = enabled && !manualOnly ? targets(state.binary || binary, host.managedEntry, state.contributions) : new Map<string, Target>();
      for (const [file, claim] of Object.entries(journal.files)) {
        if (claim.manualProject && (manualOnly || !plans.has(file))) {
          if (action === 'reconcile' && claim.manualProject !== project) continue;
          const manual = host.catalog?.(claim.manualProject);
          plans.set(file, { ...claim, desired: { plugins: pluginEntries(claim.format, manual?.enabled ? manual.contributions : {}) } });
        } else if (!manualOnly && !plans.has(file)) plans.set(file, { ...claim, desired: {} });
      }
      for (const [file, plan] of plans) {
        try {
          assertExternalConfig(state.project, file);
          if (plan.format === 'hooks' && Object.keys(plan.desired).length && path.isAbsolute(binary) && !fs.existsSync(binary)) throw new Error('找不到随包 Hook CLI。');
          const before = read(file);
          const previous = journal.files[file];
          const manual = 'manualProject' in plan ? previous?.manualProject : undefined;
          const edit = editHostConfig(plan.format, before ?? '', previous?.fields ?? {}, plan.desired, Boolean(manual));
          if (edit.conflicts.length) errors.push(plan.agent + ' · ' + file + '：已有个人配置 ' + edit.conflicts.join(', '));
          const next = { agent: plan.agent, format: plan.format, fields: edit.claims, ...(manual && { manualProject: manual }) };
          if (edit.text !== (before ?? '')) {
            journal.pending = { file, hash: digest(edit.text), next };
            atomicJson(journalFile, journal);
            replaceConfig(file, before, edit.text);
          }
          record(file, next);
          delete journal.pending;
          if (read(journalFile) !== JSON.stringify(journal) + '\n') atomicJson(journalFile, journal);
        } catch (error) {
          errors.push(plan.agent + ' · ' + file + '：' + (error as Error).message);
          // Keep the recovery record until the next sync if publication finished before bookkeeping failed.
          if (journal.pending) break;
        }
      }
    }
    return { ...state, agents: [...new Set(Object.values(journal.files).map(file => file.agent))], errors };
  } finally { await release(); }
}

const clients = [
  { id: 'codex', name: 'Codex', commands: ['codex'] },
  { id: 'claude-code', name: 'Claude Code', commands: ['claude'] },
  { id: 'cursor', name: 'Cursor', commands: ['cursor', 'cursor-agent'] },
  { id: 'antigravity', name: 'Antigravity', commands: ['antigravity', 'agy'] },
  { id: 'deepseek', name: 'DeepSeek Harness', commands: ['dsh'] },
];

function commandOnPath(commands: string[]): boolean {
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', '.com'] : [''];
  return (process.env.PATH || process.env.Path || '').split(path.delimiter).some(entry => {
    const directory = entry.replace(/^"|"$/g, '');
    if (!path.isAbsolute(directory)) return false;
    return commands.some(command => extensions.some(extension => {
      const executable = path.join(directory, command + extension);
      try {
        if (!fs.statSync(executable).isFile()) return false;
        fs.accessSync(executable, fs.constants.X_OK);
        return true;
      } catch { return false; }
    }));
  });
}

export function doctor(project: string, pluginEnabled: boolean): PluginDoctorCheck[] {
  const state = fs.existsSync(harnessStateFile()) ? readHarnessState() : { enabled: true, project: '' };
  const journal: Journal = JSON.parse(read(path.join(harnessDir(), 'managed-files.json')) ?? '{"files":{}}');
  const configs = clientConfigs();
  return clients.map(({ id, name, commands }) => {
    const expected = configs.filter(target => target.agent === id);
    const executable = commandOnPath(commands);
    if (!expected.length) return {
      key: id, label: name, status: 'warn',
      detail: executable ? '已检测到启动程序，尚无已初始化的配置。' : '未检测到启动程序或已初始化的配置。',
    };
    if (!pluginEnabled || !state.enabled || path.relative(project, state.project) !== '' || journal.pending) {
      return { key: id, label: name, status: 'warn', detail: '已检测到客户端配置目录，当前工作区的自动接入未生效。' };
    }
    try {
      const synced = expected.every(({ file, format }) => {
        const claim = journal.files[file];
        const original = fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ? read(file) : undefined;
        if (!claim || claim.agent !== id || claim.format !== format || original === undefined || !Object.keys(claim.fields).length) return false;
        const result = editHostConfig(format, original, claim.fields, claim.fields);
        return !result.conflicts.length && result.text === original;
      });
      return { key: id, label: name, status: synced ? 'pass' : 'warn', detail: synced ? '本机配置与 Loom 同步。' : '已检测到客户端配置目录，存在待同步项。' };
    } catch {
      return { key: id, label: name, status: 'warn', detail: '已检测到客户端配置目录，无法验证同步状态。' };
    }
  });
}

export interface ManualPlan { file: string; before: string | null; after: string }

/** Explicit setup and desktop snippets share the automatic writer's lock and ownership journal. */
export async function publishManual(host: HarnessHost, project: string, plans: ManualPlan[]) {
  const dir = harnessDir();
  assertExternalConfig(project, dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const release = await lockfile.lock(dir, { retries: { retries: 20, minTimeout: 15, maxTimeout: 100 }, stale: 30_000 });
  try {
    const catalog = host.catalog?.(project);
    if (!catalog?.enabled) throw new Error('此工作区已停用 AI 接入插件。');
    const clients = clientConfigs(true);
    clients.push({ agent: 'cursor', format: 'hooks', file: path.join(os.homedir(), '.cursor/hooks.json') });
    const rule = path.join(os.homedir(), '.gemini/GEMINI.md');
    const journalFile = path.join(dir, 'managed-files.json');
    const journal: Journal = JSON.parse(read(journalFile) ?? '{"files":{}}');
    if (journal.pending) {
      const { file, hash, next } = journal.pending;
      if (digest(read(file) ?? '') === hash) journal.files[file] = next;
      delete journal.pending;
    }
    const prepared = plans.map(plan => {
      const { file, before, after } = plan;
      const client = clients.find(item => item.file === file);
      if ((!client && file !== rule) || typeof after !== 'string') throw new Error('无效的 AI 配置目标。');
      assertExternalConfig(project, file);
      if ((read(file) ?? null) !== before) throw new Error('配置刚被更新，请重试。');
      const previous = journal.files[file];
      if (previous && !previous.manualProject) {
        const managed = editHostConfig(previous.format, after, previous.fields, previous.fields);
        if (managed.conflicts.length || managed.text !== after) throw new Error('手动写入与当前自动接入条目冲突。');
        return { file, before, text: after, claim: previous };
      }
      if (!client) return { file, before, text: after, claim: undefined };
      const edit = editHostConfig(client.format, after, previous?.fields ?? {}, {
        plugins: pluginEntries(client.format, catalog.contributions),
      }, true);
      if (edit.conflicts.length) throw new Error('MCP 配置冲突：' + edit.conflicts.join(', '));
      const claim = { agent: client.agent, format: client.format, fields: edit.claims, manualProject: project };
      return { file, before, text: edit.text, claim };
    });
    const receipts = [];
    for (const { file, before, text, claim } of prepared) {
      let backupPath: string | null = null;
      if (text !== before) {
        if (before !== null) {
          let suffix = Date.now();
          do { backupPath = file + '.bak.' + suffix++; } while (fs.existsSync(backupPath));
          fs.copyFileSync(file, backupPath, fs.constants.COPYFILE_EXCL);
        }
        if (claim) {
          journal.pending = { file, hash: digest(text), next: claim };
          host.atomicJson(journalFile, journal);
        }
        replaceConfig(file, before ?? undefined, text);
      }
      if (claim) journal.files[file] = claim;
      delete journal.pending;
      host.atomicJson(journalFile, journal);
      receipts.push({ writtenPath: file, backupPath });
    }
    return receipts;
  } finally { await release(); }
}
