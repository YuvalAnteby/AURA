import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { AppModule } from '../../backend/dist/app.module.js';
import { AppConfig } from '../../backend/dist/config.js';
import { setupSwagger } from '../../backend/dist/swagger.js';

// Use the backend's own Nest runtime and test broker, not another set of server dependencies.
const backend = createRequire(new URL('../../backend/package.json', import.meta.url));
const { NestFactory } = backend('@nestjs/core');
const generate = process.argv.includes('--generate');

/**
 * Start a loopback-only MQTT broker with retained ESP status messages.
 * @returns {Promise<string>} Broker URL. Startup or publishing errors abort the test server.
 */
async function startBroker() {
  const { Aedes } = backend('aedes');
  const { connectAsync } = backend('mqtt');
  const broker = await Aedes.createBroker();
  const server = createServer(broker.handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `mqtt://127.0.0.1:${server.address().port}`;
  const esp = await connectAsync(url);
  await esp.publishAsync('aura/esp-a1b2c3/status', 'online', { retain: true });
  await esp.publishAsync('aura/esp-d4e5f6/status', 'offline', { retain: true });
  await esp.endAsync();
  return url;
}

const config = new AppConfig({
  dbPath: ':memory:',
  port: generate ? 0 : 4317,
  mqttUrl: generate ? 'mqtt://127.0.0.1:1' : await startBroker(),
  swagger: generate,
});
const app = await NestFactory.create(AppModule.register(config), { logger: ['error'] });
if (generate) setupSwagger(app);
await app.listen(config.port, '127.0.0.1');

if (generate) {
  try {
    const { default: openapiTS, astToString } = await import('openapi-typescript');
    const schema = await openapiTS(new URL('/docs/openapi.json', await app.getUrl()));
    await writeFile(new URL('../src/api/schema.d.ts', import.meta.url), astToString(schema));
  } finally {
    await app.close();
  }
}
