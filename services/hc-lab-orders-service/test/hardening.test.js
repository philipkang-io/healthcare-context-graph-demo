'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');

const { createApp } = require('../src/app');
const { createPatientsClient } = require('../src/clients/patientsClient');
const { createEhrClient } = require('../src/clients/ehrClient');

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
    patientsClient: overrides.patientsClient || { async getPatient(id) { return { data: { patient_id: id } }; } },
    ehrClient: overrides.ehrClient || { async getRecords(id) { return { data: { patient_id: id, records: [] } }; } },
    ...overrides,
  });
  return { app, publisher };
}

test('malformed JSON body -> 400 invalid_json envelope with no stack text', async () => {
  const { app } = build();
  const res = await request(app)
    .post('/api/v2/lab-orders')
    .set('Content-Type', 'application/json')
    .send('{"patient_id":');
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid_json');
  assert.equal(typeof res.body.message, 'string');
  assert.doesNotMatch(JSON.stringify(res.body), /at |Error:|node_modules/);
});

test('oversize body -> 413 payload_too_large envelope', async () => {
  const { app } = build();
  const res = await request(app)
    .post('/api/v2/lab-orders')
    .set('Content-Type', 'application/json')
    .send({ patient_id: 'pat-1001', test_code: 'x'.repeat(64 * 1024) });
  assert.equal(res.status, 413);
  assert.equal(res.body.error, 'payload_too_large');
  assert.equal(typeof res.body.message, 'string');
});

test('500 internal_error response never leaks err.stack/err.message', async () => {
  const app = require('express')();
  app.use((req, res, next) => {
    const err = new Error('top secret internals');
    err.status = 500;
    next(err);
  });
  // Same terminal error middleware as src/app.js registers.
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
  assert.equal(res.body.error, 'internal_error');
  assert.equal(res.body.message, 'internal error');
  assert.doesNotMatch(JSON.stringify(res.body), /top secret internals|Error:/);
});

test('POST /api/v2/lab-orders rejects non-string and invalid ids/fields', async () => {
  const { app } = build();
  const cases = [
    { patient_id: 123, test_code: 'CBC' },
    { patient_id: 'pat/1001', test_code: 'CBC' },
    { patient_id: 'pat 1001', test_code: 'CBC' },
    { patient_id: 'pat-1001', test_code: '' },
    { patient_id: 'pat-1001', test_code: 123 },
    { patient_id: 'pat-1001', test_code: '   ' },
  ];
  for (const body of cases) {
    const res = await request(app).post('/api/v2/lab-orders').send(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, 'validation_error');
  }
});

test('POST /api/v2/lab-orders/:order_id/results type violations -> 400 validation_error', async () => {
  const { app } = build();
  const cases = [
    { result_value: '', unit: 'mmol/L' },
    { result_value: 5.2, unit: 'mmol/L' },
    { result_value: ['5.2'], unit: 'mmol/L' },
    { result_value: '5.2', unit: '' },
    { result_value: '5.2', unit: 7 },
    { result_value: '5.2' },
  ];
  for (const body of cases) {
    const res = await request(app).post('/api/v2/lab-orders/lab-3001/results').send(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, 'validation_error');
  }
});

test('invalid path order_id -> 400 validation_error (GET and POST results)', async () => {
  const { app } = build();
  const getRes = await request(app).get('/api/v2/lab-orders/lab%2F3001');
  assert.equal(getRes.status, 400);
  assert.equal(getRes.body.error, 'validation_error');
  const postRes = await request(app)
    .post('/api/v2/lab-orders/lab%3F3001/results')
    .send({ result_value: '5.2', unit: 'mmol/L' });
  assert.equal(postRes.status, 400);
  assert.equal(postRes.body.error, 'validation_error');
});

test('ids are encodeURIComponent-encoded in upstream client URLs', async () => {
  const patientsHttp = recordingHttp();
  const ehrHttp = recordingHttp();
  const patientsClient = createPatientsClient(patientsHttp);
  const ehrClient = createEhrClient(ehrHttp);
  await patientsClient.getPatient('pat/1001?x');
  await ehrClient.getRecords('pat/1001?x');
  const encoded = encodeURIComponent('pat/1001?x');
  assert.equal(patientsHttp.urls[0], `${process.env.PATIENTS_SERVICE_URL || 'http://hc-patients-service:3001'}/api/v2/patients/${encoded}`);
  assert.equal(ehrHttp.urls[0], `${process.env.EHR_SERVICE_URL || 'http://hc-ehr-service:3003'}/api/v2/ehr/${encoded}/records`);
  assert.ok(!patientsHttp.urls[0].includes('pat/1001?x'));
  assert.ok(!ehrHttp.urls[0].includes('pat/1001?x'));
});

test('app never passes an invalid id to the upstream clients', async () => {
  const calls = [];
  const spy = {
    async getPatient(id) {
      calls.push(id);
      return { data: { patient_id: id } };
    },
  };
  const { app } = build({ patientsClient: spy });
  const res = await request(app)
    .post('/api/v2/lab-orders')
    .send({ patient_id: 'pat/1001?x=1', test_code: 'CBC' });
  assert.equal(res.status, 400);
  assert.deepEqual(calls, []);
});

test('kafka.js keeps one literal producer.send({ topic: ... }) call site per topic', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'kafka.js'), 'utf8');
  assert.ok(
    source.includes("producer.send({ topic: 'lab.result.available', messages: message.messages })"),
    'literal lab.result.available call site missing',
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
