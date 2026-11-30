import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ShadowWorkspacePaths {
  /** 宿主项目绝对路径（严格只读） */
  projectRoot: string;
  /** 基于 projectRoot 生成的稳定短哈希（16 位 hex） */
  projectHash: string;
  /** 影子工作区根目录：~/.cache/shadow-toolchain/<project-hash> */
  rootDir: string;
  /** 翻译后的配置文件存放目录 */
  configDir: string;
  /** 影子构建输出目录（Phase 2 使用） */
  buildDir: string;
  /** 运行时日志与缓存目录（Phase 3 使用） */
  runtimeDir: string;
  /** 影子 .oxlintrc.json 路径 */
  oxlintConfigPath: string;
  /** 影子 tsconfig.shadow.json 路径 */
  tsconfigShadowPath: string;
  /** 守护进程元数据与 PID 锁文件 */
  metadataPath: string;
  pidFilePath: string;
  /** 跨平台 IPC 通信端点（Unix Socket 路径或 Windows Named Pipe） */
  socketPath: string;
}

export interface ShadowMetadata {
  projectRoot: string;
  projectHash: string;
  createdAt: string;
  updatedAt: string;
  daemonPid?: number;
  socketPath: string;
}

/**
 * 计算宿主项目稳定哈希。
 * 使用 realpath 规避符号链接导致的重复工作区。
 */
export function computeProjectHash(projectRoot: string): string {
  const canonical = resolveCanonicalPath(projectRoot);
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function resolveCanonicalPath(targetPath: string): string {
  const abs = path.resolve(targetPath);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

/**
 * 解析影子缓存基目录：
 * 1. 优先使用显式传入的 cacheBaseDir 或环境变量 SHADOW_TOOLCHAIN_CACHE_DIR
 * 2. 其次遵循 XDG_CACHE_HOME
 * 3. 默认 ~/.cache/shadow-toolchain
 */
export function resolveCacheBaseDir(cacheBaseDir?: string): string {
  if (cacheBaseDir) {
    return path.resolve(cacheBaseDir);
  }
  if (process.env.SHADOW_TOOLCHAIN_CACHE_DIR) {
    return path.resolve(process.env.SHADOW_TOOLCHAIN_CACHE_DIR);
  }
  if (process.env.XDG_CACHE_HOME) {
    return path.join(path.resolve(process.env.XDG_CACHE_HOME), 'shadow-toolchain');
  }
  return path.join(os.homedir(), '.cache', 'shadow-toolchain');
}

/**
 * 管理单个宿主项目对应的影子工作区。
 * 保证所有写入仅发生在 ~/.cache/shadow-toolchain/<project-hash>/ 内，绝不污染宿主仓库。
 */
export class ShadowWorkspace {
  public readonly paths: ShadowWorkspacePaths;

  constructor(projectRoot: string, cacheBaseDir?: string) {
    const canonicalRoot = resolveCanonicalPath(projectRoot);
    const projectHash = computeProjectHash(canonicalRoot);
    const baseDir = resolveCacheBaseDir(cacheBaseDir);
    // Resolve existing ancestors too when the requested cache has not been created yet.
    let ancestor = baseDir;
    while (!fs.existsSync(ancestor) && path.dirname(ancestor) !== ancestor) ancestor = path.dirname(ancestor);
    const rootDir = path.join(fs.realpathSync(ancestor), path.relative(ancestor, baseDir), projectHash);
    const rel = path.relative(canonicalRoot, resolveCanonicalPath(rootDir));
    if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)) {
      throw new Error('Shadow cache must be outside the host project.');
    }

    const socketPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\shadow-toolchain-${projectHash}`
        : path.join(rootDir, 'daemon.sock');

    this.paths = {
      projectRoot: canonicalRoot,
      projectHash,
      rootDir,
      configDir: path.join(rootDir, 'config'),
      buildDir: path.join(rootDir, 'build'),
      runtimeDir: path.join(rootDir, 'runtime'),
      oxlintConfigPath: path.join(rootDir, 'config', '.oxlintrc.json'),
      tsconfigShadowPath: path.join(rootDir, 'config', 'tsconfig.shadow.json'),
      metadataPath: path.join(rootDir, 'metadata.json'),
      pidFilePath: path.join(rootDir, 'daemon.pid'),
      socketPath,
    };
  }

  /**
   * 初始化影子工作区目录结构并写入 metadata.json
   */
  public ensureInitialized(): ShadowMetadata {
    fs.mkdirSync(this.paths.configDir, { recursive: true });
    fs.mkdirSync(this.paths.buildDir, { recursive: true });
    fs.mkdirSync(this.paths.runtimeDir, { recursive: true });

    const now = new Date().toISOString();
    const existing = this.readMetadata();
    const metadata: ShadowMetadata = {
      projectRoot: this.paths.projectRoot,
      projectHash: this.paths.projectHash,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      daemonPid: existing?.daemonPid,
      socketPath: this.paths.socketPath,
    };

    fs.writeFileSync(this.paths.metadataPath, JSON.stringify(metadata, null, 2) + '\n', 'utf8');
    return metadata;
  }

  public readMetadata(): ShadowMetadata | null {
    try {
      const raw = fs.readFileSync(this.paths.metadataPath, 'utf8');
      return JSON.parse(raw) as ShadowMetadata;
    } catch {
      return null;
    }
  }

  public writePid(pid: number): void {
    fs.mkdirSync(this.paths.rootDir, { recursive: true });
    fs.writeFileSync(this.paths.pidFilePath, `${pid}\n`, 'utf8');
    const meta = this.readMetadata();
    if (meta) {
      meta.daemonPid = pid;
      meta.updatedAt = new Date().toISOString();
      fs.writeFileSync(this.paths.metadataPath, JSON.stringify(meta, null, 2) + '\n', 'utf8');
    }
  }

  public readPid(): number | null {
    try {
      const raw = fs.readFileSync(this.paths.pidFilePath, 'utf8').trim();
      const pid = Number.parseInt(raw, 10);
      return Number.isFinite(pid) && pid > 0 ? pid : null;
    } catch {
      return null;
    }
  }

  public clearPid(): void {
    try {
      fs.rmSync(this.paths.pidFilePath, { force: true });
    } catch {
      // ignore
    }
  }

  /**
   * 将绝对路径或相对路径统一规范化为相对于 projectRoot 的 POSIX 路径
   */
  public toProjectRelativePath(filePath: string): string {
    const abs = path.isAbsolute(filePath)
      ? path.resolve(filePath)
      : path.resolve(this.paths.projectRoot, filePath);
    const rel = path.relative(this.paths.projectRoot, abs);
    return rel.split(path.sep).join('/');
  }
}
