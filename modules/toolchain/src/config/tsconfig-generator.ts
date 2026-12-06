import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { ShadowWorkspace } from '../workspace/shadow-workspace.js';

/**
 * TypeScript 7 (Go) 已移除或废弃的 compilerOptions 列表
 * 参考：TypeScript 7.0 / 7.1 迁移规范（如 baseUrl 移除等）
 */
const TS7_DEPRECATED_COMPILER_OPTIONS = new Set([
  'baseUrl',
  'importsNotUsedAsValues',
  'preserveValueImports',
  'suppressImplicitAnyIndexErrors',
  'suppressExcessPropertyErrors',
  'keyofStringsOnly',
  'noStrictGenericChecks',
  'charset',
  'out',
  'downlevelIteration',
  'noImplicitUseStrict',
  'targetES3',
]);

export interface ShadowTsconfigOptions {
  /** 指定宿主 tsconfig 文件名（默认自动按优先级探测 tsconfig.app.json / tsconfig.json） */
  sourceTsconfigName?: string;
  /** 是否注入 @vue/content-mapper（默认自动检测 Vue 依赖或强制 true） */
  injectVueContentMapper?: boolean;
  /** @vue/content-mapper 包名或解析路径 */
  vueContentMapperPackage?: string;
}

export interface ShadowTsconfigResult {
  shadowConfigPath: string;
  sourceConfigPath: string | null;
  strippedOptions: string[];
  vueMapperInjected: boolean;
}

const pathsDirectory = Symbol('pathsDirectory');

interface RawTsConfig {
  [pathsDirectory]?: string;
  extends?: string | string[];
  compilerOptions?: Record<string, unknown>;
  vueCompilerOptions?: Record<string, unknown>;
  contentMappers?: Array<Record<string, unknown>>;
  include?: string[];
  exclude?: string[];
  files?: string[];
  references?: Array<{ path: string }>;
  [key: string]: unknown;
}

/**
 * 安全剥离 JSONC 中的 // 单行注释、/* 多行注释 * / 以及尾随逗号，
 * 同时保留字符串字面量内部的 // 与 /*（例如 URL 或 glob）。
 */
export function stripJsonCommentsAndTrailingCommas(input: string): string {
  let out = '';
  let i = 0;
  let inString = false;
  let escaped = false;

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    // 单行注释
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < input.length && input[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    // 多行注释
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) {
        i += 1;
      }
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  // 清除对象和数组中的尾随逗号
  return out.replace(/,\s*([}\]])/g, '$1');
}

export function parseJsonc<T = Record<string, unknown>>(content: string): T {
  const cleaned = stripJsonCommentsAndTrailingCommas(content);
  return JSON.parse(cleaned) as T;
}

/**
 * 探测宿主项目的入口 tsconfig
 */
export function detectHostTsconfig(projectRoot: string, explicitName?: string): string | null {
  const candidates = explicitName
    ? [explicitName]
    : ['tsconfig.app.json', 'tsconfig.web.json', 'tsconfig.json'];

  for (const name of candidates) {
    const full = path.join(projectRoot, name);
    if (fs.existsSync(full)) {
      return full;
    }
  }
  return null;
}

/**
 * A solution config with no inputs is not itself a check of its references.
 * If it has a single unambiguous in-workspace reference, check that program.
 * For an ambiguous solution, keep the original empty program so it cannot be
 * mistaken for the nested projects. Non-solution configs use the normal path.
 */
export function resolveSolutionTypecheckConfig(projectRoot: string, configPath: string): string | undefined {
  const seen = new Set<string>();
  let current = configPath;
  let isSolution = false;
  while (!seen.has(current)) {
    seen.add(current);
    let raw: RawTsConfig;
    try {
      raw = parseJsonc<RawTsConfig>(fs.readFileSync(current, 'utf8'));
    } catch {
      return isSolution ? configPath : undefined;
    }
    if (!raw || raw.files?.length !== 0 || raw.include?.length || !raw.references?.length) {
      return isSolution ? current : undefined;
    }
    isSolution = true;
    if (raw.extends || raw.references.length !== 1) return configPath;
    const ref = raw.references[0]?.path;
    if (typeof ref !== 'string' || !ref) return configPath;
    const target = path.resolve(path.dirname(current), ref);
    const next = target.endsWith('.json') ? target : path.join(target, 'tsconfig.json');
    const relative = path.relative(projectRoot, next);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      return configPath;
    }
    current = next;
  }
  return configPath;
}

function toPosixRelative(fromDir: string, targetAbs: string): string {
  const rel = path.relative(fromDir, targetAbs).split(path.sep).join('/');
  return path.isAbsolute(rel) || rel.startsWith('.') ? rel : `./${rel}`;
}

function rewriteGlobOrPath(fromDir: string, baseDir: string, entry: string): string {
  if (path.isAbsolute(entry)) {
    return entry.split(path.sep).join('/');
  }
  const abs = path.resolve(baseDir, entry);
  return toPosixRelative(fromDir, abs);
}

