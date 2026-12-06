/** The validated settings. Fields are named (not positional), so adding one never reorders the others. */
export class AppConfig {
  readonly port!: number;
  readonly dbPath!: string;
  readonly mqttUrl!: string;
  readonly mqttUsername?: string;
  readonly mqttPassword?: string;
  /** Swagger UI and the OpenAPI document: off in production (the Docker image sets NODE_ENV). */
  readonly swagger!: boolean;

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

  const mqttUrl = env.MQTT_URL ?? 'mqtt://localhost:1883';
  if (!URL.canParse(mqttUrl) || !/^mqtts?:$/.test(new URL(mqttUrl).protocol)) {
    errors.push(`MQTT_URL must be an mqtt:// or mqtts:// URL, got "${mqttUrl}"`);
  }
  const mqttUsername = env.MQTT_USERNAME || undefined;
  const mqttPassword = env.MQTT_PASSWORD || undefined;
  if (mqttUsername && !mqttPassword)
    errors.push('MQTT_PASSWORD is required when MQTT_USERNAME is set');

  if (errors.length > 0) throw new Error(`Invalid configuration:\n- ${errors.join('\n- ')}`);
  const swagger = env.NODE_ENV !== 'production';
  return new AppConfig({ port, dbPath, mqttUrl, mqttUsername, mqttPassword, swagger });
}
