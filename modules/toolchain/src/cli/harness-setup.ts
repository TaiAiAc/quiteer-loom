import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import lockfile from 'proper-lockfile';
import { atomicJson } from '../../runtime/operation-history.mjs';
import { editConfig, type Fields, type Format } from './harness-config.js';
import { harnessDir, harnessStateFile, readHarnessState } from './harness-state.js';

type Target = { agent: string; format: Format; desired: Fields };
type Claim = Omit<Target, 'desired'> & { fields: Fields };
type Journal = { files: Record<string, Claim>; pending?: { file: string; hash: string; next: Claim } };
export type HarnessAction = 'sync' | 'on' | 'off' | 'status';
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
function read(file: string) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}
function inside(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}
function canonical(file: string): string {
  if (fs.existsSync(file)) return fs.realpathSync(file);
  const parent = path.dirname(file);
  return parent === file ? file : path.join(canonical(parent), path.basename(file));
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
function targets(binary: string) {
  const plans = new Map<string, Target>();
  const home = os.homedir();
  const entry = fileURLToPath(new URL('../mcp/managed.js', import.meta.url));
  if (!fs.existsSync(entry)) throw new Error('缺少已编译的 Loom MCP 入口。');
  const codex = process.env.CODEX_HOME || path.join(home, '.codex');
  const claude = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const dsh = process.env.DSH_HOME || path.join(home, '.dsh');
  function add(agent: string, file: string, format: Format) {
    const mcp = { command: process.execPath, args: [entry, agent] };
    const desired = format === 'hooks' ? hooks(agent, binary)
      : format === 'dsh' ? { mcp: { insert: [{ id: 'quiteer-loom', name: '@deepseek-ai/dsh-mcp-client',
        config: { serverName: 'loom', transport: 'stdio', ...mcp, toolCallTimeoutMs: 310_000 } }] } } : { mcp };
    plans.set(path.resolve(file), { agent, format, desired });
  }
  if (fs.existsSync(claude) || fs.existsSync(path.join(home, '.claude.json'))) {
    add('claude-code', path.join(process.env.CLAUDE_CONFIG_DIR || home, '.claude.json'), 'json');
    add('claude-code', path.join(claude, 'settings.json'), 'hooks');
  }
  if (fs.existsSync(codex)) {
    add('codex', path.join(codex, 'config.toml'), 'toml');
    add('codex', path.join(codex, 'hooks.json'), 'hooks');
  }
  if (fs.existsSync(path.join(home, '.cursor'))) add('cursor', path.join(home, '.cursor/mcp.json'), 'json');
  if (fs.existsSync(path.join(home, '.gemini'))) {
    add('antigravity', path.join(home, '.gemini/config/mcp_config.json'), 'json');
    add('antigravity', path.join(home, '.gemini/config/hooks.json'), 'hooks');
  }
  if (fs.existsSync(dsh)) add('deepseek', path.join(dsh, 'cordis.patch.yml'), 'dsh');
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
export async function configureHarness(action: HarnessAction, project: string | undefined, binary: string, disabled?: string[]) {
  if (!['sync', 'on', 'off', 'status'].includes(action)) throw new Error('支持 status、sync、on、off。');
  const dir = harnessDir();
  let selected = '';
  if (project && (action === 'sync' || action === 'on')) {
    if (!fs.statSync(project, { throwIfNoEntry: false })?.isDirectory()) throw new Error('项目目录无效：' + project);
    selected = fs.realpathSync(project);
  }
  if (selected && inside(selected, canonical(dir))) throw new Error('自动接入设置必须在项目目录之外。');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const release = await lockfile.lock(dir, { retries: { retries: 20, minTimeout: 15, maxTimeout: 100 }, stale: 30_000 });
  try {
    const state = fs.existsSync(harnessStateFile()) ? readHarnessState() : { enabled: true, project: '' };
    const journalFile = path.join(dir, 'managed-files.json');
    const journal: Journal = JSON.parse(read(journalFile) ?? '{"files":{}}');
    const errors: string[] = [];
    function record(file: string, claim: Claim) {
      if (Object.keys(claim.fields).length) journal.files[file] = claim; else delete journal.files[file];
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
      if (project !== undefined && action !== 'off') state.project = selected;
      // Disable live sessions before touching client files, even if a client file is read-only.
      const encoded = JSON.stringify(state) + '\n';
      if (read(harnessStateFile()) !== encoded) atomicJson(harnessStateFile(), state);
      const plans = state.enabled ? targets(binary) : new Map<string, Target>();
      for (const [file, claim] of Object.entries(journal.files)) {
        if (!plans.has(file)) plans.set(file, { ...claim, desired: {} });
      }
      for (const [file, plan] of plans) {
        try {
          if (state.project && inside(state.project, canonical(file))) throw new Error('配置路径位于宿主项目内。');
          if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('符号链接配置已保留。');
          if (plan.format === 'hooks' && Object.keys(plan.desired).length && path.isAbsolute(binary) && !fs.existsSync(binary)) throw new Error('找不到随包 Hook CLI。');
          const before = read(file);
          const edit = editConfig(plan.format, before ?? '', journal.files[file]?.fields ?? {}, plan.desired);
          if (edit.conflicts.length) errors.push(plan.agent + ' · ' + file + '：已有个人配置 ' + edit.conflicts.join(', '));
          const next = { agent: plan.agent, format: plan.format, fields: edit.claims };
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
