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

function mockPatientsClient() {
  const calls = [];
  return {
    calls,
    async getPatientSummary(patientId) {
      calls.push(patientId);
      return {
        patient_id: patientId,
        display_name: 'Ada Example',
        status: 'active',
        preferred_channel: 'sms',
        phone: '555-0101',
      };
    },
  };
}

function setup() {
  const publisher = mockPublisher();
  const patientsClient = mockPatientsClient();
  return {
    app: createApp({ publisher, patientsClient, demographicsCache: new Map() }),
    publisher,
    patientsClient,
  };
}

test('POST /api/v2/ehr/:patient_id/records with malformed JSON returns 400 invalid_json without stack text', async () => {
  const { app } = setup();
  const res = await request(app)
    .post('/api/v2/ehr/pat-1001/records')
    .set('Content-Type', 'application/json')
    .send('{"type": ');
  assert.equal(res.status, 400);
  assert.deepEqual(Object.keys(res.body).sort(), ['error', 'message']);
  assert.equal(res.body.error, 'invalid_json');
  assert.equal(typeof res.body.message, 'string');
  const text = JSON.stringify(res.body);
  assert.ok(!text.includes('SyntaxError'));
  assert.ok(!text.includes('entity.parse.failed'));
  assert.ok(!text.includes(' at '));
});

test('POST /api/v2/ehr/:patient_id/records with an oversize body returns 413 payload_too_large', async () => {
  const { app } = setup();
  const res = await request(app)
    .post('/api/v2/ehr/pat-1001/records')
    .send({ type: 'note', note: 'x'.repeat(40 * 1024) });
  assert.equal(res.status, 413);
  assert.equal(res.body.error, 'payload_too_large');
  assert.equal(typeof res.body.message, 'string');
});

test('GET and POST reject non-string/out-of-pattern patient_id before calling the client', async () => {
  const { app, patientsClient } = setup();
  for (const badId of ['pat..1001', 'pat%201001', 'pat%3F1001', 'pat%231001']) {
    const resGet = await request(app).get(`/api/v2/ehr/${badId}/records`);
    assert.equal(resGet.status, 400, badId);
    assert.equal(resGet.body.error, 'validation_error');
    const resPost = await request(app)
      .post(`/api/v2/ehr/${badId}/records`)
      .send({ type: 'note', note: 'Fictional note.' });
    assert.equal(resPost.status, 400, badId);
    assert.equal(resPost.body.error, 'validation_error');
  }
  assert.equal(patientsClient.calls.length, 0);
});

test('POST /api/v2/ehr/:patient_id/records enforces non-empty string type/note', async () => {
  const { app, patientsClient, publisher } = setup();
  for (const body of [
    { note: 'Fictional note.' },
    { type: '', note: 'Fictional note.' },
    { type: 42, note: 'Fictional note.' },
    { type: ['note'], note: 'Fictional note.' },
    { type: 'note' },
    { type: 'note', note: '' },
    { type: 'note', note: 123 },
    { type: 'note', note: {} },
  ]) {
    const res = await request(app).post('/api/v2/ehr/pat-1001/records').send(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, 'validation_error');
  }
  assert.equal(patientsClient.calls.length, 0);
  assert.equal(publisher.calls.length, 0);
});

test('POST /api/v2/ehr/:patient_id/records requires allergies to be an array of strings', async () => {
  const { app, patientsClient, publisher } = setup();
  for (const allergies of ['penicillin', 42, {}, [42], ['sulfa', null], [[]]]) {
    const res = await request(app)
      .post('/api/v2/ehr/pat-1001/records')
      .send({ type: 'note', note: 'Fictional note.', allergies });
    assert.equal(res.status, 400, JSON.stringify(allergies));
    assert.equal(res.body.error, 'validation_error');
  }
  assert.equal(patientsClient.calls.length, 0);
  const resOk = await request(app)
    .post('/api/v2/ehr/pat-1001/records')
    .send({ type: 'note', note: 'Fictional note.', allergies: [] });
  assert.equal(resOk.status, 201);
  assert.equal(publisher.calls.length, 1);
});

test('patientsClient encodes ids with encodeURIComponent (never sends raw reserved chars)', async () => {
  const axios = require('axios');
  const originalGet = axios.get;
  const requestedUrls = [];
  axios.get = async (url) => {
    requestedUrls.push(url);
    return { data: { patient_id: 'pat-1001' } };
  };
  try {
    delete require.cache[require.resolve('../src/clients/patientsClient')];
    const client = require('../src/clients/patientsClient');
    await client.getPatientSummary('pat/1001?x#y');
  } finally {
    axios.get = originalGet;
    delete require.cache[require.resolve('../src/clients/patientsClient')];
  }
  assert.equal(requestedUrls.length, 1);
  assert.ok(requestedUrls[0].includes('/api/v2/patients/pat%2F1001%3Fx%23y/summary'), requestedUrls[0]);
  assert.ok(!requestedUrls[0].includes('pat/1001'), requestedUrls[0]);
});
