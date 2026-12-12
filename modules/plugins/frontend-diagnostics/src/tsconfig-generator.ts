import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type ts from 'typescript';
import { detectHostTsconfig, parseJsonc } from '../../../toolchain/runtime/host-tsconfig.mjs';

import type { DiagnosticsWorkspace } from './host.js';

const require = createRequire(new URL('../../../toolchain/package.json', import.meta.url));
const typescript: typeof ts = require('typescript');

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
  snapshots?: Map<string, string | undefined>;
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
 * Run vue-tsc from a shadow config. Vue's compiler can otherwise generate
 * node_modules/.vue-global-types beside the host tsconfig.
 */
export function createVueFallbackConfig(config: string, cache: string): string {
  const base = path.dirname(config);
  const loaded = typescript.readConfigFile(config, typescript.sys.readFile);
  if (loaded.error) {
    throw new Error(typescript.flattenDiagnosticMessageText(loaded.error.messageText, '\n'));
  }
  const parsed = typescript.parseJsonConfigFileContent(loaded.config, {
    ...typescript.sys, readDirectory: () => [],
  }, base, undefined, config);
  const wrapper: RawTsConfig = { extends: config };
  if (!parsed.raw.files && !parsed.raw.include) wrapper.include = [path.join(base, '**/*').split(path.sep).join('/')];
  if (!parsed.options.typeRoots) {
    const typeRoots: string[] = [];
    for (let dir = base; ; dir = path.dirname(dir)) {
      const candidate = path.join(dir, 'node_modules', '@types');
      if (typescript.sys.directoryExists(candidate)) typeRoots.push(candidate);
      if (dir === path.dirname(dir)) break;
    }
    wrapper.compilerOptions = { typeRoots };
  }
  const file = path.join(cache, 'tsconfig.vue-fallback.json');
  fs.writeFileSync(file, JSON.stringify(wrapper, null, 2) + '\n', 'utf8');
  return file;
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
  const source = typescript.readJsonConfigFile(config, () => JSON.stringify({ extends: preset, files: [] }));
  typescript.parseJsonSourceFileConfigFileContent(source, { ...typescript.sys, readDirectory: () => [] }, path.dirname(config), {}, config);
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

function loadFlattenedLocalTsconfig(config: string, snapshots?: Map<string, string | undefined>, projectConfigDir = path.dirname(config), stack = new Set<string>()): RawTsConfig {
  const abs = fs.realpathSync(config);
  if (stack.has(abs)) throw new Error('tsconfig 循环继承：' + abs);
  const ancestors = new Set(stack).add(abs);
  const content = fs.readFileSync(abs, 'utf8');
  if (snapshots && !snapshots.has(abs)) snapshots.set(abs, content);
  const raw = parseJsonc<RawTsConfig>(content);
  const dir = path.dirname(abs);
  let base: RawTsConfig = {};
  for (const preset of Array.isArray(raw.extends) ? raw.extends : raw.extends ? [raw.extends] : []) {
    base = mergeTsconfigs(base, loadFlattenedLocalTsconfig(resolvePreset(abs, preset), snapshots, projectConfigDir, ancestors));
  }
  delete raw.extends;
  for (const key of ['include', 'exclude', 'files'] as const) {
    if (raw[key]) raw[key] = raw[key].map(value => configPathValue(value, dir, projectConfigDir));
  }
  const options = raw.compilerOptions;
  if (options) {
    for (const key of ['baseUrl', 'rootDir', 'outDir', 'declarationDir']) {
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
  workspace: DiagnosticsWorkspace,
  options: ShadowTsconfigOptions = {},
): ShadowTsconfigResult {
  workspace.ensureInitialized();

  const sourceConfigPath = detectHostTsconfig(workspace.paths.projectRoot, options.sourceTsconfigName);
  const shadowDir = workspace.paths.configDir;
  const hostBaseDir = sourceConfigPath ? path.dirname(sourceConfigPath) : workspace.paths.projectRoot;

  const merged: RawTsConfig = sourceConfigPath
    ? loadFlattenedLocalTsconfig(sourceConfigPath, options.snapshots)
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

  // TypeScript defaults to **/* only when neither files nor include is present.
  // Anchor that default at the host, and preserve explicit empty lists.
  const shadowConfig: RawTsConfig = { compilerOptions: rawCompilerOptions };
  for (const key of ['files', 'include', 'exclude'] as const) {
    if (merged[key]) shadowConfig[key] = merged[key].map(entry => rewriteGlobOrPath(shadowDir, hostBaseDir, entry));
  }
  if (!merged.files && !merged.include) shadowConfig.include = [rewriteGlobOrPath(shadowDir, hostBaseDir, '**/*')];
  // outDir is stripped for noEmit, but its implicit exclusion still applies.
  if (!merged.exclude) {
    const outputs = [merged.compilerOptions?.outDir, merged.compilerOptions?.declarationDir]
      .filter((dir): dir is string => typeof dir === 'string');
    if (outputs.length) shadowConfig.exclude = outputs.map(dir => rewriteGlobOrPath(shadowDir, hostBaseDir, dir));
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

// A project can own sources AND reference other projects. Only omit pure solution nodes.
export function projectConfigs(root: string, snapshots: Map<string, string | undefined>): string[] {
  for (const name of ['tsconfig.app.json', 'tsconfig.web.json', 'tsconfig.json', 'tsconfig.node.json', 'package.json']) {
    const file = path.join(root, name);
    snapshots.set(file, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined);
  }
  const configs = new Set<string>();
  const canonicalRoot = fs.realpathSync(root);
  const visited = new Set<string>();
  const stack = new Set<string>();
  function visit(config: string) {
    const canonical = fs.realpathSync(config);
    const relative = path.relative(canonicalRoot, canonical);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('TypeScript reference outside workspace: ' + config);
    }
    if (stack.has(canonical)) throw new Error('Circular TypeScript reference: ' + config);
    if (visited.has(canonical)) return;
    visited.add(canonical);
    stack.add(canonical);
    const content = fs.readFileSync(config, 'utf8');
    snapshots.set(config, content);
    const raw = parseJsonc<RawTsConfig>(content);
    if (!raw.references?.length || raw.files?.length !== 0 || raw.include?.length || raw.extends) {
      configs.add(config);
    }
    for (const ref of raw.references ?? []) {
      const target = path.resolve(path.dirname(config), ref.path);
      visit(fs.statSync(target).isDirectory() ? path.join(target, 'tsconfig.json') : target);
    }
    stack.delete(canonical);
  }
  const primary = detectHostTsconfig(root);
  if (primary) visit(primary);
  const solution = path.join(root, 'tsconfig.json');
  if (primary !== solution && fs.existsSync(solution) &&
      parseJsonc<RawTsConfig>(fs.readFileSync(solution, 'utf8')).references?.length) visit(solution);
  const node = path.join(root, 'tsconfig.node.json');
  if (fs.existsSync(node)) visit(node);
  return [...configs];
}

export function projectInputs(config: string): string[] {
  const loaded = typescript.readConfigFile(config, typescript.sys.readFile);
  if (loaded.error) return [];
  return typescript.parseJsonConfigFileContent(loaded.config, typescript.sys, path.dirname(config),
    undefined, config, undefined, [{ extension: '.vue', isMixedContent: true, scriptKind: typescript.ScriptKind.Deferred }]).fileNames;
}
