import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const manifest = new URL('../plugin.json', import.meta.url);
const entry = fileURLToPath(new URL('./cli.mjs', import.meta.url));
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

export function connectGraphify(runtime, project, command, id, projectStacks, runProcess) {
  if (command !== 'plugin_list' && command !== 'plugin_status' && id !== 'graphify') return;
  const found = new Set();
  if (command === 'plugin_list' || (id !== 'graphify' && !runtime.has('graphify'))) {
    sourceStacks(project, found);
  }
  if ((found.size || id === 'graphify') && !runtime.has('graphify')) {
    runtime.register(JSON.parse(fs.readFileSync(manifest, 'utf8')), {
      doctor: async ctx => JSON.parse(await runProcess(entry, ['doctor', '--checks', '--project', project], ctx)),
    });
  }
  if (command === 'plugin_list') {
    const stacks = projectStacks(project);
    const list = runtime.list(stacks);
    const graphify = list.find(item => item.manifest.id === 'graphify');
    if (graphify) {
      graphify.matchedStacks = graphify.manifest.recommendedForStacks.filter(stack => stacks.has(stack) || found.has(stack));
      graphify.recommended = graphify.matchedStacks.length > 0;
    }
    return list;
  }
}
