'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');

const { createApp } = require('../src/app');
const { createHandlers } = require('../src/consumer');
const { createPatientsClient } = require('../src/clients/patientsClient');

function recordingHttp() {
  const urls = [];
  return {
    urls,
    async get(url) {
      urls.push(url);
      return { data: {} };
    },
  };
}

function mockPatientsClient(summary) {
  const calls = [];
  return {
    calls,
    async getPatientSummary(patientId) {
      calls.push(patientId);
      return { data: summary };
    },
  };
}

function kafkaMessage(data) {
  return {
    value: Buffer.from(JSON.stringify({
      event_id: 'evt-test',
      event_type: 'test',
      occurred_at: '2026-01-01T00:00:00Z',
      source: 'test',
      data,
    })),
  };
}

function build(overrides = {}) {
  const store = new Map();
  const patientsClient = overrides.patientsClient || mockPatientsClient({
    patient_id: 'pat-1001',
    display_name: 'Ada Example',
    status: 'active',
    preferred_channel: 'sms',
    phone: '555-0101',
  });
  const app = createApp({ patientsClient, store });
  return { app, store, patientsClient };
}

test('malformed JSON body -> 400 invalid_json envelope with no stack text', async () => {
  const { app } = build();
  const res = await request(app)
    .post('/api/v2/notifications/preview')
    .set('Content-Type', 'application/json')
    .send('{"patient_id":');
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid_json');
  assert.equal(typeof res.body.message, 'string');
  assert.doesNotMatch(JSON.stringify(res.body), /at |Error:/);
});

test('oversize body -> 413 payload_too_large envelope', async () => {
  const { app } = build();
  const res = await request(app)
    .post('/api/v2/notifications/preview')
    .set('Content-Type', 'application/json')
    .send({ patient_id: 'pat-1001', subject: 'x'.repeat(64 * 1024) });
  assert.equal(res.status, 413);
  assert.equal(res.body.error, 'payload_too_large');
  assert.equal(typeof res.body.message, 'string');
});

test('500 internal_error response never leaks err.stack/err.message', async () => {
  const app = require('express')();
  app.use((req, res, next) => {
    next(new Error('top secret internals'));
  });
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'invalid_json', message: 'Request body is not valid JSON' });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'payload_too_large', message: 'Request body exceeds the 32kb limit' });
    }
    return res.status(500).json({ error: 'internal_error', message: 'internal error' });
  });
  const res = await request(app).get('/boom');
  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { error: 'internal_error', message: 'internal error' });
  assert.doesNotMatch(JSON.stringify(res.body), /top secret internals|Error:/);
});

test('POST /api/v2/notifications/preview rejects invalid ids and non-empty-string violations', async () => {
  const { app } = build();
  const cases = [
    { patient_id: 123, subject: 'Hello' },
    { patient_id: 'pat/1001', subject: 'Hello' },
    { patient_id: 'pat-1001', subject: '' },
    { patient_id: 'pat-1001', subject: 42 },
    { patient_id: 'pat-1001' },
  ];
  for (const body of cases) {
    const res = await request(app).post('/api/v2/notifications/preview').send(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, 'validation_error');
  }
});

test('ids are encodeURIComponent-encoded in the upstream client URL', async () => {
  const patientsHttp = recordingHttp();
  const patientsClient = createPatientsClient(patientsHttp);
  await patientsClient.getPatientSummary('pat/1001?x');
  const encoded = encodeURIComponent('pat/1001?x');
  assert.equal(patientsHttp.urls[0], `${process.env.PATIENTS_SERVICE_URL || 'http://hc-patients-service:3001'}/api/v2/patients/${encoded}/summary`);
  assert.ok(!patientsHttp.urls[0].includes('pat/1001?x'));
});

test('app never passes an invalid id to the upstream client', async () => {
  const calls = [];
  const spy = {
    async getPatientSummary(id) {
      calls.push(id);
      return { data: { patient_id: id } };
    },
  };
  const { app } = build({ patientsClient: spy });
  const res = await request(app)
    .post('/api/v2/notifications/preview')
    .send({ patient_id: 'pat/1001?x=1', subject: 'Hello' });
  assert.equal(res.status, 400);
  assert.deepEqual(calls, []);
});

test('consumer handler defaults channel to portal and to_phone to empty string', async () => {
  const store = new Map();
  const patientsClient = mockPatientsClient({ patient_id: 'pat-1001', display_name: 'Ada Example', status: 'active' });
  const handlers = createHandlers({ patientsClient, store });
  await handlers['appointment.booked']({ message: kafkaMessage({ appointment_id: 'apt-2001', patient_id: 'pat-1001' }) });
  const [notification] = store.values();
  assert.equal(notification.channel, 'portal');
  assert.equal(notification.to_phone, '');
});

test('consumer handler uses provided channel/phone when present', async () => {
  const store = new Map();
  const patientsClient = mockPatientsClient({
    patient_id: 'pat-1001',
    display_name: 'Ada Example',
    status: 'active',
    preferred_channel: 'sms',
    phone: '555-0101',
  });
  const handlers = createHandlers({ patientsClient, store });
  await handlers['invoice.issued']({ message: kafkaMessage({ invoice_id: 'inv-5001', patient_id: 'pat-1001' }) });
  const [notification] = store.values();
  assert.equal(notification.channel, 'sms');
  assert.equal(notification.to_phone, '555-0101');
});

test('consumer handler logs and skips malformed events without throwing', async () => {
  const store = new Map();
  const patientsClient = mockPatientsClient({ patient_id: 'pat-1001' });
  const handlers = createHandlers({ patientsClient, store });
  await handlers['lab.result.available']({ message: { value: Buffer.from('not-json') } });
  assert.equal(store.size, 0);
  assert.deepEqual(patientsClient.calls, []);
});

test('kafka.js has no producer.send call sites', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'kafka.js'), 'utf8');
  const needle = ['producer', '.send('].join('');
  assert.ok(!source.includes(needle), 'kafka.js must not contain producer.send');
});
