// POSIX 上反斜杠属于文件名，必须与 git diff --name-only -z 的路径保持一致。
function gitPath(file: string): string {
  return process.platform === 'win32' ? file.replace(/\\/g, '/') : file;
}

/**
 * 使用 `git status --porcelain=v1 -z` 按 NUL 记录严格解析，保留首行状态空格（避免 ` M alpha.ts` 被 trim 截成 `lpha.ts`）
 */
export function parsePorcelainV1Z(rawOutput: string): string[] {
  const files: string[] = [];
  const records = rawOutput.split('\0');
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    if (!rec || rec.length < 4) continue;
    const x = rec[0];
    const y = rec[1];
    const filePath = gitPath(rec.slice(3));
    if (filePath) {
      files.push(filePath);
    }
    // Rename / Copy 在 -z 模式下会紧跟一条原路径记录，一并纳入并跳过消费
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      const origPath = records[i + 1];
      if (origPath) {
        files.push(gitPath(origPath));
        i += 1;
      }
    }
  }
  return files;
}
