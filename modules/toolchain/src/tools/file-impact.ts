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
  unresolvedAliases?: string[];
  incomplete?: boolean;
  compactText: string;
}

interface TsPathMapping {
  baseDir: string;
  paths: Array<{ pattern: string; targets: string[] }>;
}

function stripJsonc(raw: string): string {
  let out = '';
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i += 1;
      out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i += 1;
      i += 1;
    } else {
      out += ch;
    }
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function readTsconfigPathsFile(configPath: string, depth = 0): TsPathMapping | null {
  if (depth > 3 || !fs.existsSync(configPath)) return null;
  let parsed: { extends?: string; compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } };
  try {
    parsed = JSON.parse(stripJsonc(fs.readFileSync(configPath, 'utf8')));
  } catch {
    return null;
  }

  const configDir = path.dirname(configPath);
  let mergedBase = configDir;
  const mergedPaths = new Map<string, string[]>();

  if (typeof parsed.extends === 'string' && parsed.extends.startsWith('.')) {
    const extBase = path.resolve(configDir, parsed.extends);
    const extPath = fs.existsSync(extBase) ? extBase : `${extBase}.json`;
    const parent = readTsconfigPathsFile(extPath, depth + 1);
    if (parent) {
      mergedBase = parent.baseDir;
      for (const p of parent.paths) mergedPaths.set(p.pattern, p.targets);
    }
  }

  const opts = parsed.compilerOptions;
  if (opts?.baseUrl) {
    mergedBase = path.resolve(configDir, opts.baseUrl);
  }
  if (opts?.paths && typeof opts.paths === 'object') {
    for (const [pattern, targets] of Object.entries(opts.paths)) {
      if (Array.isArray(targets)) {
        mergedPaths.set(
          pattern,
          targets.filter((t): t is string => typeof t === 'string'),
        );
      }
    }
  }

  return {
    baseDir: mergedBase,
    paths: Array.from(mergedPaths.entries()).map(([pattern, targets]) => ({ pattern, targets })),
  };
}

function loadProjectPathMappings(projectRoot: string): TsPathMapping[] {
  const out: TsPathMapping[] = [];
  for (const name of ['tsconfig.app.json', 'tsconfig.json', 'jsconfig.json']) {
    const m = readTsconfigPathsFile(path.join(projectRoot, name));
    if (m && m.paths.length > 0) out.push(m);
  }
  return out;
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

function matchTsPathCandidates(mappings: TsPathMapping[], specifier: string): string[] {
  const candidates: string[] = [];
  for (const mapping of mappings) {
    for (const { pattern, targets } of mapping.paths) {
      const starIdx = pattern.indexOf('*');
      if (starIdx === -1) {
        if (specifier === pattern) {
          for (const t of targets) candidates.push(path.resolve(mapping.baseDir, t));
        }
      } else {
        const prefix = pattern.slice(0, starIdx);
        const suffix = pattern.slice(starIdx + 1);
        if (specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
          const matched = specifier.slice(prefix.length, specifier.length - suffix.length);
          for (const t of targets) {
            candidates.push(path.resolve(mapping.baseDir, t.replace('*', matched)));
          }
        }
      }
    }
  }
  return candidates;
}

function normalizeTsCandidate(baseAbs: string): string {
  if (baseAbs.endsWith('.js')) {
    const tsCandidate = baseAbs.slice(0, -3) + '.ts';
    if (fs.existsSync(tsCandidate)) return tsCandidate;
  }
  return baseAbs;
}

function isLikelyExternalPackage(projectRoot: string, specifier: string): boolean {
  if (specifier.startsWith('node:')) return true;
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('~/') || specifier.startsWith('#')) {
    return false;
  }
  const parts = specifier.split('/');
  const pkgName = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  if (!pkgName) return false;
  if (fs.existsSync(path.join(projectRoot, 'node_modules', pkgName))) {
    return true;
  }
  // 非 @ 开头且不含 / 的裸包名多为第三方依赖（如 vue, pinia, axios）
  if (!specifier.startsWith('@')) return true;
  return false;
}

function resolveImportCandidates(
  projectRoot: string,
  fromFileAbs: string,
  specifier: string,
  mappings: TsPathMapping[],
): { candidates: string[]; unresolvedAlias?: string } {
  if (specifier.startsWith('.')) {
    return { candidates: [normalizeTsCandidate(path.resolve(path.dirname(fromFileAbs), specifier))] };
  }

  const tsMatched = matchTsPathCandidates(mappings, specifier);
  if (tsMatched.length > 0) {
    return { candidates: tsMatched.map(normalizeTsCandidate) };
  }

  if (specifier.startsWith('@/')) {
    return { candidates: [normalizeTsCandidate(path.resolve(projectRoot, 'src', specifier.slice(2)))] };
  }
  if (specifier.startsWith('~/')) {
    return { candidates: [normalizeTsCandidate(path.resolve(projectRoot, 'src', specifier.slice(2)))] };
  }

  if (!isLikelyExternalPackage(projectRoot, specifier)) {
    return { candidates: [], unresolvedAlias: specifier };
  }
  return { candidates: [] };
}

/**
 * 毫秒级静态 import 影响面分析：
 * 结合宿主 tsconfig.json / tsconfig.app.json 的 paths 别名解析，告诉 Agent 目标文件被哪些文件引用；
 * 若遇到无法解析的项目级别名，显式标注影响范围可能不完整。
 */
export function analyzeFileImpact(projectRoot: string, targetFile: string): FileImpactResult {
  const absRoot = path.resolve(projectRoot);
  const absTarget = path.isAbsolute(targetFile)
    ? path.resolve(targetFile)
    : path.resolve(absRoot, targetFile);
  const relTarget = normalizePosix(absRoot, absTarget);
  const targetStem = stripExt(absTarget.split(path.sep).join('/'));
  const mappings = loadProjectPathMappings(absRoot);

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
  const unresolvedSet = new Set<string>();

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
      const { candidates, unresolvedAlias } = resolveImportCandidates(absRoot, fileAbs, spec, mappings);
      if (unresolvedAlias) {
        unresolvedSet.add(unresolvedAlias);
        continue;
      }
      if (matched) continue;
      for (const resolved of candidates) {
        const resolvedStem = stripExt(resolved.split(path.sep).join('/'));
        if (resolved === absTarget || resolvedStem === targetStem) {
          matched = true;
          break;
        }
      }
    }
    if (matched) {
      importers.push(normalizePosix(absRoot, fileAbs));
    }
  }

  importers.sort();
  const exportsList = Array.from(exportsSet).sort();
  const unresolvedAliases = Array.from(unresolvedSet).sort();
  const incomplete = unresolvedAliases.length > 0;

  const lines = [
    `# Impact: ${relTarget}`,
    `Exports (${exportsList.length}): ${exportsList.length ? exportsList.join(', ') : 'none'}`,
    `Imported by (${importers.length}): ${importers.length ? importers.join(', ') : 'none'}`,
  ];
  if (incomplete) {
    lines.push(
      `Warning: impact may be incomplete — unresolved project aliases (${unresolvedAliases.length}): ${unresolvedAliases.slice(0, 8).join(', ')}`,
    );
  }

  return {
    targetFile: relTarget,
    exports: exportsList,
    importers,
    unresolvedAliases,
    incomplete,
    compactText: lines.join('\n'),
  };
}
