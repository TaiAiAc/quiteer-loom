import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  '.nuxt',
  '.next',
  '.output',
  '.vite',
  '.cache',
  'coverage',
  'release',
  '.turbo',
  '.idea',
  '.vscode',
]);

const SOURCE_EXTS = new Set([
  '.ts',
  '.tsx',
  '.vue',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.rs',
  '.json',
  '.toml',
  '.css',
  '.scss',
]);

function loadGitignoreSet(projectRoot: string): Set<string> {
  const ignored = new Set<string>();
  const gitignorePath = path.join(projectRoot, '.gitignore');
  if (fs.existsSync(gitignorePath)) {
    try {
      const raw = fs.readFileSync(gitignorePath, 'utf8');
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
        const cleaned = trimmed.replace(/^\/+|\/+$/g, '');
        if (cleaned && !cleaned.includes('*')) {
          ignored.add(cleaned);
        }
      }
    } catch {
      // ignore read errors
    }
  }
  return ignored;
}

function extractCompactSymbols(relPath: string, content: string): string[] {
  const ext = path.extname(relPath).toLowerCase();
  const symbols: string[] = [];
  const seen = new Set<string>();
  const push = (sym: string) => {
    if (sym && !seen.has(sym) && symbols.length < 10) {
      seen.add(sym);
      symbols.push(sym);
    }
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) continue;

    if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue'].includes(ext)) {
      const m = line.match(
        /^export\s+(?:async\s+)?(function|interface|type|class|enum|const)\s+([A-Za-z0-9_$]+)/,
      );
      if (m) {
        const kind = m[1];
        const name = m[2];
        if (kind === 'function') push(`fn ${name}`);
        else if (kind === 'interface' || kind === 'type') push(`type ${name}`);
        else if (kind === 'class') push(`class ${name}`);
        else push(name);
      }
      if (ext === '.vue') {
        if (line.includes('defineProps')) push('defineProps');
        if (line.includes('defineEmits')) push('defineEmits');
      }
      const ipc = line.match(/ipcMain\.handle\(\s*['"]([^'"]+)['"]/);
      if (ipc) push(`ipc:${ipc[1]}`);
    } else if (ext === '.rs') {
      if (line.startsWith('#[tauri::command]')) push('#[tauri::command]');
      const m = line.match(/^pub\s+(?:async\s+)?(fn|struct|enum|trait)\s+([A-Za-z0-9_]+)/);
      if (m) push(`${m[1]} ${m[2]}`);
    }
  }

  return symbols;
}

function scorePath(relPath: string, focus: string[]): number {
  const lower = relPath.toLowerCase();
  let score = 10;
  for (const f of focus) {
    const nf = f.trim().replace(/^\.\//, '').replace(/\\/g, '/').toLowerCase();
    if (nf && (lower === nf || lower.startsWith(`${nf}/`) || lower.includes(nf))) {
      score += 200;
    }
  }
  if (lower.endsWith('package.json') || lower.endsWith('cargo.toml')) score += 40;
  if (
    lower.endsWith('app.vue') ||
    lower.endsWith('main.ts') ||
    lower.endsWith('main.rs') ||
    lower.endsWith('lib.rs') ||
    lower.endsWith('index.ts')
  ) {
    score += 35;
  }
  if (
    lower.includes('/router') ||
    lower.includes('/store') ||
    lower.includes('/ipc') ||
    lower.includes('/api')
  ) {
    score += 25;
  }
  const depth = relPath.split('/').length - 1;
  return score - depth * 2;
}

export interface RepoMapOptions {
  focus?: string[];
  tokenBudget?: number;
  maxDepth?: number;
}

export interface RepoMapResult {
  totalFiles: number;
  shownFiles: number;
  estimatedTokens: number;
  compactText: string;
}

export function generateRepoMap(projectRoot: string, opts: RepoMapOptions = {}): RepoMapResult {
  const focus = opts.focus ?? [];
  const tokenBudget = Math.max(200, opts.tokenBudget ?? 1200);
  const maxDepth = Math.max(1, opts.maxDepth ?? 6);
  const candidates: { relPath: string; score: number }[] = [];

  const focusDirs = focus.map(f => f.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''));
  function skipDefaultDir(dir: string): boolean {
    return DEFAULT_IGNORED_DIRS.has(path.posix.basename(dir)) &&
      !focusDirs.some(f => f === dir || f.startsWith(dir + '/'));
  }

  function addCandidate(relPath: string): void {
    if (!SOURCE_EXTS.has(path.extname(relPath).toLowerCase())) return;
    const parts = relPath.split('/');
    if (parts.length - 1 > maxDepth || parts.some(p => p.startsWith('.')) ||
        parts.slice(0, -1).some((_, i) => skipDefaultDir(parts.slice(0, i + 1).join('/')))) return;
    candidates.push({ relPath, score: scorePath(relPath, focus) });
  }

  try {
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.'], {
      cwd: projectRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024,
    });
    for (const file of new Set(files.split('\0'))) addCandidate(file);
  } catch {
    const ignored = loadGitignoreSet(projectRoot);
    function walk(dir: string, depth: number): void {
      if (depth > maxDepth) return;
      let items: fs.Dirent[];
      try {
        items = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const item of items) {
        const fullPath = path.join(dir, item.name);
        const relPath = path.relative(projectRoot, fullPath).split(path.sep).join('/');
        if (item.name.startsWith('.') || ignored.has(item.name) || ignored.has(relPath)) continue;
        if (item.isDirectory()) {
          if (!skipDefaultDir(relPath)) walk(fullPath, depth + 1);
        }
        else if (item.isFile()) addCandidate(relPath);
      }
    }
    walk(projectRoot, 0);
  }
  candidates.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath));
  const charBudget = tokenBudget * 4;
  const lines: string[] = [];
  let usedChars = 0;
  let totalFiles = 0;
  let budgetFull = false;
  for (const { relPath } of candidates) {
    if (totalFiles >= 1200) break;
    const fullPath = path.join(projectRoot, relPath);
    try {
      const stat = fs.lstatSync(fullPath);
      if (!stat.isFile() || stat.size > 512 * 1024) continue;
      if (budgetFull) {
        fs.accessSync(fullPath, fs.constants.R_OK);
      } else {
        const content = fs.readFileSync(fullPath, 'utf8');
        const symbols = extractCompactSymbols(relPath, content);
        const lineCount = content.split(/\r?\n/).length;
        const suffix = symbols.length ? ' :: ' + symbols.join(', ') : '';
        const line = `${relPath} (${lineCount}L)${suffix}`;
        budgetFull = lines.length > 0 && usedChars + line.length + 1 > charBudget;
        if (!budgetFull) {
          lines.push(line);
          usedChars += line.length + 1;
        }
      }
      totalFiles++;
    } catch {
      // A candidate may be unreadable or deleted from the working tree.
    }
  }

  const shownFiles = lines.length;
  lines.sort();
  const estimatedTokens = Math.ceil(usedChars / 4);
  const focusLabel = focus.length > 0 ? focus.join(',') : 'none';
  let header = `[Repo Map: ${shownFiles}/${totalFiles} files, ~${estimatedTokens} tokens, focus=${focusLabel}]`;
  if (shownFiles < totalFiles) {
    header += '\n(Truncated to budget; pass focus=[<dir>] or larger tokenBudget to drill down)';
  }
  const compactText =
    lines.length > 0 ? `${header}\n${lines.join('\n')}` : `${header}\n(No source files matched)`;

  return {
    totalFiles,
    shownFiles,
    estimatedTokens,
    compactText,
  };
}

