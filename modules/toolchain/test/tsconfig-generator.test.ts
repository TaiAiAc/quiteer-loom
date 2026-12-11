import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  generateShadowTsconfig,
} from '../../plugins/frontend-diagnostics/src/tsconfig-generator.js';
import { parseJsonc } from '../runtime/host-tsconfig.mjs';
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

test('a package preset inherited through a local config preserves strict diagnostics', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-ts-preset-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'project');
  const pkg = path.join(root, 'node_modules', 'qa-preset');
  fs.mkdirSync(pkg, { recursive: true });
  fs.mkdirSync(path.join(root, 'config'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(pkg, 'tsconfig.json'), '{"compilerOptions":{"strictNullChecks":true},"include":["${configDir}/src/**/*.ts"]}');
  const base = path.join(root, 'config', 'base.json');
  fs.writeFileSync(base, '{"extends":"qa-preset/tsconfig.json"}');
  fs.writeFileSync(path.join(root, 'tsconfig.json'), '{"extends":"./config/base"}');
  fs.writeFileSync(path.join(root, 'src/core.ts'), 'export const greeting: string = null;');
  const ws = new ShadowWorkspace(root, path.join(temp, 'cache'));
  for (const config of [path.join(root, 'tsconfig.json'), generateShadowTsconfig(ws).shadowConfigPath]) {
    const result = spawnSync(process.execPath, [createRequire(import.meta.url).resolve('typescript/bin/tsc'), '-p', config, '--noEmit', '--skipLibCheck'], { encoding: 'utf8' });
    assert.equal(result.status, 2, result.stderr + result.stdout);
    assert.match(result.stdout, /core\.ts.*TS2322/);
  }
  fs.writeFileSync(base, '{"extends":"missing-qa-preset"}');
  assert.throws(() => generateShadowTsconfig(ws), /missing-qa-preset/);
});

test('inherited paths resolve against the declaring config with or without baseUrl', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-ts-alias-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'project');
  for (const dir of ['config/schema', 'schema', 'src']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'schema/model.ts'), 'export const value = 42');
  fs.writeFileSync(path.join(root, 'config/schema/model.ts'), 'export const value = "inherited"');
  fs.writeFileSync(path.join(root, 'src/main.ts'), 'import { value } from "@schema/model"; const answer: number = value;');
  fs.writeFileSync(path.join(root, 'tsconfig.json'), '{"extends":"./config/base.json","include":["src/**/*.ts"]}');
  const ws = new ShadowWorkspace(root, path.join(temp, 'cache'));
  for (const baseUrl of [undefined, '.']) {
    fs.writeFileSync(path.join(root, 'config/base.json'), JSON.stringify({ compilerOptions: {baseUrl, paths:{'@schema/*':['./schema/*']}} }));
    const generated = generateShadowTsconfig(ws);
    for (const config of [generated.sourceConfigPath!, generated.shadowConfigPath]) {
      const result = spawnSync(process.execPath, [createRequire(import.meta.url).resolve('typescript/bin/tsc'), '-p', config,
        '--noEmit', '--skipLibCheck'], { encoding: 'utf8' });
      assert.equal(result.status, 2);
      assert.match(result.stdout, /main\.ts.*TS2322/);
    }
  }
});
