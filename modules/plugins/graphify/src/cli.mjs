#!/usr/bin/env node
import * as fs from 'node:fs';
import path from 'node:path';
import { cacheBytes, checkCache, GraphifyError, projectCache, withCache } from './cache.mjs';
import { diagnose, extract, INSTALL, PIN } from './engine.mjs';
import { inspectGraph, readGraph } from './graph.mjs';

function badRequest() {
  throw new GraphifyError('INVALID_PLUGIN_REQUEST',
    'Expected doctor, build [--full], query node|neighbors <node>, query path <from> <to>, god-nodes, status, or cache clear. Options: --project <directory>, --json.');
}

function parse(argv) {
  const args = [];
  let project;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--project') {
      if (project || !argv[i + 1] || argv[i + 1].startsWith('--')) badRequest();
      project = argv[++i];
    } else if (arg === '--json' && !json) json = true;
    else args.push(arg);
  }
  const [command, sub, ...rest] = args;
  const checksOnly = command === 'doctor' && sub === '--checks' && !rest.length;
  const simple = ['doctor', 'build', 'status', 'god-nodes'].includes(command) && args.length === 1;
  const special = !rest.length && ((command === 'build' && sub === '--full') || (command === 'cache' && sub === 'clear'));
  const query = command === 'query' && ((['node', 'neighbors'].includes(sub) && rest.length === 1)
    || (sub === 'path' && rest.length === 2)) && rest.every(Boolean);
  if (!simple && !special && !query && !checksOnly) badRequest();
  return { args, project: project ?? process.cwd(), checksOnly };
}

function status(current, directory) {
  const index = readGraph(current);
  const metadata = path.join(current, 'build.json');
  return {
    builtAt: index?.builtAt ?? null, nodes: index?.graph.nodes.length ?? 0,
    edges: index?.graph.links.length ?? 0, cacheBytes: cacheBytes(directory),
    ...(index && fs.existsSync(metadata) && JSON.parse(fs.readFileSync(metadata, 'utf8'))),
  };
}

async function execute({ args, project, checksOnly }, signal) {
  project = fs.realpathSync(project);
  if (!fs.statSync(project).isDirectory()) badRequest();
  const cache = projectCache(project);
  const [command, sub, ...rest] = args;
  if (['status', 'cache'].includes(command) && !checkCache(project, cache)) {
    return command === 'status' ? { builtAt: null, nodes: 0, edges: 0, cacheBytes: 0 } : { cleared: true };
  }
  return withCache(project, cache, async (current, previous) => {
    switch (command) {
      case 'status': return status(current, cache);
      case 'cache':
        for (const name of fs.readdirSync(cache)) {
          if (name !== '.lock') fs.rmSync(path.join(cache, name), { recursive: true });
        }
        return { cleared: true };
      case 'query':
      case 'god-nodes': {
        const index = readGraph(current);
        if (!index) throw new GraphifyError('PLUGIN_CALL_FAILED', 'Build a Graphify graph first.');
        return inspectGraph(index, command === 'query' ? [sub, ...rest] : [command]);
      }
      default: {
        const stage = fs.mkdtempSync(path.join(cache, '.stage-'));
        try {
          const { engine, checks } = await diagnose(stage, signal);
          if (checksOnly) return checks;
          if (!engine) throw new GraphifyError('PLUGIN_RUNTIME_UNAVAILABLE', 'Graphify runtime is unavailable.',
            { checks, installCmd: INSTALL });
          if (command === 'doctor') return { checks };
          const metadataFile = path.join(current, 'build.json');
          const incremental = sub !== '--full' && fs.existsSync(metadataFile)
            && JSON.parse(fs.readFileSync(metadataFile, 'utf8')).graphifyVersion === PIN && readGraph(current);
          if (incremental) fs.cpSync(path.join(current, 'graphify-out'), path.join(stage, 'graphify-out'),
            { recursive: true, preserveTimestamps: true });
          const diagnostics = await extract(engine, project, stage, signal);
          signal.throwIfAborted();
          cacheBytes(stage);
          if (!readGraph(stage)) throw new GraphifyError('PLUGIN_CALL_FAILED', 'Graphify did not produce a graph.');
          fs.writeFileSync(path.join(stage, 'build.json'), JSON.stringify({
            graphifyVersion: PIN, pythonVersion: engine.python, scope: project, diagnostics,
          }));
          if (fs.existsSync(current)) fs.renameSync(current, previous);
          fs.renameSync(stage, current);
          if (fs.existsSync(previous)) fs.rmSync(previous, { recursive: true });
          return { ...status(current, cache), mode: incremental ? 'incremental' : 'full' };
        } finally {
          fs.rmSync(stage, { recursive: true, force: true });
        }
      }
    }
  });
}

const controller = new AbortController();
const cancel = () => controller.abort();
process.on('SIGINT', cancel);
process.on('SIGTERM', cancel);
try {
  const options = parse(process.argv.slice(2));
  const result = await execute(options, controller.signal);
  console.log(JSON.stringify(options.checksOnly ? result : { ok: true, result }));
} catch (error) {
  const code = error instanceof GraphifyError ? error.code : controller.signal.aborted ? 'PLUGIN_TIMEOUT' : 'PLUGIN_CALL_FAILED';
  console.log(JSON.stringify({ ok: false, code, message: error.message, incomplete: true, ...error.details }));
  process.exitCode = code === 'INVALID_PLUGIN_REQUEST' ? 2 : 1;
} finally {
  process.off('SIGINT', cancel);
  process.off('SIGTERM', cancel);
}