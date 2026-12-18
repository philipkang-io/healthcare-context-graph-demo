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
    async getPatientSummary(patientId) {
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

function appointmentsClientFor(patientId) {
  return {
    async getAppointment(appointmentId) {
      return { data: { appointment_id: appointmentId, patient_id: patientId, status: 'booked' } };
    },
  };
}

function build(overrides = {}) {
  const publisher = mockPublisher();
  const app = createApp({
    publisher,
    patientsClient: overrides.patientsClient || okPatientsClient(),
    appointmentsClient: overrides.appointmentsClient || appointmentsClientFor('pat-1001'),
    ...overrides,
  });
  return { app, publisher };
}

test('GET /health returns ok', async () => {
  const { app } = build();
  const res = await request(app).get('/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok', service: 'hc-billing-service' });
});

test('POST /api/v2/invoices issues an invoice (happy path)', async () => {
  const { app, publisher } = build();
  const res = await request(app)
    .post('/api/v2/invoices')
    .send({ patient_id: 'pat-1001', appointment_id: 'apt-2001', amount_cents: 15000 });
  assert.equal(res.status, 201);
  assert.equal(res.body.patient_id, 'pat-1001');
  assert.equal(res.body.appointment_id, 'apt-2001');
  assert.equal(res.body.amount_cents, 15000);
  assert.equal(res.body.status, 'issued');
  assert.match(res.body.invoice_id, /^inv-\d+$/);
  assert.equal(publisher.sent.length, 2);
  assert.equal(publisher.sent[0].topic, 'invoice.issued');
  const value = JSON.parse(publisher.sent[0].messages[0].value);
  assert.equal(value.event_type, 'invoice.issued');
  assert.equal(value.source, 'hc-billing-service');
  assert.equal(value.data.patient_id, 'pat-1001');
  assert.equal(publisher.sent[0].messages[0].key, res.body.invoice_id);
  assert.equal(publisher.sent[1].topic, 'audit.event');
  const audit = JSON.parse(publisher.sent[1].messages[0].value);
  assert.equal(audit.data.resource_type, 'invoice');
  assert.equal(audit.data.resource_id, res.body.invoice_id);
  assert.equal(audit.data.actor, 'hc-billing-service');
});

test('POST /api/v2/invoices returns 400 when fields are missing or invalid', async () => {
  const { app } = build();
  const missing = await request(app)
    .post('/api/v2/invoices')
    .send({ patient_id: 'pat-1001', appointment_id: 'apt-2001' });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error, 'validation_error');
  const badAmount = await request(app)
    .post('/api/v2/invoices')
    .send({ patient_id: 'pat-1001', appointment_id: 'apt-2001', amount_cents: 'lots' });
  assert.equal(badAmount.status, 400);
  assert.equal(badAmount.body.error, 'validation_error');
});

test('POST /api/v2/invoices maps patients upstream 404 to 404 patient_not_found', async () => {
  const notFound = async () => {
    const err = new Error('Request failed with status code 404');
    err.response = { status: 404 };
    throw err;
  };
  const { app } = build({ patientsClient: { getPatientSummary: notFound } });
  const res = await request(app)
    .post('/api/v2/invoices')
    .send({ patient_id: 'pat-9999', appointment_id: 'apt-2001', amount_cents: 15000 });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'patient_not_found');
});

test('POST /api/v2/invoices maps appointments upstream 404 to 404 appointment_not_found', async () => {
  const notFound = async () => {
    const err = new Error('Request failed with status code 404');
    err.response = { status: 404 };
    throw err;
  };
  const { app } = build({ appointmentsClient: { getAppointment: notFound } });
  const res = await request(app)
    .post('/api/v2/invoices')
    .send({ patient_id: 'pat-1001', appointment_id: 'apt-9999', amount_cents: 15000 });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'appointment_not_found');
});

test('POST /api/v2/invoices returns 409 appointment_patient_mismatch when appointment belongs to another patient', async () => {
  const { app, publisher } = build({ appointmentsClient: appointmentsClientFor('pat-1002') });
  const res = await request(app)
    .post('/api/v2/invoices')
    .send({ patient_id: 'pat-1001', appointment_id: 'apt-2001', amount_cents: 15000 });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'appointment_patient_mismatch');
  assert.equal(publisher.sent.length, 0);
});

test('POST /api/v2/invoices maps upstream failure to 502 upstream_unavailable', async () => {
  const boom = async () => {
    throw new Error('connect ECONNREFUSED');
  };
  const { app } = build({ patientsClient: { getPatientSummary: boom } });
  const res = await request(app)
    .post('/api/v2/invoices')
    .send({ patient_id: 'pat-1001', appointment_id: 'apt-2001', amount_cents: 15000 });
  assert.equal(res.status, 502);
  assert.equal(res.body.error, 'upstream_unavailable');
});

test('GET /api/v2/invoices/:invoice_id returns seeded invoice', async () => {
  const { app } = build();
  const res = await request(app).get('/api/v2/invoices/inv-5001');
  assert.equal(res.status, 200);
  assert.equal(res.body.invoice_id, 'inv-5001');
  assert.equal(res.body.patient_id, 'pat-1001');
  assert.equal(res.body.appointment_id, 'apt-2001');
  assert.equal(res.body.status, 'issued');
});

test('GET /api/v2/invoices/:invoice_id returns 404 for unknown invoice', async () => {
  const { app } = build();
  const res = await request(app).get('/api/v2/invoices/inv-9999');
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'invoice_not_found');
});
