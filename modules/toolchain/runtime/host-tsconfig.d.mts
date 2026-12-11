export function stripJsonCommentsAndTrailingCommas(input: string): string;
export function parseJsonc<T = Record<string, unknown>>(content: string): T;
export function detectHostTsconfig(projectRoot: string, explicitName?: string): string | null;
