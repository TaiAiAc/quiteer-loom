import * as fs from 'node:fs';
import path from 'node:path';
import { GraphifyError } from './cache.mjs';

export function readGraph(dir) {
  const file = path.join(dir, 'graphify-out', 'graph.json');
  const info = fs.statSync(file, { throwIfNoEntry: false });
  if (!info) return null;
  try {
    const graph = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(graph.nodes) || !Array.isArray(graph.links)) throw new Error();
    const nodes = new Map(graph.nodes.map(node => {
      if (typeof node.id !== 'string') throw new Error();
      return [node.id, node];
    }));
    if (nodes.size !== graph.nodes.length ||
      graph.links.some(link => !nodes.has(link.source) || !nodes.has(link.target))) throw new Error();
    return { graph, nodes, builtAt: info.mtime.toISOString() };
  } catch {
    throw new GraphifyError('PLUGIN_CALL_FAILED', 'Graphify produced an invalid graph.json.');
  }
}

export function inspectGraph(index, args) {
  const { nodes, graph } = index;
  const adjacency = new Map([...nodes.keys()].map(id => [id, []]));
  for (const edge of graph.links) {
    adjacency.get(edge.source).push({ id: edge.target, edge });
    if (edge.target !== edge.source && (args[0] !== 'path' || !graph.directed)) {
      adjacency.get(edge.target).push({ id: edge.source, edge });
    }
  }

  if (args[0] === 'god-nodes') {
    return [...nodes.keys()].map(id => ({ node: nodes.get(id), degree: adjacency.get(id).length }))
      .sort((a, b) => b.degree - a.degree || (a.node.id < b.node.id ? -1 : 1)).slice(0, 10);
  }
  const find = id => {
    if (nodes.has(id)) return nodes.get(id);
    const matches = [...nodes.values()].filter(node => node.label === id);
    if (matches.length === 1) return matches[0];
    const message = matches.length ? 'Ambiguous node label. Use the node ID.' : 'Graphify node was not found.';
    throw new GraphifyError('PLUGIN_CALL_FAILED', message, { node: id });
  };

  const start = find(args[1]);
  if (args[0] === 'node') return start;
  if (args[0] === 'neighbors') {
    const neighbors = adjacency.get(start.id);
    return { node: start, nodes: [...new Set(neighbors.map(item => item.id))].map(id => nodes.get(id)),
      links: neighbors.map(item => item.edge) };
  }

  const end = find(args[2]);
  const queue = [start.id];
  const visited = new Map([[start.id, null]]);
  for (let i = 0; i < queue.length && !visited.has(end.id); i++) {
    const parent = queue[i];
    for (const { id, edge } of adjacency.get(parent)) {
      if (visited.has(id)) continue;
      visited.set(id, { parent, edge });
      queue.push(id);
    }
  }
  if (!visited.has(end.id)) return { nodes: [], links: [] };
  const route = [end];
  const links = [];
  for (let step = visited.get(end.id); step; step = visited.get(step.parent)) {
    route.push(nodes.get(step.parent));
    links.push(step.edge);
  }
  return { nodes: route.reverse(), links: links.reverse() };
}