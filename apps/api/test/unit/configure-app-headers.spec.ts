/**
 * The API never names its framework (an outside check of the live site, 2026-12-12, found
 * `X-Powered-By: Express` on api.smartfleetpk.com). Express sends that header on every answer unless it is
 * turned off, so configureApp, which main.ts and every API test use, turns it off; Caddy's API sites strip
 * it as well (infrastructure/aws/Caddyfile, checked by check-caddy-site.sh).
 * A small app with no database: one route, with and without configureApp.
 */
import { Controller, Get, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { configureApp } from '../../src/common/bootstrap/configure-app';
import { http } from '../helpers/http';

@Controller('ping')
class PingController {
  @Get()
  ping(): { ok: boolean } {
    return { ok: true };
  }
}

/** The app: configureApp reads only cors.origins from the config. */
async function smallApp(configured: boolean): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [ConfigModule.forRoot({ ignoreEnvFile: true, load: [() => ({ cors: { origins: [] } })] })],
    controllers: [PingController],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  if (configured) configureApp(app);
  await app.init();
  return app;
}

describe('configureApp: no X-Powered-By header', () => {
  it('an answer, a 404 and the link page path carry no X-Powered-By', async () => {
    const app = await smallApp(true);
    try {
      const api = http(app);
      const ok = await api.get('/api/v1/ping').expect(200);
      expect(ok.body).toEqual({ ok: true });
      const missing = await api.get('/api/v1/no-such-route').expect(404);
      const linkPage = await api.get('/c/no-such-token').expect(404);
      for (const [name, res] of [['answer', ok], ['404', missing], ['/c/ path', linkPage]] as const) {
        expect({ name, poweredBy: res.headers['x-powered-by'] }).toEqual({ name, poweredBy: undefined });
      }
    } finally {
      await app.close();
    }
  });

  it('without configureApp, Express sends it (what the setting turns off)', async () => {
    const app = await smallApp(false);
    try {
      const res = await http(app).get('/ping').expect(200);
      expect(res.headers['x-powered-by']).toBe('Express');
    } finally {
      await app.close();
    }
  });
});
