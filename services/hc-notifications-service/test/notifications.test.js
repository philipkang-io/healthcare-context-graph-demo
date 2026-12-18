'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const { createApp } = require('../src/app');
const { createHandlers } = require('../src/consumer');

function mockPatientsClient() {
  const calls = [];
  return {
    calls,
    async getPatientSummary(patientId) {
      calls.push(patientId);
      return {
        data: {
          patient_id: patientId,
          display_name: 'Ada Example',
          status: 'active',
          preferred_channel: 'sms',
          phone: '555-0101',
        },
      };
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
  const patientsClient = overrides.patientsClient || mockPatientsClient();
  const app = createApp({ patientsClient, store });
  return { app, store, patientsClient };
}

test('GET /health returns ok', async () => {
  const { app } = build();
  const res = await request(app).get('/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok', service: 'hc-notifications-service' });
});

test('GET /api/v2/notifications returns 400 missing_patient_id without the query param', async () => {
  const { app } = build();
  const res = await request(app).get('/api/v2/notifications');
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'missing_patient_id');
});

test('GET /api/v2/notifications lists stored notifications for a patient', async () => {
  const { app, store } = build();
  store.set('ntf-1', { notification_id: 'ntf-1', patient_id: 'pat-1001', channel: 'sms', subject: 'Appointment booked: apt-2001', topic: 'appointment.booked' });
  store.set('ntf-2', { notification_id: 'ntf-2', patient_id: 'pat-1002', channel: 'sms', subject: 'Invoice issued: inv-5002', topic: 'invoice.issued' });
  const res = await request(app).get('/api/v2/notifications?patient_id=pat-1001');
  assert.equal(res.status, 200);
  assert.equal(res.body.notifications.length, 1);
  assert.equal(res.body.notifications[0].notification_id, 'ntf-1');
  assert.equal(res.body.notifications[0].patient_id, 'pat-1001');
  assert.equal(res.body.notifications[0].channel, 'sms');
  assert.equal(res.body.notifications[0].topic, 'appointment.booked');
});

test('POST /api/v2/notifications/preview returns channel, to_phone and subject (happy path)', async () => {
  const { app, patientsClient } = build();
  const res = await request(app)
    .post('/api/v2/notifications/preview')
    .send({ patient_id: 'pat-1001', subject: 'Appointment booked' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { channel: 'sms', to_phone: '555-0101', subject: 'Appointment booked' });
  assert.deepEqual(patientsClient.calls, ['pat-1001']);
});

test('POST /api/v2/notifications/preview returns 400 when fields are missing', async () => {
  const { app } = build();
  const res = await request(app).post('/api/v2/notifications/preview').send({ patient_id: 'pat-1001' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'validation_error');
});

test('POST /api/v2/notifications/preview maps upstream 404 to 404 patient_not_found', async () => {
  const notFound = {
    async getPatientSummary() {
      const err = new Error('Request failed with status code 404');
      err.response = { status: 404 };
      throw err;
    },
  };
  const { app } = build({ patientsClient: notFound });
  const res = await request(app)
    .post('/api/v2/notifications/preview')
    .send({ patient_id: 'pat-9999', subject: 'Hello' });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'patient_not_found');
});

test('POST /api/v2/notifications/preview maps upstream failure to 502 upstream_unavailable', async () => {
  const boom = {
    async getPatientSummary() {
      throw new Error('connect ECONNREFUSED');
    },
  };
  const { app } = build({ patientsClient: boom });
  const res = await request(app)
    .post('/api/v2/notifications/preview')
    .send({ patient_id: 'pat-1001', subject: 'Hello' });
  assert.equal(res.status, 502);
  assert.equal(res.body.error, 'upstream_unavailable');
});

test('consumer handler for appointment.booked stores a notification', async () => {
  const store = new Map();
  const patientsClient = mockPatientsClient();
  const handlers = createHandlers({ patientsClient, store });
  await handlers['appointment.booked']({ message: kafkaMessage({ appointment_id: 'apt-2001', patient_id: 'pat-1001' }) });
  assert.deepEqual(patientsClient.calls, ['pat-1001']);
  assert.equal(store.size, 1);
  const [notification] = store.values();
  assert.equal(notification.patient_id, 'pat-1001');
  assert.equal(notification.channel, 'sms');
  assert.equal(notification.topic, 'appointment.booked');
  assert.match(notification.subject, /apt-2001/);
});

test('consumer handler for lab.result.available stores a notification', async () => {
  const store = new Map();
  const patientsClient = mockPatientsClient();
  const handlers = createHandlers({ patientsClient, store });
  await handlers['lab.result.available']({ message: kafkaMessage({ order_id: 'lab-3001', patient_id: 'pat-1001' }) });
  assert.equal(store.size, 1);
  const [notification] = store.values();
  assert.equal(notification.patient_id, 'pat-1001');
  assert.equal(notification.channel, 'sms');
  assert.equal(notification.topic, 'lab.result.available');
  assert.match(notification.subject, /lab-3001/);
});

test('consumer handler for invoice.issued stores a notification', async () => {
  const store = new Map();
  const patientsClient = mockPatientsClient();
  const handlers = createHandlers({ patientsClient, store });
  await handlers['invoice.issued']({ message: kafkaMessage({ invoice_id: 'inv-5001', patient_id: 'pat-1001' }) });
  assert.equal(store.size, 1);
  const [notification] = store.values();
  assert.equal(notification.patient_id, 'pat-1001');
  assert.equal(notification.channel, 'sms');
  assert.equal(notification.topic, 'invoice.issued');
  assert.match(notification.subject, /inv-5001/);
});

test('consumer handler for prescription.issued stores a notification', async () => {
  const store = new Map();
  const patientsClient = mockPatientsClient();
  const handlers = createHandlers({ patientsClient, store });
  await handlers['prescription.issued']({ message: kafkaMessage({ prescription_id: 'rx-4001', patient_id: 'pat-1001' }) });
  assert.equal(store.size, 1);
  const [notification] = store.values();
  assert.equal(notification.patient_id, 'pat-1001');
  assert.equal(notification.channel, 'sms');
  assert.equal(notification.topic, 'prescription.issued');
  assert.match(notification.subject, /rx-4001/);
});
