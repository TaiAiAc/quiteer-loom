import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// The desktop bundle keeps npm dependencies beside the toolchain, not the plugins.
export const requireToolchain = createRequire(new URL('../../../toolchain/package.json', import.meta.url));
const { parse: parseToml } = requireToolchain('smol-toml');
const { parse: parseYaml } = requireToolchain('yaml');

const ignored = new Set(['node_modules', 'target', 'dist', 'build', 'vendor', 'coverage']);
const names = ['package.json', 'Cargo.toml', 'pubspec.yaml'];
const groups = {
  npm: ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'],
  cargo: ['dependencies', 'dev-dependencies', 'build-dependencies'],
  pub: ['dependencies', 'dev_dependencies', 'dependency_overrides'],
};

export class DependencyScanError extends Error {
  code = 'CONTEXT7_SCAN_FAILED';
}

const entries = value => Object.entries(value && typeof value === 'object' && !Array.isArray(value) ? value : {});

function versionRange(value) {
  // Avoid returning filesystem paths or authenticated Git and registry URLs as versions.
  return typeof value === 'string' && /^(?:any|latest|[vV]?[\d~^<>=*xX][\da-zA-Z.*+^~<>=| -]*)$/.test(value)
    ? value : null;
}

export function scanDependencies(projectRoot) {
  const libraries = [];
  const manifests = [];

  function visit(dir, depth, workspaceDependencies = {}) {
    const children = fs.readdirSync(dir, { withFileTypes: true });
    const files = new Set(children.filter(child => child.isFile()).map(child => child.name));
    for (const name of names) {
      if (!files.has(name)) continue;
      const file = path.join(dir, name);
      const manifest = path.relative(projectRoot, file).split(path.sep).join('/');
      try {
        const input = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
        const ecosystem = name === 'package.json' ? 'npm' : name === 'Cargo.toml' ? 'cargo' : 'pub';
        const parsed = { npm: JSON.parse, cargo: parseToml, pub: parseYaml }[ecosystem](input);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TypeError();
        manifests.push(manifest);
        if (parsed.workspace && ecosystem === 'cargo') workspaceDependencies = parsed.workspace.dependencies ?? {};

        function collect(tables, target = null) {
          for (const group of groups[ecosystem]) {
            for (const [alias, declaration] of entries(tables[group])) {
              const dependency = ecosystem === 'cargo' && declaration?.workspace === true
                ? workspaceDependencies[alias] : declaration;
              let name = ecosystem === 'cargo' ? dependency?.package ?? alias : alias;
              let version = typeof dependency === 'string' ? dependency : dependency?.version;
              if (ecosystem === 'npm' && typeof version === 'string') {
                const npmAlias = /^npm:((?:@[^/]+\/)?[^@/]+)@(.+)$/.exec(version);
                if (npmAlias) [, name, version] = npmAlias;
              }
              libraries.push({ ecosystem, name, version: versionRange(version), alias, group, manifest, target });
            }
          }
        }

        collect(parsed);
        if (ecosystem === 'cargo') {
          for (const [target, tables] of entries(parsed.target)) collect(tables, target);
        }
      } catch {
        throw new DependencyScanError(`Could not read dependency manifest: ${manifest}`);
      }
    }
    if (depth === 3) return;
    for (const child of children) {
      if (child.isDirectory() && !child.name.startsWith('.') && !ignored.has(child.name)) {
        visit(path.join(dir, child.name), depth + 1, workspaceDependencies);
      }
    }
  }

  try {
    projectRoot = fs.realpathSync(projectRoot);
    visit(projectRoot, 0);
  } catch (error) {
    if (error instanceof DependencyScanError) throw error;
    throw new DependencyScanError('Could not read project dependency manifests.');
  }
  const key = library => JSON.stringify([library.ecosystem, library.name, library.manifest, library.group, library.target, library.alias]);
  libraries.sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
  return { manifests: manifests.sort(), libraries };
}
