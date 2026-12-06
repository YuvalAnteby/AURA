import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { loadConfig } from './config.js';
import { setupSwagger } from './swagger.js';

const config = loadConfig(process.env);
const app = await NestFactory.create(AppModule.register(config));
app.enableShutdownHooks();
if (config.swagger) setupSwagger(app);
await app.listen(config.port);