export interface CodeSkeletonResult {
  file: string;
  totalLines: number;
  keptLines: number;
  reductionPercent: number;
  compactText: string;
}

export function readCodeSkeleton(projectRoot: string, filePath: string): CodeSkeletonResult {
  const fullPath = path.isAbsolute(filePath) ? filePath : path.resolve(projectRoot, filePath);
  const raw = fs.readFileSync(fullPath, 'utf8');
  const ext = path.extname(fullPath).toLowerCase();
  const rawLines = raw.split(/\r?\n/);
  const totalLines = rawLines.length;
  const out: string[] = [];

  if (ext === '.vue') {
    let inTemplate = false;
    let inStyle = false;
    let templateLines = 0;
    let styleLines = 0;
    let braceDepth = 0;

    rawLines.forEach((line, idx) => {
      const ln = String(idx + 1).padStart(4, ' ');
      const trimmed = line.trim();
      if (trimmed.startsWith('<template')) {
        inTemplate = true;
        templateLines = 1;
        out.push(`${ln} | ${line}`);
        return;
      }
      if (inTemplate) {
        templateLines += 1;
        if (trimmed.startsWith('</template>')) {
          inTemplate = false;
          out.push(`     |   /* ... template (${templateLines} lines omitted) ... */`);
          out.push(`${ln} | ${line}`);
        }
        return;
      }
      if (trimmed.startsWith('<style')) {
        inStyle = true;
        styleLines = 1;
        return;
      }
      if (inStyle) {
        styleLines += 1;
        if (trimmed.startsWith('</style>')) {
          inStyle = false;
          out.push(`     | /* <style> (${styleLines} lines omitted) */`);
        }
        return;
      }

      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      if (braceDepth === 0 || trimmed.startsWith('<script') || trimmed.startsWith('</script')) {
        if (opens > closes && (trimmed.includes('function ') || trimmed.includes('=> {'))) {
          out.push(`${ln} | ${line.trimEnd()} /* ... */ }`);
        } else {
          out.push(`${ln} | ${line}`);
        }
      }
      braceDepth = Math.max(0, braceDepth + opens - closes);
    });
  } else {
    let braceDepth = 0;
    let omittedBlock = false;
    rawLines.forEach((line, idx) => {
      const ln = String(idx + 1).padStart(4, ' ');
      const trimmed = line.trim();
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;

      const isTopDecl =
        braceDepth === 0 ||
        (braceDepth === 1 &&
          /^(pub\s|fn\s|async\s+fn\s|export\s|interface\s|type\s|struct\s|enum\s|#\[)/.test(
            trimmed,
          ));

      if (isTopDecl) {
        omittedBlock = false;
        out.push(`${ln} | ${line}`);
      } else if (!omittedBlock && braceDepth >= 1) {
        omittedBlock = true;
        out.push(`${ln} |   /* ... body omitted ... */`);
      }
      braceDepth = Math.max(0, braceDepth + opens - closes);
    });
  }

  const keptLines = out.length;
  const reductionPercent = totalLines > 0 ? Math.max(0, 100 - Math.round((keptLines * 100) / totalLines)) : 0;
  const compactText = `[Skim: ${filePath} (${totalLines} -> ${keptLines} lines, ~${reductionPercent}% smaller)]\n${out.join('\n')}`;

  return {
    file: filePath,
    totalLines,
    keptLines,
    reductionPercent,
    compactText,
  };
}
