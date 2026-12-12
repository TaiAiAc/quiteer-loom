import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseJsonc } from '../../../toolchain/runtime/host-tsconfig.mjs';
import type { DiagnosticsWorkspace } from './host.js';

const execFileAsync = promisify(execFile);
const require = createRequire(new URL('../../../toolchain/package.json', import.meta.url));

const FLAT_ESLINT_CONFIGS = [
  'eslint.config.mjs',
  'eslint.config.js',
  'eslint.config.cjs',
  'eslint.config.ts',
  'eslint.config.mts',
  'eslint.config.cts',
];

const LEGACY_ESLINT_CONFIGS = [
  '.eslintrc.json',
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.yml',
  '.eslintrc.yaml',
  '.eslintrc',
];

export interface OxlintMigrationResult {
  configPath: string;
  mode: 'migrated' | 'cached' | 'default-fallback' | 'existing-oxlint';
  sourceConfig?: string;
  warning?: string;
}

export interface MigrateRunnerOptions {
  /** 自定义执行命令（便于单元测试注入 mock） */
  runCommand?: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ stdout: string; stderr: string }>;
}

/**
 * 探测宿主项目的现有 Oxlint / ESLint 配置
 */
export function detectHostLintConfig(projectRoot: string): {
  kind: 'oxlint' | 'eslint-flat' | 'eslint-legacy' | 'none';
  filePath?: string;
} {
  for (const name of ['.oxlintrc.json', '.oxlintrc.jsonc']) {
    const filePath = path.join(projectRoot, name);
    if (fs.existsSync(filePath)) return { kind: 'oxlint', filePath };
  }

  for (const name of FLAT_ESLINT_CONFIGS) {
    const candidate = path.join(projectRoot, name);
    if (fs.existsSync(candidate)) {
      return { kind: 'eslint-flat', filePath: candidate };
    }
  }

  for (const name of LEGACY_ESLINT_CONFIGS) {
    const candidate = path.join(projectRoot, name);
    if (fs.existsSync(candidate)) {
      return { kind: 'eslint-legacy', filePath: candidate };
    }
  }

  return { kind: 'none' };
}

/**
 * 默认 Vue + TypeScript 零侵入 oxlint 配置（当宿主无配置或迁移降级时使用）
 */
export function createDefaultOxlintConfig(): Record<string, unknown> {
  return {
    $schema: './node_modules/oxlint/configuration_schema.json',
    plugins: ['typescript', 'unicorn', 'oxc', 'vue'],
    categories: {
      correctness: 'error',
      suspicious: 'warn',
    },
    rules: {
      'no-unused-vars': 'warn',
      'no-console': 'off',
    },
    ignorePatterns: [
      'dist/**',
      'dist-electron/**',
      'out/**',
      'build/**',
      'node_modules/**',
      '.git/**',
    ],
  };
}

export function hostOxlintRevision(root: string, dependencies?: Set<string>): string {
  const config = detectHostLintConfig(root);
  if (config.kind !== 'oxlint' || !config.filePath) return '';
  const hash = crypto.createHash('sha256');
  // Set iteration visits newly added paths once, including shared bases and cycles.
  const files = new Set([config.filePath]);
  for (const file of files) {
    if (file !== config.filePath) dependencies?.add(file);
    hash.update(JSON.stringify(file));
    try {
      if (!fs.statSync(file).isFile()) {
        hash.update('not-file');
        continue;
      }
      const content = fs.readFileSync(file);
      hash.update(`${content.length}:`).update(content);
      const bases = parseJsonc(content.toString('utf8').replace(/^\uFEFF/, '')).extends;
      if (!Array.isArray(bases)) continue;
      for (const base of bases) {
        if (typeof base === 'string') files.add(path.resolve(path.dirname(file), base));
      }
    } catch {
      // Keep missing/invalid inputs in the revision so a repair also forces a scan.
      // Oxlint itself reports the configuration error.
      hash.update('unavailable');
    }
  }
  return hash.digest('hex');
}

