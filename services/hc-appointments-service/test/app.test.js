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

function httpError(status) {
  const err = new Error(`upstream responded ${status}`);
  err.response = { status };
  return err;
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
      return { patient_id: patientId, status: 'active', ...(behavior.patient || {}) };
    },
  };
}

function setup({ clientBehavior } = {}) {
  const publisher = mockPublisher();
  const patientsClient = mockPatientsClient(clientBehavior);
  return { app: createApp({ publisher, patientsClient }), publisher, patientsClient };
}

test('GET /health returns service status', async () => {
  const { app } = setup();
  const res = await request(app).get('/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok', service: 'hc-appointments-service' });
});

test('POST /api/v2/appointments books an appointment and publishes appointment.booked + audit.event', async () => {
  const { app, publisher, patientsClient } = setup();
  const res = await request(app)
    .post('/api/v2/appointments')
    .send({ patient_id: 'pat-1001', start_time: '2026-03-01T10:00:00Z', reason: 'Follow-up' });
  assert.equal(res.status, 201);
  assert.match(res.body.appointment_id, /^apt-\d+$/);
  assert.equal(res.body.patient_id, 'pat-1001');
  assert.equal(res.body.start_time, '2026-03-01T10:00:00Z');
  assert.equal(res.body.reason, 'Follow-up');
  assert.equal(res.body.status, 'booked');
  assert.deepEqual(patientsClient.calls, ['pat-1001']);

  assert.equal(publisher.calls.length, 2);
  assert.equal(publisher.calls[0].topic, 'appointment.booked');
  assert.equal(publisher.calls[0].key, res.body.appointment_id);
  assert.equal(publisher.calls[0].value.patient_id, 'pat-1001');
  assert.equal(publisher.calls[1].topic, 'audit.event');
  assert.equal(publisher.calls[1].value.actor, 'hc-appointments-service');
  assert.equal(publisher.calls[1].value.action, 'appointment.booked');
  assert.equal(publisher.calls[1].value.resource_type, 'appointment');
  assert.equal(publisher.calls[1].value.resource_id, res.body.appointment_id);
});

test('POST /api/v2/appointments returns 400 validation_error when fields are missing', async () => {
  const { app, publisher, patientsClient } = setup();
  const res = await request(app).post('/api/v2/appointments').send({ patient_id: 'pat-1001' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'validation_error');
  assert.equal(patientsClient.calls.length, 0);
  assert.equal(publisher.calls.length, 0);
});

test('POST /api/v2/appointments maps upstream 404 to 404 patient_not_found', async () => {
  const { app, publisher } = setup({ clientBehavior: { error: httpError(404) } });
  const res = await request(app)
    .post('/api/v2/appointments')
    .send({ patient_id: 'pat-9999', start_time: '2026-03-01T10:00:00Z', reason: 'Checkup' });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'patient_not_found');
  assert.equal(publisher.calls.length, 0);
});

test('POST /api/v2/appointments maps upstream failure to 502 upstream_unavailable', async () => {
  const { app, publisher } = setup({ clientBehavior: { error: httpError(500) } });
  const res = await request(app)
    .post('/api/v2/appointments')
    .send({ patient_id: 'pat-1001', start_time: '2026-03-01T10:00:00Z', reason: 'Checkup' });
  assert.equal(res.status, 502);
  assert.equal(res.body.error, 'upstream_unavailable');
  assert.equal(publisher.calls.length, 0);

  const networkDown = setup({ clientBehavior: { error: new Error('connect ECONNREFUSED') } });
  const resDown = await request(networkDown.app)
    .post('/api/v2/appointments')
    .send({ patient_id: 'pat-1001', start_time: '2026-03-01T10:00:00Z', reason: 'Checkup' });
  assert.equal(resDown.status, 502);
  assert.equal(resDown.body.error, 'upstream_unavailable');
});

test('POST /api/v2/appointments returns 409 patient_inactive for an inactive patient', async () => {
  const { app, publisher } = setup({ clientBehavior: { patient: { status: 'inactive' } } });
  const res = await request(app)
    .post('/api/v2/appointments')
    .send({ patient_id: 'pat-1003', start_time: '2026-03-01T10:00:00Z', reason: 'Checkup' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'patient_inactive');
  assert.equal(publisher.calls.length, 0);
});

test('GET /api/v2/appointments/:appointment_id returns the seeded appointment', async () => {
  const { app } = setup();
  const res = await request(app).get('/api/v2/appointments/apt-2001');
  assert.equal(res.status, 200);
  assert.equal(res.body.appointment_id, 'apt-2001');
  assert.equal(res.body.patient_id, 'pat-1001');
  assert.equal(res.body.status, 'booked');
});

test('GET /api/v2/appointments/:appointment_id returns 404 appointment_not_found for unknown id', async () => {
  const { app } = setup();
  const res = await request(app).get('/api/v2/appointments/apt-9999');
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'appointment_not_found');
});

test('POST /api/v2/appointments/:appointment_id/cancel cancels and publishes appointment.cancelled + audit.event', async () => {
  const { app, publisher } = setup();
  const res = await request(app).post('/api/v2/appointments/apt-2001/cancel');
  assert.equal(res.status, 200);
  assert.equal(res.body.appointment_id, 'apt-2001');
  assert.equal(res.body.status, 'cancelled');

  assert.equal(publisher.calls.length, 2);
  assert.equal(publisher.calls[0].topic, 'appointment.cancelled');
  assert.equal(publisher.calls[0].key, 'apt-2001');
  assert.equal(publisher.calls[0].value.status, 'cancelled');
  assert.equal(publisher.calls[1].topic, 'audit.event');
  assert.equal(publisher.calls[1].value.action, 'appointment.cancelled');
  assert.equal(publisher.calls[1].value.resource_id, 'apt-2001');
});

test('POST /api/v2/appointments/:appointment_id/cancel returns 404 appointment_not_found for unknown id', async () => {
  const { app } = setup();
  const res = await request(app).post('/api/v2/appointments/apt-9999/cancel');
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'appointment_not_found');
});

test('POST /api/v2/appointments/:appointment_id/cancel returns 409 already_cancelled on second cancel', async () => {
  const { app, publisher } = setup();
  await request(app).post('/api/v2/appointments/apt-2001/cancel');
  const res = await request(app).post('/api/v2/appointments/apt-2001/cancel');
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'already_cancelled');
  assert.equal(publisher.calls.length, 2);
});
