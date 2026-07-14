import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { openDatabase, DatabaseConnection } from '../../src/db/database';
import { createApp } from '../../src/app';

const BASE_URL = 'http://sho.rt';

// Fake DNS keeps the suite hermetic (no network).
const fakeDnsTable: Record<string, string[]> = {
  'example.com': ['93.184.216.34'],
  'another.example.org': ['203.0.114.9'],
  'internal.corp.example': ['10.20.30.40'],
  'mixed.example.net': ['93.184.216.34', '192.168.1.10'],
};

const fakeResolver = {
  async lookup(hostname: string) {
    const addrs = fakeDnsTable[hostname];
    if (!addrs) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    return addrs.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  },
};

describe('URL shortener API (integration)', () => {
  let db: DatabaseConnection;
  let app: Express;

  beforeEach(() => {
    db = openDatabase(':memory:');
    app = createApp({ db, baseUrl: BASE_URL, validatorOptions: { resolver: fakeResolver } });
  });

  afterEach(() => {
    db.close();
  });

  describe('POST /shorten → GET /:code round-trip', () => {
    it('shortens a URL and redirects with 301 to the original', async () => {
      const shorten = await request(app)
        .post('/shorten')
        .send({ url: 'https://example.com/landing?utm=x' })
        .expect(201);

      expect(shorten.body.code).toBeTruthy();
      expect(shorten.body.shortUrl).toBe(`${BASE_URL}/${shorten.body.code}`);
      expect(shorten.body.longUrl).toBe('https://example.com/landing?utm=x');

      const redirect = await request(app).get(`/${shorten.body.code}`).expect(301);
      expect(redirect.headers.location).toBe('https://example.com/landing?utm=x');
    });

    it('generates sequential Base62 codes anchored to the DB sequence', async () => {
      const first = await request(app).post('/shorten').send({ url: 'https://example.com/a' }).expect(201);
      const second = await request(app).post('/shorten').send({ url: 'https://example.com/b' }).expect(201);
      expect(first.body.code).toBe('1');
      expect(second.body.code).toBe('2');
    });
  });

  describe('analytical duplicate strategy', () => {
    it('returns a NEW distinct code when the same URL is submitted twice', async () => {
      const url = 'https://example.com/campaign-landing';
      const a = await request(app).post('/shorten').send({ url }).expect(201);
      const b = await request(app).post('/shorten').send({ url }).expect(201);

      expect(a.body.code).not.toBe(b.body.code);

      const ra = await request(app).get(`/${a.body.code}`).expect(301);
      const rb = await request(app).get(`/${b.body.code}`).expect(301);
      expect(ra.headers.location).toBe(url);
      expect(rb.headers.location).toBe(url);
    });
  });

  describe('custom aliases', () => {
    it('accepts a custom alias and redirects through it', async () => {
      const res = await request(app)
        .post('/shorten')
        .send({ url: 'https://example.com/promo', alias: 'summer-sale' })
        .expect(201);

      expect(res.body.code).toBe('summer-sale');
      expect(res.body.shortUrl).toBe(`${BASE_URL}/summer-sale`);

      const redirect = await request(app).get('/summer-sale').expect(301);
      expect(redirect.headers.location).toBe('https://example.com/promo');
    });

    it('returns 409 when the alias is already taken', async () => {
      await request(app)
        .post('/shorten')
        .send({ url: 'https://example.com/one', alias: 'taken' })
        .expect(201);

      const dup = await request(app)
        .post('/shorten')
        .send({ url: 'https://example.com/two', alias: 'taken' })
        .expect(409);
      expect(dup.body.error).toBe('ALIAS_CONFLICT');
    });

    it('returns 409 for reserved aliases that would shadow API routes', async () => {
      for (const alias of ['shorten', 'health']) {
        const res = await request(app)
          .post('/shorten')
          .send({ url: 'https://example.com/x', alias })
          .expect(409);
        expect(res.body.error).toBe('ALIAS_CONFLICT');
      }
    });

    it('returns 400 for aliases with invalid characters or length', async () => {
      for (const alias of ['ab', 'has space', 'emoji😀', 'a'.repeat(33), 'semi;colon']) {
        await request(app)
          .post('/shorten')
          .send({ url: 'https://example.com/x', alias })
          .expect(400);
      }
    });

    it('never collides generated codes with an alias that squats a future code', async () => {
      // Single-char aliases shaped like near-term generated codes are
      // already impossible (min length 3).
      await request(app)
        .post('/shorten')
        .send({ url: 'https://example.com/squat', alias: '2' })
        .expect(400);

      // 'abc' is a valid future generated code; the repository reserves its
      // preimage so the generator must skip it.
      await request(app)
        .post('/shorten')
        .send({ url: 'https://example.com/squat', alias: 'abc' })
        .expect(201);

      const gen = await request(app).post('/shorten').send({ url: 'https://example.com/g' }).expect(201);
      expect(gen.body.code).not.toBe('abc');

      const redirect = await request(app).get(`/${gen.body.code}`).expect(301);
      expect(redirect.headers.location).toBe('https://example.com/g');
    });
  });

  describe('404 handling', () => {
    it('returns 404 for unknown codes', async () => {
      const res = await request(app).get('/doesNotExist').expect(404);
      expect(res.body.error).toBe('NOT_FOUND');
    });

    it('returns 404 for codes with characters outside any valid code shape', async () => {
      await request(app).get('/no-such-alias').expect(404);
    });
  });

  describe('SSRF protection (end-to-end)', () => {
    const maliciousUrls = [
      'http://localhost:8080/admin',
      'http://127.0.0.1/secrets',
      'http://10.0.0.1/internal',
      'http://192.168.1.1/router',
      'http://169.254.169.254/latest/meta-data/iam/',
      'http://[::1]:6379/',
      'https://internal.corp.example/wiki', // fake DNS → 10.20.30.40
      'https://mixed.example.net/',         // fake DNS → mixed public+private
      'file:///etc/passwd',
      'https://user:pass@example.com/',
    ];

    for (const url of maliciousUrls) {
      it(`rejects ${url} with 422`, async () => {
        const res = await request(app).post('/shorten').send({ url }).expect(422);
        expect(res.body.error).toBe('UNSAFE_URL');
      });
    }

    it('rejects unresolvable hostnames with 422', async () => {
      await request(app)
        .post('/shorten')
        .send({ url: 'https://nope.invalid/' })
        .expect(422);
    });
  });

  describe('request validation', () => {
    it('returns 400 when url is missing', async () => {
      const res = await request(app).post('/shorten').send({}).expect(400);
      expect(res.body.error).toBe('VALIDATION_ERROR');
    });

    it('returns 400 for non-string url', async () => {
      await request(app).post('/shorten').send({ url: 42 }).expect(400);
    });

    it('returns 400 for malformed URL strings', async () => {
      await request(app).post('/shorten').send({ url: 'definitely not a url' }).expect(400);
    });

    it('returns 400 for invalid JSON bodies', async () => {
      const res = await request(app)
        .post('/shorten')
        .set('Content-Type', 'application/json')
        .send('{"url": ')
        .expect(400);
      expect(res.body.error).toBe('VALIDATION_ERROR');
    });
  });

  describe('health check', () => {
    it('responds ok', async () => {
      const res = await request(app).get('/health').expect(200);
      expect(res.body.status).toBe('ok');
    });
  });
});
