export class UserError extends Error {}
export class CleanupCancelled extends Error {}

export function hasDiscordCode(error: unknown, code: number): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === code
  );
}

// Never serialize Discord request objects: they can contain credentials or content.
export function safeError(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code;
    if (
      typeof code === 'number' ||
      (typeof code === 'string' && /^[A-Z_\d]+$/.test(code))
    ) {
      return `Request failed (code ${code}).`;
    }
  }
  if (error instanceof UserError) return error.message;
  return 'Operation failed; check bot permissions, connectivity, and access to the state file.';
}
