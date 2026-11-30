import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  acquireFileLocks,
  atomicWriteFile,
  listActiveFileLocks,
  releaseFileLocksDetailed,
} from '../src/tools/file-locks.js';
import { ShadowWorkspace } from '../src/workspace/shadow-workspace.js';

function makeDirs(): { proj: string; cache: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-lock-atomic-'));
  const proj = path.join(root, 'app');
  const cache = path.join(root, 'cache');
  fs.mkdirSync(proj);
  return { proj, cache, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('atomicWriteFile never exposes an empty or partial locks.json to a tight reader', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-atomic-file-'));
  const file = path.join(dir, 'locks.json');
  const resultFile = path.join(dir, 'reader.json');
  const stopFile = path.join(dir, 'stop');
  const readerSrc = `
    const fs = require('node:fs');
    const file = process.argv[1];
    const resultFile = process.argv[2];
    const stopFile = process.argv[3];
    let reads = 0, parseFailures = 0, empty = 0;
    while (!fs.existsSync(stopFile)) {
      reads += 1;
      try {
        if (!fs.existsSync(file)) continue;
        const buf = fs.readFileSync(file);
        if (buf.length === 0) { empty += 1; parseFailures += 1; continue; }
        const parsed = JSON.parse(buf.toString('utf8'));
        if (!Array.isArray(parsed)) parseFailures += 1;
      } catch { parseFailures += 1; }
    }
    fs.writeFileSync(resultFile, JSON.stringify({ reads, parseFailures, empty }));
  `;
  const reader = spawn(process.execPath, ['-e', readerSrc, file, resultFile, stopFile], {
    stdio: 'ignore',
  });
  await new Promise((r) => setTimeout(r, 20));

  for (let i = 0; i < 400; i += 1) {
    const payload =
      JSON.stringify(
        Array.from({ length: 8 }, (_, j) => ({
          file: `src/f${j}.ts`,
          sessionId: `s${i}`,
          caller: 'codex',
          acquiredAt: new Date().toISOString(),
          expiresAt: Date.now() + 60_000,
        })),
        null,
        2,
      ) + '\n';
    atomicWriteFile(file, payload);
  }
  fs.writeFileSync(stopFile, '1');
  await new Promise<void>((resolve, reject) => {
    reader.on('exit', () => resolve());
    reader.on('error', reject);
    setTimeout(() => reject(new Error('reader did not exit')), 5000);
  });
  const { reads, parseFailures, empty } = JSON.parse(fs.readFileSync(resultFile, 'utf8')) as {
    reads: number;
    parseFailures: number;
    empty: number;
  };
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(reads > 0, 'reader should have sampled the file');
  assert.equal(empty, 0, `reader saw ${empty} empty files in ${reads} reads`);
  assert.equal(parseFailures, 0, `reader saw ${parseFailures} parse failures in ${reads} reads`);
});

test('listActiveFileLocks does not write when the document is unchanged', () => {
  const { proj, cache, cleanup } = makeDirs();
  try {
    const ws = new ShadowWorkspace(proj, cache);
    acquireFileLocks(ws, { sessionId: 'A', caller: 'codex', files: ['a.ts'] });
    const file = path.join(ws.paths.rootDir, 'locks.json');
    const before = fs.statSync(file);
    const first = fs.readFileSync(file);
    listActiveFileLocks(ws);
    const after = fs.statSync(file);
    const second = fs.readFileSync(file);
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.deepEqual(second, first);
    const leftovers = fs
      .readdirSync(ws.paths.rootDir)
      .filter((n) => n.includes('.tmp') || n.startsWith('.locks.json.'));
    assert.deepEqual(leftovers, []);
  } finally {
    cleanup();
  }
});

test("passing sessionId and file releases only that session's specified file", () => {
  const { proj, cache, cleanup } = makeDirs();
  try {
    const ws = new ShadowWorkspace(proj, cache);
    acquireFileLocks(ws, { sessionId: 'A', caller: 'codex', files: ['a.ts', 'b.ts'] });
    acquireFileLocks(ws, { sessionId: 'B', caller: 'claude-code', files: ['c.ts'] });
    const res = releaseFileLocksDetailed(ws, { sessionId: 'A', file: 'a.ts' });
    assert.deepEqual(res.releasedFiles, ['a.ts']);
    assert.deepEqual(res.locks.map((l) => `${l.sessionId}:${l.file}`).sort(), ['A:b.ts', 'B:c.ts']);
  } finally {
    cleanup();
  }
});
