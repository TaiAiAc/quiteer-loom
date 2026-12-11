import * as fs from 'node:fs';
import path from 'node:path';
const sources = new Map(Object.entries({
  '.rs': 'rust', '.vue': 'vue', '.dart': 'flutter', '.ts': 'typescript', '.tsx': 'typescript',
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.py': 'python', '.go': 'go',
  '.java': 'java', '.c': 'c', '.cpp': 'cpp', '.cc': 'cpp', '.hpp': 'cpp',
}));
const ignored = new Set(['build', 'coverage', 'dist', 'graphify-out', 'node_modules', 'target', 'vendor']);

function sourceStacks(dir, stacks, depth = 0) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    if (item.name.startsWith('.')) continue;
    if (item.isFile()) {
      const stack = sources.get(path.extname(item.name).toLowerCase());
      if (stack) stacks.add(stack);
    } else if (depth < 3 && item.isDirectory() && !ignored.has(item.name)) {
      sourceStacks(path.join(dir, item.name), stacks, depth + 1);
    }
  }
}

export function graphifyStacks(project) {
  const found = new Set();
  sourceStacks(project, found);
  return found;
}
