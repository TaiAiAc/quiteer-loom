const textValue = value => String(value ?? '').replace(/\s+/g, ' ').trim();

function findColumn(columns, pattern) {
  return columns.find(key => pattern.test(key));
}

function representativeTitles(rows, column, limit) {
  if (!column) return [];
  const titles = [...new Set(rows.map(row => textValue(row[column])).filter(Boolean))];
  const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
  const words = titles.map(title => new Set([...segmenter.segment(title.slice(0, 160))]
    .filter(w => w.isWordLike && w.segment.length > 1).map(w => w.segment.toLowerCase())));
  const counts = new Map();
  for (const set of words) for (const word of set) counts.set(word, (counts.get(word) || 0) + 1);
  const ranked = titles.map((title, i) => ({
    title, score: [...words[i]].reduce((sum, word) => sum + counts.get(word), 0) / Math.max(1, words[i].size),
  })).sort((a, b) => b.score - a.score);
  return ranked.slice(0, limit).map(item => item.title.slice(0, 100));
}

export function summarizeRows(rows, columns, snapshots, previous) {
  const lines = [`本版共 ${rows.length} 条记录。`];
  const status = findColumn(columns, /状态|进度|^status$|^stage$/i);
  const priority = findColumn(columns, /优先级|紧急程度|priority|severity/i);
  const title = findColumn(columns, /标题|名称|问题|任务|事项|需求|描述|title|name|subject/i)
    ?? columns.find(key => key !== status && key !== priority && rows.some(row => typeof row[key] === 'string' && row[key]));
  if (status) {
    const groups = new Map();
    for (const row of rows) {
      const label = textValue(row[status]) || '未填写';
      groups.set(label, (groups.get(label) ?? 0) + 1);
    }
    if (groups.size) lines.push(`按${status}分布：${[...groups].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k} ${n} 条`).join('、')}。`);
  }
  const attention = rows.filter(row => /阻塞|阻碍|受阻|blocked/i.test(textValue(row[status]))
    || (priority && /^(p[01]|紧急|高|高优先级|urgent|high|critical)$/i.test(textValue(row[priority]))
      && !/已完成|已关闭|已解决|done|closed|resolved/i.test(textValue(row[status]))));
  const titles = representativeTitles(attention.length ? attention : rows, title, 3);
  if (titles.length) lines.push(`${attention.length ? `需关注 ${attention.length} 条，包括` : '代表条目'}：${titles.join('；')}。`);
  if (previous) {
    const old = new Map(previous.map(({ id, content }) => [id, content]));
    const fresh = new Map(snapshots.map(({ id, content }) => [id, content]));
    let added = 0, changed = 0, removed = 0;
    for (const [id, content] of fresh) {
      if (!old.has(id)) added++;
      else if (content !== old.get(id)) changed++;
    }
    for (const id of old.keys()) if (!fresh.has(id)) removed++;
    lines.push(`较上次拉取新增 ${added} 条、更新 ${changed} 条、移除 ${removed} 条。`);
  }
  return lines.join('\n');
}

export function stableContent(row) {
  return JSON.stringify(Object.entries(row).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}
