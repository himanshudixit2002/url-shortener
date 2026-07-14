import express, { Express, NextFunction, Request, Response } from 'express';
import type { DatabaseConnection } from './db/database';
import { UrlRepository } from './repositories/urlRepository';
import { UrlService } from './services/urlService';
import { UrlController } from './controllers/urlController';
import { buildUrlRoutes } from './routes/urlRoutes';
import { AppError } from './errors';
import type { ValidateOptions } from './security/urlValidator';

export interface AppOptions {
  db: DatabaseConnection;
  baseUrl: string;
  /** Injectable DNS resolver so integration tests never hit the network. */
  validatorOptions?: ValidateOptions;
}

export function createApp({ db, baseUrl, validatorOptions }: AppOptions): Express {
  const repository = new UrlRepository(db);
  const service = new UrlService(repository, baseUrl, validatorOptions);
  const controller = new UrlController(service);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  app.use(buildUrlRoutes(controller));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.status).json({ error: err.code, message: err.message });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Request body is not valid JSON.' });
      return;
    }
    console.error('Unhandled error:', err);
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' });
  });

  return app;
}
