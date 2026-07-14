import { loadConfig } from './config';
import { openDatabase } from './db/database';
import { createApp } from './app';

const config = loadConfig();
const db = openDatabase(config.databasePath);
const app = createApp({ db, baseUrl: config.baseUrl });

const server = app.listen(config.port, () => {
  console.log(`URL shortener listening on ${config.baseUrl} (db: ${config.databasePath})`);
});

function shutdown(signal: string) {
  console.log(`${signal} received, shutting down…`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
