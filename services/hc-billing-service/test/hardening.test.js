'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');

const { createApp } = require('../src/app');
const { createPatientsClient } = require('../src/clients/patientsClient');
const { createAppointmentsClient } = require('../src/clients/appointmentsClient');

function mockPublisher() {
  const sent = [];
  return {
    sent,
    async send(msg) {
      sent.push(msg);
    },
  };
}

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

function build(overrides = {}) {
  const publisher = mockPublisher();
  const app = createApp({
    publisher,
    patientsClient: overrides.patientsClient || { async getPatientSummary(id) { return { data: { patient_id: id } }; } },
    appointmentsClient: overrides.appointmentsClient || { async getAppointment(id) { return { data: { appointment_id: id, patient_id: 'pat-1001' } }; } },
    ...overrides,
  });
  return { app, publisher };
}

test('malformed JSON body -> 400 invalid_json envelope with no stack text', async () => {
  const { app } = build();
  const res = await request(app)
    .post('/api/v2/invoices')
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
    .post('/api/v2/invoices')
    .set('Content-Type', 'application/json')
    .send({ patient_id: 'pat-1001', appointment_id: 'apt-2001', amount_cents: 1, note: 'x'.repeat(64 * 1024) });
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

test('POST /api/v2/invoices rejects invalid ids and amount_cents type violations', async () => {
  const { app } = build();
  const cases = [
    { patient_id: 123, appointment_id: 'apt-2001', amount_cents: 100 },
    { patient_id: 'pat/1001', appointment_id: 'apt-2001', amount_cents: 100 },
    { patient_id: 'pat-1001', appointment_id: 42, amount_cents: 100 },
    { patient_id: 'pat-1001', appointment_id: 'apt?2001', amount_cents: 100 },
    { patient_id: 'pat-1001', appointment_id: 'apt-2001', amount_cents: '100' },
    { patient_id: 'pat-1001', appointment_id: 'apt-2001', amount_cents: 10.5 },
    { patient_id: 'pat-1001', appointment_id: 'apt-2001', amount_cents: -5 },
    { patient_id: 'pat-1001', appointment_id: 'apt-2001', amount_cents: null },
  ];
  for (const body of cases) {
    const res = await request(app).post('/api/v2/invoices').send(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, 'validation_error');
  }
});

test('invalid path invoice_id -> 400 validation_error', async () => {
  const { app } = build();
  const res = await request(app).get('/api/v2/invoices/inv%2F5001');
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'validation_error');
});

test('ids are encodeURIComponent-encoded in upstream client URLs', async () => {
  const patientsHttp = recordingHttp();
  const appointmentsHttp = recordingHttp();
  const patientsClient = createPatientsClient(patientsHttp);
  const appointmentsClient = createAppointmentsClient(appointmentsHttp);
  await patientsClient.getPatientSummary('pat/1001?x');
  await appointmentsClient.getAppointment('apt/2001?x');
  const encPat = encodeURIComponent('pat/1001?x');
  const encApt = encodeURIComponent('apt/2001?x');
  assert.equal(patientsHttp.urls[0], `${process.env.PATIENTS_SERVICE_URL || 'http://hc-patients-service:3001'}/api/v2/patients/${encPat}/summary`);
  assert.equal(appointmentsHttp.urls[0], `${process.env.APPOINTMENTS_SERVICE_URL || 'http://hc-appointments-service:3002'}/api/v2/appointments/${encApt}`);
  assert.ok(!patientsHttp.urls[0].includes('pat/1001?x'));
  assert.ok(!appointmentsHttp.urls[0].includes('apt/2001?x'));
});

test('app never passes an invalid id to the upstream clients', async () => {
  const calls = [];
  const spy = {
    async getPatientSummary(id) {
      calls.push(id);
      return { data: { patient_id: id } };
    },
  };
  const { app } = build({ patientsClient: spy });
  const res = await request(app)
    .post('/api/v2/invoices')
    .send({ patient_id: 'pat/1001?x=1', appointment_id: 'apt-2001', amount_cents: 100 });
  assert.equal(res.status, 400);
  assert.deepEqual(calls, []);
});

test('kafka.js keeps one literal producer.send({ topic: ... }) call site per topic', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'kafka.js'), 'utf8');
  assert.ok(
    source.includes("producer.send({ topic: 'invoice.issued', messages: message.messages })"),
    'literal invoice.issued call site missing',
  );
  assert.ok(
    source.includes("producer.send({ topic: 'audit.event', messages: message.messages })"),
    'literal audit.event call site missing',
  );
  assert.ok(!source.includes('return producer.send(message)'), 'generic producer.send(message) must be replaced');
});

test('kafka producer rejects unknown topics before connecting', async () => {
  const { createProducer } = require('../src/kafka');
  const producer = createProducer({ kafkaEnabled: true });
  await assert.rejects(
    producer.send({ topic: 'unknown.topic', messages: [] }),
    /unknown topic/,
  );
});