function hashFileContent(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
}

/**
 * 无侵入地将宿主项目的 ESLint 配置翻译到影子目录的 .oxlintrc.json。
 * 宿主目录保持严格只读。
 */
export async function ensureShadowOxlintConfig(
  workspace: DiagnosticsWorkspace,
  options: MigrateRunnerOptions = {},
): Promise<OxlintMigrationResult> {
  workspace.ensureInitialized();

  const targetPath = workspace.paths.oxlintConfigPath;
  const hashStampPath = path.join(workspace.paths.configDir, '.oxlintrc.source.hash');
  const detected = detectHostLintConfig(workspace.paths.projectRoot);

  // Oxlint resolves overrides and extends relative to the config's own directory.
  if (detected.kind === 'oxlint' && detected.filePath) {
    return { configPath: detected.filePath, mode: 'existing-oxlint', sourceConfig: detected.filePath };
  }

  // 2. 宿主使用 ESLint Flat Config：在影子目录调用 @oxlint/migrate 翻译
  if (detected.kind === 'eslint-flat' && detected.filePath) {
    const srcHash = hashFileContent(detected.filePath);
    if (fs.existsSync(targetPath) && readTrimmed(hashStampPath) === srcHash) {
      return { configPath: targetPath, mode: 'cached', sourceConfig: detected.filePath };
    }

    const runner =
      options.runCommand ??
      (async (cmd: string, args: string[], cwd: string) =>
        execFileAsync(cmd, args, { cwd, timeout: 30_000 }));

    try {
      // 将 cwd 设在影子 configDir，使 @oxlint/migrate 把 .oxlintrc.json 写到影子目录而非宿主目录
      const cli = require.resolve.paths('@oxlint/migrate')
        ?.map(dir => path.join(dir, '@oxlint', 'migrate', 'dist', 'bin', 'oxlint-migrate.mjs'))
        .find(file => fs.existsSync(file));
      if (!cli) throw new Error('Missing bundled @oxlint/migrate');
      fs.rmSync(hashStampPath, { force: true });
      await runner(process.execPath, [cli, detected.filePath, '--output-file', targetPath], workspace.paths.configDir);

      if (fs.existsSync(targetPath)) {
        fs.writeFileSync(hashStampPath, srcHash, 'utf8');
        return { configPath: targetPath, mode: 'migrated', sourceConfig: detected.filePath };
      }
      throw new Error('@oxlint/migrate exited without creating .oxlintrc.json');
    } catch (err) {
      const fallback = createDefaultOxlintConfig();
      fs.writeFileSync(targetPath, JSON.stringify(fallback, null, 2) + '\n', 'utf8');
      return {
        configPath: targetPath,
        mode: 'default-fallback',
        sourceConfig: detected.filePath,
        warning: `@oxlint/migrate failed (${err instanceof Error ? err.message : String(err)}); host lint coverage is unavailable`,
      };
    }
  }

  // 3. 宿主使用 ESLint v8 Legacy Config 或无 Lint 配置：Phase 1 使用默认 Vue+TS 规则集（Phase 2 可选桥接 ESLint v8）
  const fallback = createDefaultOxlintConfig();
  fs.rmSync(hashStampPath, { force: true });
  fs.writeFileSync(targetPath, JSON.stringify(fallback, null, 2) + '\n', 'utf8');
  return {
    configPath: targetPath,
    mode: 'default-fallback',
    sourceConfig: detected.filePath,
    warning:
      detected.kind === 'eslint-legacy'
        ? `Detected legacy ESLint config (${path.basename(detected.filePath!)}). Using default Vue+TS oxlint rules in Phase 1 (ESLint v8 bridge planned in Phase 2).`
        : undefined,
  };
}

function readTrimmed(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return null;
  }
}
