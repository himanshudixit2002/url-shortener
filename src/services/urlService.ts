import { SqliteError } from 'better-sqlite3';
import { UrlRepository, UrlRecord } from '../repositories/urlRepository';
import { validateLongUrl, ValidateOptions } from '../security/urlValidator';
import { AliasConflictError, NotFoundError, ValidationError } from '../errors';

// API route segments can never be aliases, or redirects would shadow them.
const RESERVED_CODES = new Set(['shorten', 'health']);

const ALIAS_PATTERN = /^[0-9a-zA-Z_-]{3,32}$/;

export interface ShortenResult {
  code: string;
  shortUrl: string;
  longUrl: string;
}

export class UrlService {
  constructor(
    private readonly repository: UrlRepository,
    private readonly baseUrl: string,
    private readonly validatorOptions: ValidateOptions = {},
  ) {}

  async shorten(rawUrl: string, alias?: string): Promise<ShortenResult> {
    const longUrl = await validateLongUrl(rawUrl, this.validatorOptions);

    if (alias !== undefined) {
      return this.shortenWithAlias(longUrl, alias);
    }

    // Deliberate: no dedup by long URL — every submission mints a new code so
    // each marketing campaign/channel gets independently trackable analytics.
    const record = this.repository.createWithGeneratedCode(longUrl);
    return this.toResult(record);
  }

  private shortenWithAlias(longUrl: string, alias: string): ShortenResult {
    if (!ALIAS_PATTERN.test(alias)) {
      throw new ValidationError(
        'Alias must be 3-32 characters of letters, digits, hyphen, or underscore.',
      );
    }
    if (RESERVED_CODES.has(alias.toLowerCase())) {
      throw new AliasConflictError(`Alias ${JSON.stringify(alias)} is reserved.`);
    }

    try {
      const record = this.repository.createWithAlias(alias, longUrl);
      return this.toResult(record);
    } catch (err) {
      // UNIQUE constraint is the atomic arbiter — no racy SELECT-then-INSERT.
      if (err instanceof SqliteError && err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        throw new AliasConflictError(`Alias ${JSON.stringify(alias)} is already taken.`);
      }
      throw err;
    }
  }

  resolve(code: string): string {
    const record = this.repository.findByCode(code);
    if (!record) {
      throw new NotFoundError(`No URL found for code ${JSON.stringify(code)}.`);
    }
    return record.longUrl;
  }

  private toResult(record: UrlRecord): ShortenResult {
    return {
      code: record.code,
      shortUrl: `${this.baseUrl}/${record.code}`,
      longUrl: record.longUrl,
    };
  }
}