// Ask the same TypeScript resolver used by the host to resolve package exports,
// tsconfig fields and subpaths, relative to the config declaring the preset.
function resolvePreset(config: string, preset: string): string {
  const source = ts.readJsonConfigFile(config, () => JSON.stringify({ extends: preset, files: [] }));
  ts.parseJsonSourceFileConfigFileContent(source, { ...ts.sys, readDirectory: () => [] }, path.dirname(config), {}, config);
  const resolved = source.extendedSourceFiles?.[0];
  if (!resolved) throw new Error('无法解析 tsconfig 继承项 ' + preset + '（' + config + '），类型检查未完成。');
  return resolved;
}

function configPathValue(value: string, declaringDir: string, projectConfigDir: string): string {
  const prefix = '${configDir}';
  if (value === prefix || value.startsWith(prefix + '/') || value.startsWith(prefix + '\\')) {
    return path.join(projectConfigDir, value.slice(prefix.length));
  }
  return path.resolve(declaringDir, value);
}

function loadFlattenedLocalTsconfig(config: string, projectConfigDir = path.dirname(config), stack = new Set<string>()): RawTsConfig {
  const abs = fs.realpathSync(config);
  if (stack.has(abs)) throw new Error('tsconfig 循环继承：' + abs);
  const ancestors = new Set(stack).add(abs);
  const raw = parseJsonc<RawTsConfig>(fs.readFileSync(abs, 'utf8'));
  const dir = path.dirname(abs);
  let base: RawTsConfig = {};
  for (const preset of Array.isArray(raw.extends) ? raw.extends : raw.extends ? [raw.extends] : []) {
    base = mergeTsconfigs(base, loadFlattenedLocalTsconfig(resolvePreset(abs, preset), projectConfigDir, ancestors));
  }
  delete raw.extends;
  for (const key of ['include', 'exclude', 'files'] as const) {
    if (raw[key]) raw[key] = raw[key].map(value => configPathValue(value, dir, projectConfigDir));
  }
  const options = raw.compilerOptions;
  if (options) {
    for (const key of ['baseUrl', 'rootDir']) {
      const value = options[key];
      if (typeof value === 'string') options[key] = configPathValue(value, dir, projectConfigDir);
    }
    for (const key of ['typeRoots', 'rootDirs']) {
      const value = options[key];
      if (Array.isArray(value)) options[key] = value.map(root => configPathValue(root, dir, projectConfigDir));
    }
    if (options.paths && typeof options.paths === 'object') {
      raw[pathsDirectory] = dir;
    }
  }
  return mergeTsconfigs(base, raw);
}

function mergeTsconfigs(parent: RawTsConfig, child: RawTsConfig): RawTsConfig {
  return {
    ...parent,
    ...child,
    compilerOptions: {
      ...(parent.compilerOptions ?? {}),
      ...(child.compilerOptions ?? {}),
    },
    vueCompilerOptions:
      parent.vueCompilerOptions || child.vueCompilerOptions
        ? {
            ...(parent.vueCompilerOptions ?? {}),
            ...(child.vueCompilerOptions ?? {}),
          }
        : undefined,
  };
}

function projectUsesVue(projectRoot: string): boolean {
  const pkgPath = path.join(projectRoot, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return false;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return Boolean(pkg.dependencies?.vue || pkg.devDependencies?.vue);
  } catch {
    return false;
  }
}

/**
 * 在影子目录生成 tsconfig.shadow.json：
 * 1. 读取并合并宿主本地 tsconfig（严格只读）
 * 2. 剥离 TS 7 废弃字段（如 baseUrl），并将 paths 相对于影子配置目录重写
 * 3. 将 include / exclude / files 重写为指向宿主项目的相对路径
 * 4. 强制 noEmit: true、skipLibCheck: true、pretty: false
 * 5. 在顶层注入 contentMappers: [{ package: "@vue/content-mapper", extensions: [".vue"], options }]
 */
