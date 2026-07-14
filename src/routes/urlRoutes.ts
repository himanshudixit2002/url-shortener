import { Router } from 'express';
import { UrlController } from '../controllers/urlController';

export function buildUrlRoutes(controller: UrlController): Router {
  const router = Router();

  router.post('/shorten', controller.shorten);
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  // Registered last so it cannot shadow the endpoints above.
  router.get('/:code', controller.redirect);

  return router;
}
