import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { UrlService } from '../services/urlService';
import { ValidationError } from '../errors';

const shortenBodySchema = z.object({
  url: z.string().min(1).max(2048),
  alias: z.string().optional(),
});

export class UrlController {
  constructor(private readonly service: UrlService) {}

  shorten = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = shortenBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(parsed.error.issues.map((i) => i.message).join(' '));
      }
      const { url, alias } = parsed.data;
      const result = await this.service.shorten(url, alias);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  };

  redirect = (req: Request, res: Response, next: NextFunction): void => {
    try {
      const longUrl = this.service.resolve(req.params.code as string);
      // 301: mappings are immutable, so caching is safe. Trade-off: cached
      // redirects bypass server-side click counting (see README write-up).
      res.redirect(301, longUrl);
    } catch (err) {
      next(err);
    }
  };
}
