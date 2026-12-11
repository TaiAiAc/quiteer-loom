import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function doctor(signal) {
  const windows = process.platform === 'win32';
  const command = windows ? 'netstat' : 'lsof';
  try {
    await exec(command, windows ? ['-ano', '-p', 'TCP'] : ['-v'], {
      signal, timeout: 5_000, windowsHide: true,
    });
    return [{ key: 'tcp-listeners', label: command, status: 'pass' }];
  } catch (error) {
    signal.throwIfAborted();
    return [{ key: 'tcp-listeners', label: command, status: 'fail',
      detail: error.code === 'ENOENT' ? '未找到本机端口扫描工具' : '本机端口扫描工具未能运行' }];
  }
}