export function generateShadowTsconfig(
  workspace: ShadowWorkspace,
  options: ShadowTsconfigOptions = {},
): ShadowTsconfigResult {
  workspace.ensureInitialized();

  const sourceConfigPath = detectHostTsconfig(workspace.paths.projectRoot, options.sourceTsconfigName);
  const shadowDir = workspace.paths.configDir;
  const hostBaseDir = sourceConfigPath ? path.dirname(sourceConfigPath) : workspace.paths.projectRoot;

  const merged: RawTsConfig = sourceConfigPath
    ? loadFlattenedLocalTsconfig(sourceConfigPath)
    : {};

  const rawCompilerOptions: Record<string, unknown> = { ...(merged.compilerOptions ?? {}) };
  const strippedOptions: string[] = [];

  // 如果存在 baseUrl，先记录其绝对路径，供 paths 重写使用，然后剥离 baseUrl
  const rawBaseUrl = typeof rawCompilerOptions.baseUrl === 'string' ? rawCompilerOptions.baseUrl : undefined;
  const pathResolveBase = rawBaseUrl ? path.resolve(hostBaseDir, rawBaseUrl) : merged[pathsDirectory] ?? hostBaseDir;

  for (const key of Object.keys(rawCompilerOptions)) {
    if (TS7_DEPRECATED_COMPILER_OPTIONS.has(key)) {
      delete rawCompilerOptions[key];
      strippedOptions.push(key);
    }
  }

  // 重写 paths，使之相对 tsconfig.shadow.json 依然精确指向宿主源码
  if (rawCompilerOptions.paths && typeof rawCompilerOptions.paths === 'object') {
    const rewrittenPaths: Record<string, string[]> = {};
    for (const [alias, targets] of Object.entries(rawCompilerOptions.paths as Record<string, unknown>)) {
      if (Array.isArray(targets)) {
        rewrittenPaths[alias] = targets
          .filter((t): t is string => typeof t === 'string')
          .map((t) => toPosixRelative(shadowDir, configPathValue(t, pathResolveBase, hostBaseDir)));
      }
    }
    rawCompilerOptions.paths = rewrittenPaths;
  }

  // 重写 typeRoots（如果配置了相对路径）
  if (Array.isArray(rawCompilerOptions.typeRoots)) {
    rawCompilerOptions.typeRoots = (rawCompilerOptions.typeRoots as unknown[])
      .filter((t): t is string => typeof t === 'string')
      .map((t) => rewriteGlobOrPath(shadowDir, hostBaseDir, t));
  }

  // 影子检查器固定参数：绝不输出构建产物、保持流式解析稳定
  rawCompilerOptions.noEmit = true;
  rawCompilerOptions.skipLibCheck = true;
  rawCompilerOptions.pretty = false;
  delete rawCompilerOptions.composite;
  delete rawCompilerOptions.outDir;
  delete rawCompilerOptions.declaration;
  delete rawCompilerOptions.declarationMap;
  delete rawCompilerOptions.emitDeclarationOnly;

  const includeEntries =
    Array.isArray(merged.include) && merged.include.length > 0
      ? merged.include.map((p) => rewriteGlobOrPath(shadowDir, hostBaseDir, p))
      : [
          rewriteGlobOrPath(shadowDir, workspace.paths.projectRoot, 'src/**/*.ts'),
          rewriteGlobOrPath(shadowDir, workspace.paths.projectRoot, 'src/**/*.tsx'),
          rewriteGlobOrPath(shadowDir, workspace.paths.projectRoot, 'src/**/*.vue'),
          rewriteGlobOrPath(shadowDir, workspace.paths.projectRoot, 'src/**/*.d.ts'),
        ];

  const excludeEntries =
    Array.isArray(merged.exclude) && merged.exclude.length > 0
      ? merged.exclude.map((p) => rewriteGlobOrPath(shadowDir, hostBaseDir, p))
      : [
          rewriteGlobOrPath(shadowDir, workspace.paths.projectRoot, 'node_modules'),
          rewriteGlobOrPath(shadowDir, workspace.paths.projectRoot, 'dist'),
          rewriteGlobOrPath(shadowDir, workspace.paths.projectRoot, 'dist-electron'),
        ];

  const shadowConfig: RawTsConfig = {
    compilerOptions: rawCompilerOptions,
    include: includeEntries,
    exclude: excludeEntries,
  };

  if (Array.isArray(merged.files) && merged.files.length > 0) {
    shadowConfig.files = merged.files.map((p) => rewriteGlobOrPath(shadowDir, hostBaseDir, p));
  }

  const shouldInjectVue =
    options.injectVueContentMapper ?? projectUsesVue(workspace.paths.projectRoot);

  let vueMapperInjected = false;
  if (shouldInjectVue) {
    const existingMappers = Array.isArray(merged.contentMappers) ? [...merged.contentMappers] : [];
    const hasVueMapper = existingMappers.some(
      (m) => Array.isArray(m.extensions) && (m.extensions as unknown[]).includes('.vue'),
    );

    if (!hasVueMapper) {
      const mapperEntry: Record<string, unknown> = {
        package: options.vueContentMapperPackage ?? '@vue/content-mapper',
        extensions: ['.vue'],
      };
      // Vue v4 content-mapper 将原顶层 vueCompilerOptions 迁移到 options 字段内
      if (merged.vueCompilerOptions && Object.keys(merged.vueCompilerOptions).length > 0) {
        mapperEntry.options = merged.vueCompilerOptions;
      }
      existingMappers.push(mapperEntry);
      vueMapperInjected = true;
    }
    shadowConfig.contentMappers = existingMappers;
  }

  fs.writeFileSync(
    workspace.paths.tsconfigShadowPath,
    JSON.stringify(shadowConfig, null, 2) + '\n',
    'utf8',
  );

  return {
    shadowConfigPath: workspace.paths.tsconfigShadowPath,
    sourceConfigPath,
    strippedOptions,
    vueMapperInjected,
  };
}
