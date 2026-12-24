/**
 * Describes a caught value for the log.
 *
 * @param error What was thrown.
 * @returns Its message, or the value as a string if it is not an `Error`.
 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
