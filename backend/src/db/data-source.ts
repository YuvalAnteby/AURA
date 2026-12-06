// Used only by the TypeORM CLI (migration:* scripts), run against the compiled dist/.
import { DataSource } from 'typeorm';
import { loadConfig } from '../config.js';
import { dataSourceOptions } from './options.js';

export default new DataSource(dataSourceOptions(loadConfig(process.env).dbPath));
