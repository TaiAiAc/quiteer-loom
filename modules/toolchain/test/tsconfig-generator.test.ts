import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  generateShadowTsconfig,
  parseJsonc,
} from '../src/config/tsconfig-generator.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';

test('parseJsonc strips comments and trailing commas while preserving URLs in strings', () => {
  const raw = `{
    // single line comment
    "compilerOptions": {
      "strict": true, /* inline block comment */
      "paths": { "@/*": ["./src/*"], },
    },
    "note": "https://example.com/a//b/*not-a-comment*/"
  }`;
  const parsed = parseJsonc<Record<string, unknown>>(raw);
  assert.equal(parsed.note, 'https://example.com/a//b/*not-a-comment*/');
});

test('generateShadowTsconfig strips baseUrl, rewrites paths, and injects @vue/content-mapper', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-ts-test-'));
  const hostRepo = path.join(tmpRoot, 'vue-desktop-app');
  const cacheDir = path.join(tmpRoot, 'cache');
  fs.mkdirSync(hostRepo, { recursive: true });

  fs.writeFileSync(
    path.join(hostRepo, 'package.json'),
    JSON.stringify({ name: 'demo', dependencies: { vue: '^3.5.0' } }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(hostRepo, 'tsconfig.json'),
    `{
      // host tsconfig with deprecated TS 7 baseUrl
      "compilerOptions": {
        "strict": true,
        "baseUrl": ".",
        "importsNotUsedAsValues": "remove",
        "paths": {
          "@/*": ["src/*"]
        }
      },
      "vueCompilerOptions": {
        "target": 3.5
      },
      "include": ["src/**/*.ts", "src/**/*.vue"]
    }`,
    'utf8',
  );

  const ws = new ShadowWorkspace(hostRepo, cacheDir);
  const res = generateShadowTsconfig(ws);

  assert.equal(res.vueMapperInjected, true);
  assert.ok(res.strippedOptions.includes('baseUrl'));
  assert.ok(res.strippedOptions.includes('importsNotUsedAsValues'));

  const generated = JSON.parse(fs.readFileSync(res.shadowConfigPath, 'utf8'));
  assert.equal(generated.compilerOptions.baseUrl, undefined);
  assert.equal(generated.compilerOptions.noEmit, true);
  assert.equal(generated.compilerOptions.pretty, false);
  assert.equal(generated.contentMappers[0].package, '@vue/content-mapper');
  assert.deepEqual(generated.contentMappers[0].extensions, ['.vue']);
  assert.deepEqual(generated.contentMappers[0].options, { target: 3.5 });

  // 验证重写后的 paths 相对 shadow configDir 精确解析回 hostRepo/src/*
  const resolvedAlias = path.resolve(ws.paths.configDir, generated.compilerOptions.paths['@/*'][0]);
  assert.equal(resolvedAlias, path.join(ws.paths.projectRoot, 'src', '*'));

  fs.rmSync(tmpRoot, { recursive: true, force: true });
});
