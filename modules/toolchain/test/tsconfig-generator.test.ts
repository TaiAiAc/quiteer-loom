import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  generateShadowTsconfig,
  projectInputs,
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

test('#168 shadow inputs agree with host defaults, files-only and explicit empty lists', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-inputs-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'host');
  for (const dir of ['src', 'tests', 'dist', 'generated']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, 'bad.ts'), 'const n: number = "bad";');
  }
  const ws = new ShadowWorkspace(root, path.join(temp, 'cache'));
  const files = ['tests/bad.ts'];
  for (const config of [{}, { files }, { files, include: [] }, { exclude: [] },
    { exclude: ['tests'] }, { compilerOptions: { outDir: 'generated' } }]) {
    fs.writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify(config));
    const generated = generateShadowTsconfig(ws);
    assert.deepEqual(projectInputs(generated.shadowConfigPath).sort(), projectInputs(generated.sourceConfigPath!).sort());
  }
});

test('#169 trailing commas after comments leave escaped strings and paths intact', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-jsonc-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'host');
  fs.mkdirSync(root);
  const value = 'a",} // /*,]*/ \\,  ]';
  const config = `{
    "note": ${JSON.stringify(value)},
    "compilerOptions": {"paths": {"actual": ["./src/actual,]/index.ts", /* tail */ ],}},
    // trailing comment
  }`;
  assert.equal(parseJsonc<{ note: string }>(config).note, value);
  fs.writeFileSync(path.join(root, 'tsconfig.json'), config);
  const ws = new ShadowWorkspace(root, path.join(temp, 'cache'));
  const shadow = JSON.parse(fs.readFileSync(generateShadowTsconfig(ws).shadowConfigPath, 'utf8'));
  assert.equal(path.resolve(ws.paths.configDir, shadow.compilerOptions.paths.actual[0]),
    path.join(root, 'src/actual,]/index.ts'));
});
