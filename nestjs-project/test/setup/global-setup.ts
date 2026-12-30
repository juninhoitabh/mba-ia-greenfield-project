// First import: the data source reads the variables on load.
import './test-env';
import {
  DeleteObjectsCommand,
  paginateListObjectsV2,
  S3Client,
} from '@aws-sdk/client-s3';
import { DataSource } from 'typeorm';
import databaseConfig from '../../src/config/database.config';
import storageConfig from '../../src/config/storage.config';
import { AppDataSource } from '../../src/database/data-source';

async function emptyBucket(): Promise<void> {
  const { bucket, endpoint, region, accessKey, secretKey } = storageConfig();
  const client = new S3Client({
    endpoint,
    region,
    credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
    forcePathStyle: true,
  });
  for await (const { Contents } of paginateListObjectsV2(
    { client },
    { Bucket: bucket },
  )) {
    if (!Contents) continue;
    const Objects = Contents.map(({ Key }) => ({ Key }));
    await client.send(
      new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects } }),
    );
  }
  client.destroy();
}

async function recreateDatabase(): Promise<void> {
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

export default async function globalSetup(): Promise<void> {
  await recreateDatabase();
  await emptyBucket();
}
