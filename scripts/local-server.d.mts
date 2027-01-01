export function requestedHost(args: string[]): string;
export function bindRefusal(args: string[], env?: Record<string, string | undefined>): string | null;

export function exitCodeOf(code: number | null, signal: NodeJS.Signals | null): number;
