import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { exceptionPushRoutes } from './exception-push.js';
import { regionMappingRoutes } from './region-mapping.js';

describe('sub-app menu guards stay on their own paths', () => {
  it('does not reject unrelated /api routes', async () => {
    const app = new Hono();
    app.route('/api', exceptionPushRoutes);
    app.route('/api', regionMappingRoutes);
    app.get('/api/merchants/master', (c) => c.json({ ok: true }));
    app.get('/api/sales-forecast-versions', (c) => c.json({ ok: true }));

    const merchants = await app.request('http://localhost/api/merchants/master');
    const forecast = await app.request('http://localhost/api/sales-forecast-versions');
    assert.equal(merchants.status, 200);
    assert.equal(forecast.status, 200);

    const guarded = await app.request('http://localhost/api/logistics/exception-push/settings');
    assert.equal(guarded.status, 401);
    const mapping = await app.request('http://localhost/api/region-mapping/stations');
    assert.equal(mapping.status, 401);
  });
});
