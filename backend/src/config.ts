export class AppConfig {
  constructor(readonly port: number) {}
}

/** Reads and validates the environment once at startup; throws listing every problem. */
export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const errors: string[] = [];
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push(`PORT must be an integer 1-65535, got "${env.PORT}"`);
  }
  if (errors.length > 0) throw new Error(`Invalid configuration:\n- ${errors.join('\n- ')}`);
  return new AppConfig(port);
}
