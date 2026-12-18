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

function ehrClientWithAllergies(allergies) {
  return {
    async getRecords(patientId) {
      return {
        data: {
          patient_id: patientId,
          records: [{ record_id: 'ehr-6001', type: 'note', note: 'fictional', allergies }],
        },
      };
    },
  };
}

function build(overrides = {}) {
  const publisher = mockPublisher();
  const app = createApp({
    publisher,
    patientsClient: overrides.patientsClient || okPatientsClient(),
    ehrClient: overrides.ehrClient || ehrClientWithAllergies(['Penicillin']),
    ...overrides,
  });
  return { app, publisher };
}

test('GET /health returns ok', async () => {
  const { app } = build();
  const res = await request(app).get('/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok', service: 'hc-pharmacy-service' });
});

test('POST /api/v2/prescriptions issues a prescription (happy path)', async () => {
  const { app, publisher } = build();
  const res = await request(app)
    .post('/api/v2/prescriptions')
    .send({ patient_id: 'pat-1001', medication: 'Atorvastatin', dose: '20mg' });
  assert.equal(res.status, 201);
  assert.equal(res.body.patient_id, 'pat-1001');
  assert.equal(res.body.medication, 'Atorvastatin');
  assert.equal(res.body.dose, '20mg');
  assert.equal(res.body.status, 'issued');
  assert.match(res.body.prescription_id, /^rx-\d+$/);
  assert.equal(publisher.sent.length, 2);
  assert.equal(publisher.sent[0].topic, 'prescription.issued');
  const value = JSON.parse(publisher.sent[0].messages[0].value);
  assert.equal(value.event_type, 'prescription.issued');
  assert.equal(value.source, 'hc-pharmacy-service');
  assert.equal(value.data.patient_id, 'pat-1001');
  assert.equal(publisher.sent[0].messages[0].key, res.body.prescription_id);
  assert.equal(publisher.sent[1].topic, 'audit.event');
  const audit = JSON.parse(publisher.sent[1].messages[0].value);
  assert.equal(audit.data.resource_type, 'prescription');
  assert.equal(audit.data.resource_id, res.body.prescription_id);
  assert.equal(audit.data.actor, 'hc-pharmacy-service');
});

test('POST /api/v2/prescriptions returns 400 when fields are missing', async () => {
  const { app } = build();
  const res = await request(app)
    .post('/api/v2/prescriptions')
    .send({ patient_id: 'pat-1001', medication: 'Atorvastatin' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'validation_error');
});

test('POST /api/v2/prescriptions returns 409 allergy_conflict when medication is a known allergy', async () => {
  const { app, publisher } = build();
  const res = await request(app)
    .post('/api/v2/prescriptions')
    .send({ patient_id: 'pat-1001', medication: 'Penicillin', dose: '250mg' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'allergy_conflict');
  assert.equal(publisher.sent.length, 0);
});

test('POST /api/v2/prescriptions maps upstream 404 to 404 patient_not_found', async () => {
  const notFound = async () => {
    const err = new Error('Request failed with status code 404');
    err.response = { status: 404 };
    throw err;
  };
  const { app } = build({ patientsClient: { getPatient: notFound } });
  const res = await request(app)
    .post('/api/v2/prescriptions')
    .send({ patient_id: 'pat-9999', medication: 'Atorvastatin', dose: '20mg' });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'patient_not_found');
});

test('POST /api/v2/prescriptions maps upstream failure to 502 upstream_unavailable', async () => {
  const boom = async () => {
    throw new Error('connect ECONNREFUSED');
  };
  const { app } = build({ ehrClient: { getRecords: boom } });
  const res = await request(app)
    .post('/api/v2/prescriptions')
    .send({ patient_id: 'pat-1001', medication: 'Atorvastatin', dose: '20mg' });
  assert.equal(res.status, 502);
  assert.equal(res.body.error, 'upstream_unavailable');
});

test('GET /api/v2/prescriptions/:prescription_id returns seeded prescription', async () => {
  const { app } = build();
  const res = await request(app).get('/api/v2/prescriptions/rx-4001');
  assert.equal(res.status, 200);
  assert.equal(res.body.prescription_id, 'rx-4001');
  assert.equal(res.body.patient_id, 'pat-1001');
  assert.equal(res.body.status, 'issued');
});

test('GET /api/v2/prescriptions/:prescription_id returns 404 for unknown prescription', async () => {
  const { app } = build();
  const res = await request(app).get('/api/v2/prescriptions/rx-9999');
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'prescription_not_found');
});
