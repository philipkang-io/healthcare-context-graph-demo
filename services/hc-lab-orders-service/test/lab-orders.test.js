'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const { createApp } = require('../src/app');

function mockPublisher() {
  const sent = [];
  return {
    sent,
    async send(msg) {
      sent.push(msg);
    },
  };
}

function okPatientsClient() {
  return {
    async getPatient(patientId) {
      return { data: { patient_id: patientId, first_name: 'Ada', last_name: 'Example', status: 'active' } };
    },
  };
}

function okEhrClient() {
  return {
    async getRecords(patientId) {
      return { data: { patient_id: patientId, records: [{ record_id: 'ehr-6001', type: 'note', note: 'fictional' }] } };
    },
  };
}

function build(overrides = {}) {
  const publisher = mockPublisher();
  const app = createApp({
    publisher,
    patientsClient: overrides.patientsClient || okPatientsClient(),
    ehrClient: overrides.ehrClient || okEhrClient(),
    ...overrides,
  });
  return { app, publisher };
}

test('GET /health returns ok', async () => {
  const { app } = build();
  const res = await request(app).get('/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok', service: 'hc-lab-orders-service' });
});

test('POST /api/v2/lab-orders creates an order (happy path)', async () => {
  const { app, publisher } = build();
  const res = await request(app)
    .post('/api/v2/lab-orders')
    .send({ patient_id: 'pat-1001', test_code: 'BMP' });
  assert.equal(res.status, 201);
  assert.equal(res.body.patient_id, 'pat-1001');
  assert.equal(res.body.test_code, 'BMP');
  assert.equal(res.body.status, 'ordered');
  assert.match(res.body.order_id, /^lab-\d+$/);
  assert.equal(publisher.sent.length, 1);
  assert.equal(publisher.sent[0].topic, 'audit.event');
  const value = JSON.parse(publisher.sent[0].messages[0].value);
  assert.equal(value.event_type, 'audit.event');
  assert.equal(value.source, 'hc-lab-orders-service');
  assert.equal(value.data.resource_type, 'lab_order');
  assert.equal(value.data.resource_id, res.body.order_id);
  assert.equal(value.data.actor, 'hc-lab-orders-service');
  assert.equal(publisher.sent[0].messages[0].key, res.body.order_id);
});

test('POST /api/v2/lab-orders returns 400 when fields are missing', async () => {
  const { app } = build();
  const res = await request(app).post('/api/v2/lab-orders').send({ patient_id: 'pat-1001' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'validation_error');
});

test('POST /api/v2/lab-orders maps upstream 404 to 404 patient_not_found', async () => {
  const notFound = () => {
    const err = new Error('Request failed with status code 404');
    err.response = { status: 404 };
    throw err;
  };
  const { app } = build({ patientsClient: { getPatient: notFound } });
  const res = await request(app)
    .post('/api/v2/lab-orders')
    .send({ patient_id: 'pat-9999', test_code: 'BMP' });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'patient_not_found');
});

test('POST /api/v2/lab-orders maps upstream failure to 502 upstream_unavailable', async () => {
  const boom = async () => {
    throw new Error('connect ECONNREFUSED');
  };
  const { app } = build({ ehrClient: { getRecords: boom } });
  const res = await request(app)
    .post('/api/v2/lab-orders')
    .send({ patient_id: 'pat-1001', test_code: 'BMP' });
  assert.equal(res.status, 502);
  assert.equal(res.body.error, 'upstream_unavailable');
});

test('GET /api/v2/lab-orders/:order_id returns seeded order', async () => {
  const { app } = build();
  const res = await request(app).get('/api/v2/lab-orders/lab-3001');
  assert.equal(res.status, 200);
  assert.equal(res.body.order_id, 'lab-3001');
  assert.equal(res.body.patient_id, 'pat-1001');
});

test('GET /api/v2/lab-orders/:order_id returns 404 for unknown order', async () => {
  const { app } = build();
  const res = await request(app).get('/api/v2/lab-orders/lab-9999');
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'lab_order_not_found');
});

test('POST /api/v2/lab-orders/:order_id/results marks order resulted and publishes events', async () => {
  const { app, publisher } = build();
  const res = await request(app)
    .post('/api/v2/lab-orders/lab-3001/results')
    .send({ result_value: '5.2', unit: 'mmol/L' });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'resulted');
  assert.equal(publisher.sent.length, 2);
  assert.equal(publisher.sent[0].topic, 'lab.result.available');
  const value = JSON.parse(publisher.sent[0].messages[0].value);
  assert.equal(value.event_type, 'lab.result.available');
  assert.equal(value.data.order_id, 'lab-3001');
  assert.equal(value.data.patient_id, 'pat-1001');
  assert.equal(publisher.sent[0].messages[0].key, 'lab-3001');
  assert.equal(publisher.sent[1].topic, 'audit.event');
});

test('POST /api/v2/lab-orders/:order_id/results returns 404 for unknown order', async () => {
  const { app } = build();
  const res = await request(app)
    .post('/api/v2/lab-orders/lab-9999/results')
    .send({ result_value: '5.2', unit: 'mmol/L' });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'lab_order_not_found');
});

test('POST /api/v2/lab-orders/:order_id/results returns 400 when fields are missing', async () => {
  const { app } = build();
  const res = await request(app).post('/api/v2/lab-orders/lab-3001/results').send({});
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'validation_error');
});
