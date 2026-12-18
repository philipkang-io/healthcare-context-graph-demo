// Hardening rules (see docs/ARCHITECTURE.md "Validation & hardening rules").
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');

function mockPublisher() {
  const calls = [];
  return {
    calls,
    async publish(topic, key, value) {
      calls.push({ topic, key, value });
    },
  };
}

function mockPatientsClient(behavior = {}) {
  const calls = [];
  return {
    calls,
    async getPatient(patientId) {
      calls.push(patientId);
      if (behavior.error) {
        throw behavior.error;
      }
      return { patient_id: patientId, status: 'active' };
    },
  };
}

function setup() {
  const publisher = mockPublisher();
  const patientsClient = mockPatientsClient();
  return { app: createApp({ publisher, patientsClient }), publisher, patientsClient };
}

test('POST /api/v2/appointments with malformed JSON returns 400 invalid_json without stack text', async () => {
  const { app } = setup();
  const res = await request(app)
    .post('/api/v2/appointments')
    .set('Content-Type', 'application/json')
    .send('{"patient_id": ');
  assert.equal(res.status, 400);
  assert.deepEqual(Object.keys(res.body).sort(), ['error', 'message']);
  assert.equal(res.body.error, 'invalid_json');
  assert.equal(typeof res.body.message, 'string');
  const text = JSON.stringify(res.body);
  assert.ok(!text.includes('SyntaxError'));
  assert.ok(!text.includes('entity.parse.failed'));
  assert.ok(!text.includes(' at '));
});

test('POST /api/v2/appointments with an oversize body returns 413 payload_too_large', async () => {
  const { app } = setup();
  const res = await request(app)
    .post('/api/v2/appointments')
    .send({ patient_id: 'pat-1001', start_time: '2026-03-01T10:00:00Z', reason: 'x'.repeat(40 * 1024) });
  assert.equal(res.status, 413);
  assert.equal(res.body.error, 'payload_too_large');
  assert.equal(typeof res.body.message, 'string');
});

test('POST /api/v2/appointments rejects non-string and out-of-pattern patient_id values', async () => {
  const { app, patientsClient } = setup();
  for (const badId of [123, {}, ['pat-1001'], null, 'pat 1001', 'pat.1001', 'pat/1001', 'pat?1001', 'pat#1001']) {
    const res = await request(app)
      .post('/api/v2/appointments')
      .send({ patient_id: badId, start_time: '2026-03-01T10:00:00Z', reason: 'Checkup' });
    assert.equal(res.status, 400, JSON.stringify(badId));
    assert.equal(res.body.error, 'validation_error');
  }
  assert.equal(patientsClient.calls.length, 0);
});

test('GET and cancel reject out-of-pattern appointment_id values', async () => {
  const { app } = setup();
  for (const badId of ['apt..2001', 'apt%202001', 'apt%3F2001']) {
    const resGet = await request(app).get(`/api/v2/appointments/${badId}`);
    assert.equal(resGet.status, 400, badId);
    assert.equal(resGet.body.error, 'validation_error');
    const resCancel = await request(app).post(`/api/v2/appointments/${badId}/cancel`);
    assert.equal(resCancel.status, 400, badId);
    assert.equal(resCancel.body.error, 'validation_error');
  }
});

test('POST /api/v2/appointments enforces ISO-8601 start_time and non-empty string reason', async () => {
  const { app, patientsClient, publisher } = setup();
  const base = { patient_id: 'pat-1001', start_time: '2026-03-01T10:00:00Z', reason: 'Checkup' };
  for (const startTime of ['2026-03-01', 'next tuesday', '2026-13-01T10:00:00Z', 1735689600, null, {}]) {
    const res = await request(app).post('/api/v2/appointments').send({ ...base, start_time: startTime });
    assert.equal(res.status, 400, JSON.stringify(startTime));
    assert.equal(res.body.error, 'validation_error');
  }
  for (const reason of ['', '   ', 42, ['x'], null, {}]) {
    const res = await request(app).post('/api/v2/appointments').send({ ...base, reason });
    assert.equal(res.status, 400, JSON.stringify(reason));
    assert.equal(res.body.error, 'validation_error');
  }
  const resOk = await request(app).post('/api/v2/appointments')
    .send({ ...base, start_time: '2026-03-01T10:00:00+01:00' });
  assert.equal(resOk.status, 201);
  assert.equal(patientsClient.calls.length, 1);
  assert.equal(publisher.calls.length, 2);
});

test('patientsClient encodes ids with encodeURIComponent (never sends raw reserved chars)', async () => {
  const axios = require('axios');
  const originalGet = axios.get;
  const requestedUrls = [];
  axios.get = async (url) => {
    requestedUrls.push(url);
    return { data: { patient_id: 'pat-1001', status: 'active' } };
  };
  try {
    delete require.cache[require.resolve('../src/clients/patientsClient')];
    const client = require('../src/clients/patientsClient');
    await client.getPatient('pat/1001?x#y');
  } finally {
    axios.get = originalGet;
    delete require.cache[require.resolve('../src/clients/patientsClient')];
  }
  assert.equal(requestedUrls.length, 1);
  assert.ok(requestedUrls[0].includes('/api/v2/patients/pat%2F1001%3Fx%23y'), requestedUrls[0]);
  assert.ok(!requestedUrls[0].includes('pat/1001'), requestedUrls[0]);
});
