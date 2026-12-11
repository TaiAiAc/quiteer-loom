import fs from 'node:fs';
import path from 'node:path';
import type { ProjectContextSummary } from '@shadow/protocol';
import { detectHostTsconfig, parseJsonc } from '../../runtime/host-tsconfig.mjs';

const KEY_PACKAGES = [
  'vue',
  'typescript',
  'vite',
  'electron',
  'electron-vite',
  '@tauri-apps/api',
  'pinia',
  'vue-router',
  'tailwindcss',
  'element-plus',
  'naive-ui',
  'ant-design-vue',
  'oxlint',
  '@vue/content-mapper',
];

/**
 * 面向 Codex / Antigravity 的只读项目上下文速查工具：
 * 1 秒吐出框架栈、关键依赖真实版本、路径别名与 npm scripts，省去 Agent 开局翻找文件。
 */
export function inspectProjectContext(projectRoot: string): ProjectContextSummary {
  const absRoot = path.resolve(projectRoot);
  const pkgPath = path.join(absRoot, 'package.json');

  let projectName = path.basename(absRoot);
  let scripts: string[] = [];
  const keyDependencies: Record<string, string> = {};
  const frameworks: string[] = [];

  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        name?: string;
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (pkg.name) projectName = pkg.name;
      if (pkg.scripts) scripts = Object.keys(pkg.scripts);
      const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      for (const dep of KEY_PACKAGES) {
        if (allDeps[dep]) {
          keyDependencies[dep] = allDeps[dep];
        }
      }
      if (allDeps.vue) frameworks.push(`Vue ${allDeps.vue}`);
      if (allDeps.electron || allDeps['electron-vite']) frameworks.push('Electron');
      if (allDeps['@tauri-apps/api'] || fs.existsSync(path.join(absRoot, 'src-tauri'))) {
        frameworks.push('Tauri');
      }
      if (allDeps.vite) frameworks.push(`Vite ${allDeps.vite}`);
      if (allDeps.typescript) frameworks.push(`TypeScript ${allDeps.typescript}`);
    } catch {
      // ignore malformed package.json
    }
  }

  const pathAliases: Record<string, string[]> = {};
  const tsPath = detectHostTsconfig(absRoot);
  if (tsPath) {
    try {
      const tsRaw = parseJsonc<{ compilerOptions?: { paths?: Record<string, string[]> } }>(
        fs.readFileSync(tsPath, 'utf8'),
      );
      if (tsRaw.compilerOptions?.paths) {
        Object.assign(pathAliases, tsRaw.compilerOptions.paths);
      }
    } catch {
      // ignore
    }
  }

  const lines = [
    `# Project: ${projectName}`,
    `Stack: ${frameworks.length > 0 ? frameworks.join(' · ') : 'Unknown'}`,
    `Key Deps: ${
      Object.entries(keyDependencies)
        .map(([k, v]) => `${k}@${v}`)
        .join(', ') || 'none'
    }`,
    `Aliases: ${
      Object.entries(pathAliases)
        .map(([k, v]) => `${k} -> ${v.join('|')}`)
        .join(', ') || 'none'
    }`,
    `Scripts: ${scripts.join(', ') || 'none'}`,
  ];

  return {
    projectName,
    projectRoot: absRoot,
    frameworks,
    keyDependencies,
    pathAliases,
    scripts,
    compactText: lines.join('\n'),
  };
}
