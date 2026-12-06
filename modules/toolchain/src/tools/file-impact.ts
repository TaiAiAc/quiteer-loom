import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import type * as TS from 'typescript';
import fs from 'node:fs';
import path from 'node:path';

const SOURCE_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.cjs', '.js', '.jsx', '.mjs', '.vue']);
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

const require = createRequire(import.meta.url);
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

function walkSourceFiles(rootDir: string): string[] {
  const git = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard',
    ...Array.from(SKIP_DIRS, dir => '--exclude=' + dir + '/'), '--', '.', ':(exclude,glob)**/node_modules/**'], {
    cwd: rootDir, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 64 * 1024 * 1024, timeout: 10_000,
  });
  if (git.status === 0) {
    return [...new Set(git.stdout.split('\0'))]
      .filter(file => SOURCE_EXTS.has(path.extname(file).toLowerCase()))
      .map(file => path.join(rootDir, file))
      .filter(file => fs.lstatSync(file, { throwIfNoEntry: false })?.isFile());
  }
  const gitMissing = git.error && 'code' in git.error && git.error.code === 'ENOENT';
  if (!gitMissing && !git.stderr?.includes('not a git repository')) {
    throw new Error('Git 无法列出项目文件，影响分析未完成。', { cause: git.error });
  }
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

function collectImports(ts: typeof TS, file: string, text: string): string[] {
  const imports: string[] = [];
  function scan(script: string, kind?: TS.ScriptKind) {
    const ast = ts.createSourceFile(file, script, ts.ScriptTarget.Latest, false, kind);
    function visit(node: TS.Node) {
      let literal: TS.Node | undefined;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) literal = node.moduleSpecifier;
      else if (ts.isExternalModuleReference(node)) literal = node.expression;
      else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) literal = node.arguments[0];
      if (literal && ts.isStringLiteralLike(literal)) imports.push(literal.text);
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
  if (file.endsWith('.vue')) {
    const { parse } = require('@vue/compiler-sfc') as typeof import('@vue/compiler-sfc');
    const { descriptor } = parse(text, { filename: file });
    for (const block of [descriptor.script, descriptor.scriptSetup]) {
      if (!block) continue;
      if (block.src) imports.push(block.src);
      scan(block.content, block.lang === 'tsx' || block.lang === 'jsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    }
  } else scan(text);
  return imports;
}

function projectResolver(root: string, ts: typeof TS, warnings: Set<string>) {
  const cache = new Map<string, TS.CompilerOptions>();
  const resolutions = new Map<TS.CompilerOptions, TS.ModuleResolutionCache>();
  const host: TS.ModuleResolutionHost = {
    ...ts.sys,
    fileExists(file) {
      return ts.sys.fileExists(file) || (file.endsWith('.d.vue.ts') && ts.sys.fileExists(file.slice(0, -9) + '.vue'));
    },
  };
  function optionsFor(dir: string): TS.CompilerOptions {
    const cached = cache.get(dir);
    if (cached) return cached;
    const config = ['tsconfig.app.json', 'tsconfig.json', 'jsconfig.json'].map(name => path.join(dir, name)).find(ts.sys.fileExists);
    let options: TS.CompilerOptions;
    if (config) {
      const parsed = ts.getParsedCommandLineOfConfigFile(config, {}, {
        ...ts.sys, readDirectory: () => [], onUnRecoverableConfigFileDiagnostic: () => warnings.add(config),
      });
      if (parsed?.errors.some(error => error.code !== 18003 && error.code !== 18002)) warnings.add(config);
      options = parsed?.options ?? {};
    } else options = dir === root ? {} : optionsFor(path.dirname(dir));
    cache.set(dir, options);
    return options;
  }
  return (file: string, spec: string) => {
    const options = optionsFor(path.dirname(file));
    let lookup = resolutions.get(options);
    if (!lookup) {
      lookup = ts.createModuleResolutionCache(root, name => ts.sys.useCaseSensitiveFileNames ? name : name.toLowerCase(), options);
      resolutions.set(options, lookup);
    }
    const resolve = (name: string) => ts.resolveModuleName(name, file, options, host, lookup).resolvedModule?.resolvedFileName;
    let resolved = resolve(spec);
    const configured = Object.keys(options.paths ?? {}).some(key => {
      const star = key.indexOf('*');
      return star < 0 ? spec === key : spec.startsWith(key.slice(0, star)) && spec.endsWith(key.slice(star + 1));
    });
    if (!resolved && !configured && (spec.startsWith('@/') || spec.startsWith('~/'))) {
      resolved = resolve(path.join(root, 'src', spec.slice(2)));
    }
    if (!resolved && (configured || !isLikelyExternalPackage(root, spec))) warnings.add(spec);
    if (resolved?.endsWith('.d.vue.ts') && !ts.sys.fileExists(resolved)) return resolved.slice(0, -9) + '.vue';
    return resolved;
  };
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

  const ts = require('typescript') as typeof TS;
  const resolve = projectResolver(absRoot, ts, unresolvedSet);
  for (const fileAbs of walkSourceFiles(absRoot)) {
    if (path.resolve(fileAbs) === absTarget) continue;
    let content: string;
    try {
      content = fs.readFileSync(fileAbs, 'utf8');
    } catch {
      continue;
    }

    if (!/\b(?:import|export)\b/.test(content)) continue;
    let matched = false;
    for (const spec of collectImports(ts, fileAbs, content)) {
      const resolved = resolve(fileAbs, spec);
      if (resolved && path.resolve(resolved) === absTarget) matched = true;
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
      `Warning: impact may be incomplete — unresolved imports or configs (${unresolvedAliases.length}): ${unresolvedAliases.slice(0, 8).join(', ')}`,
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
