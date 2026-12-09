/** The validated settings. Fields are named (not positional), so adding one never reorders the others. */
export class AppConfig {
  readonly port!: number;
  readonly dbPath!: string;

  constructor(values: AppConfig) {
    Object.assign(this, values);
  }
}

/** Reads and validates the environment once at startup; throws listing every problem. */
export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const errors: string[] = [];
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push(`PORT must be an integer 1-65535, got "${env.PORT}"`);
  }
  const dbPath = env.DB_PATH ?? './aura.db';
  if (dbPath.trim() === '') errors.push('DB_PATH must not be empty');
  if (errors.length > 0) throw new Error(`Invalid configuration:\n- ${errors.join('\n- ')}`);
  return new AppConfig({ port, dbPath });
}
