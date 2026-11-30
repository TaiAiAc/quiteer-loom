import fs from 'node:fs/promises';
import path from 'node:path';

// Vite serves index.html before it compiles the Vue application. Compile the local
// entry and its direct imports once so malformed entry SFCs surface at startup.
async function checkEntries(server) {
  const file = path.join(server.config.root, 'index.html');
  const html = await server.transformIndexHtml('/', await fs.readFile(file, 'utf8'));
  const entries = [];
  for (const [tag] of html.matchAll(/<script\b[^>]*>/gi)) {
    if (!/\btype\s*=\s*["']module["']/i.test(tag)) continue;
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (!src || /^(?:[a-z]+:|\/\/)/i.test(src) || src.endsWith('/@vite/client')) continue;
    const url = new URL(src, 'http://localhost' + server.config.base);
    const id = url.pathname.startsWith(server.config.base)
      ? '/' + url.pathname.slice(server.config.base.length) : url.pathname;
    entries.push(id + url.search);
  }
  for (const entry of entries) {
    await server.transformRequest(entry);
    const node = await server.moduleGraph.getModuleByUrl(entry);
    for (const dep of node?.importedModules ?? []) {
      if (dep.file && !dep.file.includes('/node_modules/')) await server.transformRequest(dep.url);
    }
  }
}

export function readinessProbe(route) {
  return {
    name: 'loom-dev-readiness',
    configureServer(server) {
      let checked;
      server.middlewares.use(async (req, res, next) => {
        if (req.url !== route) return next();
        try {
          checked ??= checkEntries(server);
          await checked;
          res.end(route);
        } catch (err) {
          res.statusCode = 500;
          res.end(String(err));
        }
      });
    },
  };
}
