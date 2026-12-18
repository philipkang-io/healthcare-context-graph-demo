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

function setup() {
  const publisher = mockPublisher();
  return { app: createApp({ publisher }), publisher };
}

test('GET /health returns service status', async () => {
  const { app } = setup();
  const res = await request(app).get('/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok', service: 'hc-patients-service' });
});

test('GET /api/v2/patients/:patient_id returns a seeded patient', async () => {
  const { app } = setup();
  const res = await request(app).get('/api/v2/patients/pat-1001');
  assert.equal(res.status, 200);
  assert.equal(res.body.patient_id, 'pat-1001');
  assert.equal(res.body.first_name, 'Ada');
  assert.equal(res.body.last_name, 'Example');
  assert.equal(res.body.status, 'active');
  assert.deepEqual(res.body.contact, { phone: '555-0101', preferred_channel: 'sms' });
});

test('GET /api/v2/patients/:patient_id returns 404 patient_not_found for unknown id', async () => {
  const { app } = setup();
  const res = await request(app).get('/api/v2/patients/pat-9999');
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'patient_not_found');
  assert.equal(typeof res.body.message, 'string');
});

test('GET /api/v2/patients/search matches names case-insensitively', async () => {
  const { app } = setup();
  const res = await request(app).get('/api/v2/patients/search?q=ada');
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 1);
  assert.equal(res.body.results[0].patient_id, 'pat-1001');

  const resAll = await request(app).get('/api/v2/patients/search?q=e');
  assert.equal(resAll.status, 200);
  assert.equal(resAll.body.total, 3);
});

test('GET /api/v2/patients/search returns 400 missing_query when q is absent or empty', async () => {
  const { app } = setup();
  const res = await request(app).get('/api/v2/patients/search');
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'missing_query');

  const resEmpty = await request(app).get('/api/v2/patients/search?q=');
  assert.equal(resEmpty.status, 400);
  assert.equal(resEmpty.body.error, 'missing_query');
});

test('GET /api/v2/patients/search wins over /:patient_id route ordering', async () => {
  const { app } = setup();
  const res = await request(app).get('/api/v2/patients/search?q=example');
  assert.equal(res.status, 200);
  assert.equal(res.body.results[0].last_name, 'Example');
});

test('POST /api/v2/patients creates a patient and publishes patient.created + audit.event', async () => {
  const { app, publisher } = setup();
  const res = await request(app)
    .post('/api/v2/patients')
    .send({
      first_name: 'Dana',
      last_name: 'Fiction',
      date_of_birth: '1990-03-04',
      contact: { phone: '555-0104', preferred_channel: 'portal' },
    });
  assert.equal(res.status, 201);
  assert.match(res.body.patient_id, /^pat-\d+$/);
  assert.equal(res.body.status, 'active');
  assert.equal(res.body.first_name, 'Dana');

  assert.equal(publisher.calls.length, 2);
  assert.equal(publisher.calls[0].topic, 'patient.created');
  assert.equal(publisher.calls[0].key, res.body.patient_id);
  assert.equal(publisher.calls[0].value.patient_id, res.body.patient_id);
  assert.equal(publisher.calls[1].topic, 'audit.event');
  assert.equal(publisher.calls[1].value.actor, 'hc-patients-service');
  assert.equal(publisher.calls[1].value.action, 'patient.created');
  assert.equal(publisher.calls[1].value.resource_type, 'patient');
  assert.equal(publisher.calls[1].value.resource_id, res.body.patient_id);
});

test('POST /api/v2/patients returns 400 validation_error when required fields are missing', async () => {
  const { app, publisher } = setup();
  const res = await request(app).post('/api/v2/patients').send({ first_name: 'NoLast' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'validation_error');
  assert.equal(publisher.calls.length, 0);
});

test('PATCH /api/v2/patients/:patient_id updates allowed fields and publishes patient.updated + audit.event', async () => {
  const { app, publisher } = setup();
  const res = await request(app)
    .patch('/api/v2/patients/pat-1002')
    .send({ last_name: 'Updated', status: 'inactive' });
  assert.equal(res.status, 200);
  assert.equal(res.body.last_name, 'Updated');
  assert.equal(res.body.status, 'inactive');
  assert.equal(res.body.patient_id, 'pat-1002');

  assert.equal(publisher.calls.length, 2);
  assert.equal(publisher.calls[0].topic, 'patient.updated');
  assert.equal(publisher.calls[0].key, 'pat-1002');
  assert.equal(publisher.calls[0].value.last_name, 'Updated');
  assert.equal(publisher.calls[1].topic, 'audit.event');
  assert.equal(publisher.calls[1].value.action, 'patient.updated');
  assert.equal(publisher.calls[1].value.resource_id, 'pat-1002');
});

test('PATCH /api/v2/patients/:patient_id returns 400 invalid_field for unknown or immutable fields', async () => {
  const { app, publisher } = setup();
  const res = await request(app)
    .patch('/api/v2/patients/pat-1002')
    .send({ patient_id: 'pat-9000' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid_field');

  const resUnknown = await request(app)
    .patch('/api/v2/patients/pat-1002')
    .send({ nickname: 'Buddy' });
  assert.equal(resUnknown.status, 400);
  assert.equal(resUnknown.body.error, 'invalid_field');
  assert.equal(publisher.calls.length, 0);
});

test('PATCH /api/v2/patients/:patient_id returns 404 patient_not_found for unknown id', async () => {
  const { app } = setup();
  const res = await request(app).patch('/api/v2/patients/pat-9999').send({ last_name: 'Nobody' });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'patient_not_found');
});

test('GET /api/v2/patients/:patient_id/summary returns the summary shape', async () => {
  const { app } = setup();
  const res = await request(app).get('/api/v2/patients/pat-1001/summary');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    patient_id: 'pat-1001',
    display_name: 'Ada Example',
    status: 'active',
    preferred_channel: 'sms',
    phone: '555-0101',
  });
});

test('GET /api/v2/patients/:patient_id/summary returns 404 patient_not_found for unknown id', async () => {
  const { app } = setup();
  const res = await request(app).get('/api/v2/patients/pat-9999/summary');
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'patient_not_found');
});
