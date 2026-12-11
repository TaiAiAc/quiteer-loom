import fs from 'node:fs';
import path from 'node:path';

function inside(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}
function canonical(file: string): string {
  if (fs.existsSync(file)) return fs.realpathSync(file);
  const parent = path.dirname(file);
  return parent === file ? file : path.join(canonical(parent), path.basename(file));
}
export function assertExternalConfig(project: string, file: string): void {
  if (project && inside(project, canonical(path.resolve(file)))) throw new Error('配置路径位于宿主项目内。');
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('符号链接配置已保留。');
}
