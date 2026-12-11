export function normalizeWorkspacePath(path: string): string {
  const slashes = path.trim().replaceAll('\\', '/').replace(/\/$/, '');
  return /^[a-z]:/i.test(slashes) ? slashes.toLowerCase() : slashes;
}

export function canCreateGitSnapshot(project: string, daemonProject: string | undefined, enabled: boolean, connecting: boolean): boolean {
  return enabled && !connecting && !!project.trim() && !!daemonProject
    && normalizeWorkspacePath(project) === normalizeWorkspacePath(daemonProject);
}
