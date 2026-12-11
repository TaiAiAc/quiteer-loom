import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function doctor(projectRoot, signal) {
  const options = { signal, timeout: 5_000, windowsHide: true };
  let version;
  try {
    version = (await exec('git', ['--version'], options)).stdout.trim();
  } catch {
    signal.throwIfAborted();
    return [{ key: 'git', label: 'Git', status: 'fail', detail: 'Git 无法运行' }];
  }
  const checks = [{ key: 'git', label: 'Git', status: 'pass', detail: version }];
  const inside = await exec('git', ['-C', projectRoot, 'rev-parse', '--is-inside-work-tree'], options)
    .then(result => result.stdout.trim() === 'true', () => false);
  signal.throwIfAborted();
  return [...checks, { key: 'worktree', label: 'Git 工作树', status: inside ? 'pass' : 'warn',
    ...(inside ? {} : { detail: '当前目录没有可用的 Git 工作树' }) }];
}
