// First import: the data source reads the variables on load.
import './test-env';
import { DataSource } from 'typeorm';
import databaseConfig from '../../src/config/database.config';
import { AppDataSource } from '../../src/database/data-source';

export default async function globalSetup(): Promise<void> {
  const { name, host, port, username, password } = databaseConfig();
  const admin = new DataSource({
    type: 'postgres',
    host,
    port,
    username,
    password,
    database: 'postgres',
  });
  await admin.initialize();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${name}"`);
  await admin.destroy();

  await AppDataSource.initialize();
  await AppDataSource.runMigrations();
  await AppDataSource.destroy();
}
