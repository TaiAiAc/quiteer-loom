import fs from 'node:fs';
import path from 'node:path';

const SOURCE_EXTS = new Set(['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.vue']);
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-electron',
  'out',
  'build',
  'target',
  '.cache',
]);

const IMPORT_RE =
  /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
const EXPORT_SYMBOL_RE =
  /export\s+(?:async\s+)?(?:function|const|let|var|class|interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;

export interface FileImpactResult {
  targetFile: string;
  exports: string[];
  importers: string[];
  compactText: string;
}

function walkSourceFiles(rootDir: string): string[] {
  const out: string[] = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) {
          stack.push(path.join(dir, ent.name));
        }
      } else if (ent.isFile() && SOURCE_EXTS.has(path.extname(ent.name).toLowerCase())) {
        out.push(path.join(dir, ent.name));
      }
    }
  }
  return out;
}

function normalizePosix(projectRoot: string, absPath: string): string {
  return path.relative(projectRoot, absPath).split(path.sep).join('/');
}

function stripExt(p: string): string {
  return p.replace(/\.(?:tsx?|mts|jsx?|mjs|vue)$/, '').replace(/\/index$/, '');
}

function resolveImportCandidate(
  projectRoot: string,
  fromFileAbs: string,
  specifier: string,
): string | null {
  let baseAbs: string;
  if (specifier.startsWith('.')) {
    baseAbs = path.resolve(path.dirname(fromFileAbs), specifier);
  } else if (specifier.startsWith('@/')) {
    baseAbs = path.resolve(projectRoot, 'src', specifier.slice(2));
  } else if (specifier.startsWith('~/')) {
    baseAbs = path.resolve(projectRoot, 'src', specifier.slice(2));
  } else {
    return null;
  }
  // 兼容 ESM .js 指向 .ts
  if (baseAbs.endsWith('.js')) {
    const tsCandidate = baseAbs.slice(0, -3) + '.ts';
    if (fs.existsSync(tsCandidate)) return tsCandidate;
  }
  return baseAbs;
}

/**
 * 毫秒级静态 import 影响面分析：
 * 告诉 Codex / Antigravity 目标文件导出了哪些符号、被仓库里哪些文件引用，防“改一处崩一片”。
 */
export function analyzeFileImpact(projectRoot: string, targetFile: string): FileImpactResult {
  const absRoot = path.resolve(projectRoot);
  const absTarget = path.isAbsolute(targetFile)
    ? path.resolve(targetFile)
    : path.resolve(absRoot, targetFile);
  const relTarget = normalizePosix(absRoot, absTarget);
  const targetStem = stripExt(absTarget.split(path.sep).join('/'));

  const exportsSet = new Set<string>();
  if (fs.existsSync(absTarget)) {
    const content = fs.readFileSync(absTarget, 'utf8');
    let m: RegExpExecArray | null;
    EXPORT_SYMBOL_RE.lastIndex = 0;
    while ((m = EXPORT_SYMBOL_RE.exec(content)) !== null) {
      exportsSet.add(m[1]);
    }
    if (/export\s+default\b/.test(content)) {
      exportsSet.add('default');
    }
  }

  const importers: string[] = [];
  for (const fileAbs of walkSourceFiles(absRoot)) {
    if (path.resolve(fileAbs) === absTarget) continue;
    let content: string;
    try {
      content = fs.readFileSync(fileAbs, 'utf8');
    } catch {
      continue;
    }

    IMPORT_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    let matched = false;
    while ((m = IMPORT_RE.exec(content)) !== null) {
      const spec = m[1] ?? m[2];
      if (!spec) continue;
      const resolved = resolveImportCandidate(absRoot, fileAbs, spec);
      if (!resolved) continue;
      const resolvedStem = stripExt(resolved.split(path.sep).join('/'));
      if (resolved === absTarget || resolvedStem === targetStem) {
        matched = true;
        break;
      }
    }
    if (matched) {
      importers.push(normalizePosix(absRoot, fileAbs));
    }
  }

  importers.sort();
  const exportsList = Array.from(exportsSet).sort();

  const lines = [
    `# Impact: ${relTarget}`,
    `Exports (${exportsList.length}): ${exportsList.length ? exportsList.join(', ') : 'none'}`,
    `Imported by (${importers.length}): ${importers.length ? importers.join(', ') : 'none'}`,
  ];

  return {
    targetFile: relTarget,
    exports: exportsList,
    importers,
    compactText: lines.join('\n'),
  };
}
