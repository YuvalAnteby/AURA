/** The longest delay `setTimeout` takes; it fires a longer one at once. */
const MAX_TIMER_MS = 2_147_483_647;

/** The validated settings. Fields are named (not positional), so adding one never reorders the others. */
export class AppConfig {
  readonly port!: number;
  readonly dbPath!: string;
  readonly mqttUrl!: string;
  readonly mqttUsername?: string;
  readonly mqttPassword?: string;
  /** Swagger UI and the OpenAPI document: off in production (the Docker image sets NODE_ENV). */
  readonly swagger!: boolean;
  /** How many jobs may wait for one node, the running one not counted. */
  readonly jobQueueCapacity!: number;
  /** How long a job may wait for its node before it expires. */
  readonly jobMaxWaitMs!: number;
  /** How long a finished job stays readable. */
  readonly jobRetentionMs!: number;
  /** How long a learned signal waits for its confirmation. */
  readonly learningExpiryMs!: number;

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

  const jobQueueCapacity = positiveInt(env, 'JOB_QUEUE_CAPACITY', 20, errors);
  const jobMaxWaitMs = positiveInt(env, 'JOB_MAX_WAIT_MS', 30_000, errors);
  const jobRetentionMs = positiveInt(env, 'JOB_RETENTION_MS', 600_000, errors);
  const learningExpiryMs = positiveInt(env, 'LEARNING_EXPIRY_MS', 300_000, errors);

  if (errors.length > 0) throw new Error(`Invalid configuration:\n- ${errors.join('\n- ')}`);
  const swagger = env.NODE_ENV !== 'production';
  return new AppConfig({
    port,
    dbPath,
    mqttUrl,
    mqttUsername,
    mqttPassword,
    swagger,
    jobQueueCapacity,
    jobMaxWaitMs,
    jobRetentionMs,
    learningExpiryMs,
  });
}

/**
 * Reads an optional count or duration.
 *
 * @param env The environment.
 * @param name Variable name.
 * @param fallback Value when it is unset.
 * @param errors Collects the problem, if the value is not an integer a timer can take.
 * @returns The number; unusable if a problem was added.
 */
function positiveInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  errors: string[],
): number {
  const value = Number(env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > MAX_TIMER_MS) {
    errors.push(`${name} must be an integer 1-${MAX_TIMER_MS}, got "${env[name]}"`);
  }
  return value;
}
