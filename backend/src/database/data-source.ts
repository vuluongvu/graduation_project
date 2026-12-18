import { DataSource } from 'typeorm';

// migration script will be executed by node, so we need to check the environment variables here as well

for (const key of [
  'DB_HOST',
  'DB_PORT',
  'DB_USERNAME',
  'DB_PASSWORD',
  'DB_NAME',
]) {
  if (process.env[key] === undefined) throw new Error('Missing ' + key);
}

export default new DataSource({
  type: 'mysql',
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  synchronize: false,
  migrations: [`${import.meta.dirname.replaceAll('\\', '/')}/migrations/*.js`],
});
