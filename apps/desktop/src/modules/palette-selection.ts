export function activePaletteCommand<T extends { id: string }>(
  query: string, matches: readonly T[], selectedId?: string,
): T | undefined {
  if (selectedId !== undefined) return matches.find(command => command.id === selectedId);
  return query.trim() ? matches[0] : undefined;
}
