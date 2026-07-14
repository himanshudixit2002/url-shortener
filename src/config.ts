import 'dotenv/config';

export interface Config {
  port: number;
  databasePath: string;
  baseUrl: string;
}

export function loadConfig(): Config {
  const port = Number(process.env.PORT ?? 3000);
  const databasePath = process.env.DATABASE_PATH ?? './data.sqlite';
  const baseUrl = (process.env.BASE_URL ?? `http://localhost:${port}`).replace(/\/+$/, '');
  return { port, databasePath, baseUrl };
}
