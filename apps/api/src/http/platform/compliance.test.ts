// story: P8-03 · rule 11 · final review: the compliance routes' authentication covers
// /v1/platform/compliance/* only, so it never refuses another platform module's routes (the
// reconciliation routes, #150, bring their own).
import { describe, expect, it } from 'vitest';
import { createApp } from '../../app';

describe('platform compliance authentication scope', () => {
  it('a /v1/platform/ path outside compliance is not refused by the compliance middleware', async () => {
    // No platform deps: the compliance middleware refuses everything it covers.
    const app = createApp();
    app.get('/v1/platform/recon/ping', (c) => c.json({ ok: true }));
    const res = await app.request('/v1/platform/recon/ping');
    expect(res.status).toBe(200);
  });

  it('every compliance route still needs authentication', async () => {
    const app = createApp();
    const id = '00000000-0000-4000-8000-000000000001';
    for (const [method, path] of [
      ['GET', '/v1/platform/compliance/cases'],
      ['GET', `/v1/platform/compliance/cases/${id}`],
      ['POST', `/v1/platform/compliance/cases/${id}/assign`],
      ['POST', `/v1/platform/compliance/cases/${id}/decision`],
      ['POST', `/v1/platform/compliance/cases/${id}/rescreen`],
    ] as const) {
      const res = await app.request(path, { method });
      expect([path, res.status]).toEqual([path, 401]);
    }
  });
});
