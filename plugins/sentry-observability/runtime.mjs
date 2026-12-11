import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

function connection(ctx) {
  const { baseUrl, orgSlug, projectSlug, environment } = ctx.config;
  const token = ctx.config.authToken || process.env.SENTRY_AUTH_TOKEN;
  const base = new URL(baseUrl);
  if (!['https:', 'http:'].includes(base.protocol) || base.search || base.hash || base.username || base.password)
    throw new Error('Invalid Sentry URL');
  const projects = [...new Set(String(projectSlug ?? '').split(',').map(x => x.trim()))].sort();
  if (!token || ![orgSlug, ...projects].every(x => typeof x === 'string' && /^[\w-]+$/.test(x)))
    throw new Error('Missing Sentry configuration');
  async function get(route, params = {}) {
    const url = new URL(base.href.replace(/\/$/, '') + '/api/0/' + route);
    url.search = new URLSearchParams(params).toString();
    const res = await fetch(url, { method: 'GET', redirect: 'error', signal: ctx.signal,
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
    if (!res.ok) throw new Error('Sentry HTTP ' + res.status);
    const clean = value => typeof value === 'string' ? value.replaceAll(token, '[redacted]') : value;
    const data = JSON.parse(await res.text(), (_, value) => clean(value));
    const next = (res.headers.get('link') || '').split(',').find(link => link.includes('rel="next"') && link.includes('results="true"'));
    return { data, cursor: next?.match(/cursor="([^"]+)"/)?.[1] };
  }
  return { projects, orgSlug, environment, get };
}

export async function doctor(ctx) {
  try {
    const { projects, orgSlug, get } = connection(ctx);
    const { data } = await get('');
    if (!data.auth) throw new Error('Authentication required');
    for (const slug of projects) {
      const { data: project } = await get(`projects/${orgSlug}/${slug}/`);
      if (project.slug !== slug) throw new Error('Invalid project');
    }
    return [{ key: 'sentry', label: 'Sentry 鉴权与项目读取', status: 'pass' }];
  } catch (err) {
    return [{ key: 'sentry', label: 'Sentry 鉴权与项目读取', status: 'fail',
      detail: /^Sentry HTTP \d{3}$/.test(err.message) ? err.message : '请检查服务地址、只读 Token 和项目标识。' }];
  }
}

function crashPacket(issue, event) {
  const entry = type => event.entries?.find(e => e.type === type)?.data;
  const errors = (entry('exception')?.values ?? []).map(e => ({
    type: e.type, message: e.value, frames: (e.stacktrace?.frames ?? []).map(f => ({
      file: f.filename ?? f.absPath, function: f.function, line: f.lineNo, context: f.context ?? [],
    })),
  }));
  const tags = Object.fromEntries((event.tags ?? []).filter(t => ['release','os','runtime'].includes(t.key)).map(t => [t.key,t.value]));
  if (!errors.length) errors.push({ type: event.type ?? 'error', message: event.message || event.title || issue.title, frames: [] });
  const packet = { issueId: issue.id, url: issue.permalink, eventId: event.eventID ?? event.id,
    errors, breadcrumbs: (entry('breadcrumbs')?.values ?? []).slice(-20).map(({timestamp, category, level, message}) =>
      ({ timestamp, category, level, message })), release: tags.release ?? event.release?.version ?? null,
    os: tags.os ?? event.contexts?.os?.name ?? null, runtime: tags.runtime ?? event.contexts?.runtime?.name ?? null };
  const lines = ['# Sentry Issue ' + issue.id, issue.permalink,
    [packet.release, packet.os, packet.runtime].filter(Boolean).join(' · '), ''];
  for (const error of errors) {
    lines.push('## ' + error.type, error.message, '');
    for (const frame of error.frames) {
      lines.push('- ' + (frame.file ?? '?') + ':' + (frame.line ?? '?') + ' (' + (frame.function ?? '?') + ')');
      for (const [line, code] of frame.context) lines.push('    ' + line + '  ' + code);
    }
  }
  if (packet.breadcrumbs.length) lines.push('', '## Breadcrumbs');
  for (const crumb of packet.breadcrumbs) {
    lines.push('- ' + [crumb.timestamp, crumb.category, crumb.level, crumb.message].filter(Boolean).join(' · '));
  }
  return { packet, markdown: lines.join('\n') };
}

export async function execute(ctx, action, input) {
  if (action === 'recent') {
    const file = path.join(ctx.cachePath, 'unresolved.json');
    return { issues: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [] };
  }
  const { projects, orgSlug, environment, get } = connection(ctx);
  if (action === 'sentry_get_crash_packet') {
    if (!/^\d+$/.test(input.issueId ?? '')) throw new Error('Invalid issue ID');
    const route = `organizations/${orgSlug}/issues/${input.issueId}/`;
    const { data: issue } = await get(route);
    if (!projects.includes(issue.project?.slug)) throw new Error('Issue outside configured projects');
    return crashPacket(issue, (await get(route + 'events/latest/')).data);
  }
  const regression = action === 'sentry_release_regressions';
  const status = regression ? 'unresolved' : (input.status ?? 'unresolved').replace(/^is:/, '');
  const sort = input.sort ?? 'date';
  if (!['freq','date','user'].includes(sort) || !['unresolved','resolved','ignored'].includes(status))
    throw new Error('Invalid issue filter');
  if (regression && !input.release) throw new Error('Release required');
  const query = ['is:' + status];
  if (input.release) query.push((regression ? 'firstRelease:' : 'release:') + JSON.stringify(input.release));
  const issues = [];
  for (const project of projects) {
    const params = { query: query.join(' '), sort };
    if (input.environment ?? environment) params.environment = input.environment ?? environment;
    const cursors = new Set();
    do {
      const { data, cursor } = await get(`projects/${orgSlug}/${project}/issues/`, params);
      for (const i of data) issues.push({ id: i.id, project, title: i.title, status: i.status,
        count: Number(i.count), userCount: i.userCount, lastSeen: i.lastSeen, url: i.permalink });
      if (!cursor) break;
      if (cursors.has(cursor)) throw new Error('Repeated page');
      cursors.add(cursor);
      params.cursor = cursor;
    } while (true);
  }
  issues.sort((a,b) => (sort === 'freq' ? b.count-a.count : sort === 'user' ? b.userCount-a.userCount :
    Date.parse(b.lastSeen)-Date.parse(a.lastSeen)) || String(a.id).localeCompare(String(b.id),'en'));
  if (!regression && status === 'unresolved') {
    const temp = path.join(ctx.cachePath, randomUUID() + '.tmp');
    try {
      fs.writeFileSync(temp, JSON.stringify(issues), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, path.join(ctx.cachePath, 'unresolved.json'));
    } finally { fs.rmSync(temp, { force: true }); }
  }
  return { issues };
}
