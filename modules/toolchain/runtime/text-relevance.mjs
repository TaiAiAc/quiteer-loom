const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

export function terms(text) {
  const segments = segmenter.segment(text.toLowerCase());
  return [...new Set(Array.from(segments).filter(s => s.isWordLike && s.segment.length > 1).map(s => s.segment))];
}

export function relevance(query, text) {
  return matchTerms(terms(query), text);
}

export function matchTerms(words, text) {
  const target = text.toLowerCase();
  return words.reduce((score, term) => score + (target.includes(term) ? term.length : 0), 0);
}
