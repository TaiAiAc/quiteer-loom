export const defaultTimeoutMs: number;
export function validDbType(value: unknown): boolean;
export function validTimeout(value: unknown): boolean;
export function parseDsn(value: unknown): { type: string; file?: string; secrets?: string[] } | undefined;
