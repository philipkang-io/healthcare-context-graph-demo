// Hardening rules (see docs/ARCHITECTURE.md "Validation & hardening rules"):
// express.json({ limit: '32kb' }) plus the terminal error middleware.
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');

function freshCounters() {
  return { patients_created: 0, patients_updated: 0, audit_events: 0 };
}

test('malformed JSON returns 400 invalid_json with a clean {error,message} envelope', async () => {
  const app = createApp({ counters: freshCounters() });
  const res = await request(app)
    .post('/api/v2/analytics/summary')
    .set('Content-Type', 'application/json')
    .send('{"patients_created": ');
  assert.equal(res.status, 400);
  assert.deepEqual(Object.keys(res.body).sort(), ['error', 'message']);
  assert.equal(res.body.error, 'invalid_json');
  assert.equal(typeof res.body.message, 'string');
  const text = JSON.stringify(res.body);
  assert.ok(!text.includes('SyntaxError'));
  assert.ok(!text.includes('entity.parse.failed'));
  assert.ok(!text.includes(' at '));
});

test('oversize body returns 413 payload_too_large', async () => {
  const app = createApp({ counters: freshCounters() });
  const res = await request(app)
    .post('/api/v2/analytics/summary')
    .set('Content-Type', 'application/json')
    .send(`{"data":"${'x'.repeat(40 * 1024)}"}`);
  assert.equal(res.status, 413);
  assert.deepEqual(Object.keys(res.body).sort(), ['error', 'message']);
  assert.equal(res.body.error, 'payload_too_large');
  assert.equal(typeof res.body.message, 'string');
});

test('routes keep working normally after the error middleware is registered', async () => {
  const app = createApp({ counters: freshCounters() });
  const res = await request(app).get('/api/v2/analytics/summary');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { patients_created: 0, patients_updated: 0, audit_events: 0 });
  const health = await request(app).get('/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, { status: 'ok', service: 'hc-analytics-service' });
});
