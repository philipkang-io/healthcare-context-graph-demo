const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');
const { createAnalyticsHandlers } = require('../src/consumer');

function envelope(eventType, data) {
  return JSON.stringify({
    event_id: `evt-${eventType}`,
    event_type: eventType,
    occurred_at: '2026-01-05T00:00:00Z',
    source: 'hc-patients-service',
    data,
  });
}

function freshCounters() {
  return { patients_created: 0, patients_updated: 0, audit_events: 0 };
}

test('GET /health returns service status', async () => {
  const app = createApp({ counters: freshCounters() });
  const res = await request(app).get('/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok', service: 'hc-analytics-service' });
});

test('GET /api/v2/analytics/summary returns zeroed counters initially', async () => {
  const app = createApp({ counters: freshCounters() });
  const res = await request(app).get('/api/v2/analytics/summary');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { patients_created: 0, patients_updated: 0, audit_events: 0 });
});

test('consumer handlers increment the matching counters', async () => {
  const counters = freshCounters();
  const handlers = createAnalyticsHandlers(counters);

  await handlers.handlePatientCreated({ value: envelope('patient.created', { patient_id: 'pat-1001' }) });
  await handlers.handlePatientCreated({ value: envelope('patient.created', { patient_id: 'pat-1002' }) });
  await handlers.handlePatientUpdated({ value: envelope('patient.updated', { patient_id: 'pat-1001' }) });
  await handlers.handleAuditEvent({
    value: envelope('audit.event', {
      actor: 'hc-patients-service',
      action: 'patient.created',
      resource_type: 'patient',
      resource_id: 'pat-1001',
    }),
  });

  assert.deepEqual(counters, { patients_created: 2, patients_updated: 1, audit_events: 1 });
});

test('consumer handlers accept Buffer message values', async () => {
  const counters = freshCounters();
  const handlers = createAnalyticsHandlers(counters);
  await handlers.handlePatientCreated({
    value: Buffer.from(envelope('patient.created', { patient_id: 'pat-1003' })),
  });
  assert.equal(counters.patients_created, 1);
});

test('summary reflects events processed by the consumer handlers', async () => {
  const counters = freshCounters();
  const handlers = createAnalyticsHandlers(counters);
  const app = createApp({ counters });

  await handlers.handlePatientCreated({ value: envelope('patient.created', { patient_id: 'pat-1001' }) });
  await handlers.handleAuditEvent({
    value: envelope('audit.event', {
      actor: 'hc-ehr-service',
      action: 'ehr.record.created',
      resource_type: 'ehr_record',
      resource_id: 'ehr-6001',
    }),
  });

  const res = await request(app).get('/api/v2/analytics/summary');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { patients_created: 1, patients_updated: 0, audit_events: 1 });
});
