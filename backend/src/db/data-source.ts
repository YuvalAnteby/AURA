// Used only by the TypeORM CLI (migration:* scripts), run against the compiled dist/.
// The scripts load .env like dev/start do, so DB_PATH points at the same database as the app.
import { DataSource } from 'typeorm';
import { loadConfig } from '../config.js';
import { dataSourceOptions } from './options.js';

export default new DataSource(dataSourceOptions(loadConfig(process.env).dbPath));
