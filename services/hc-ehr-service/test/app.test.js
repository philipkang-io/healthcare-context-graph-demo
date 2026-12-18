const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');
const { createPatientEventHandler } = require('../src/consumer');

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
    async getPatientSummary(patientId) {
      calls.push(patientId);
      if (behavior.error) {
        throw behavior.error;
      }
      return {
        patient_id: patientId,
        display_name: 'Ada Example',
        status: 'active',
        preferred_channel: 'sms',
        phone: '555-0101',
        ...(behavior.summary || {}),
      };
    },
  };
}

function setup({ clientBehavior } = {}) {
  const publisher = mockPublisher();
  const patientsClient = mockPatientsClient(clientBehavior);
  const demographicsCache = new Map();
  return {
    app: createApp({ publisher, patientsClient, demographicsCache }),
    publisher,
    patientsClient,
    demographicsCache,
  };
}

test('GET /health returns service status', async () => {
  const { app } = setup();
  const res = await request(app).get('/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok', service: 'hc-ehr-service' });
});

test('GET /api/v2/ehr/:patient_id/records returns seeded records with display_name', async () => {
  const { app, patientsClient } = setup();
  const res = await request(app).get('/api/v2/ehr/pat-1001/records');
  assert.equal(res.status, 200);
  assert.equal(res.body.patient_id, 'pat-1001');
  assert.equal(res.body.display_name, 'Ada Example');
  assert.equal(res.body.records.length, 1);
  assert.equal(res.body.records[0].record_id, 'ehr-6001');
  assert.equal(res.body.records[0].type, 'note');
  assert.deepEqual(res.body.records[0].allergies, ['penicillin']);
  assert.deepEqual(patientsClient.calls, ['pat-1001']);
});

test('GET /api/v2/ehr/:patient_id/records returns empty records list for patients without records', async () => {
  const { app } = setup();
  const res = await request(app).get('/api/v2/ehr/pat-1002/records');
  assert.equal(res.status, 200);
  assert.equal(res.body.patient_id, 'pat-1002');
  assert.deepEqual(res.body.records, []);
});

test('GET /api/v2/ehr/:patient_id/records maps upstream 404 to 404 patient_not_found', async () => {
  const { app } = setup({ clientBehavior: { error: httpError(404) } });
  const res = await request(app).get('/api/v2/ehr/pat-9999/records');
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'patient_not_found');
});

test('GET /api/v2/ehr/:patient_id/records maps upstream failure to 502 upstream_unavailable', async () => {
  const { app } = setup({ clientBehavior: { error: httpError(500) } });
  const res = await request(app).get('/api/v2/ehr/pat-1001/records');
  assert.equal(res.status, 502);
  assert.equal(res.body.error, 'upstream_unavailable');

  const networkDown = setup({ clientBehavior: { error: new Error('connect ECONNREFUSED') } });
  const resDown = await request(networkDown.app).get('/api/v2/ehr/pat-1001/records');
  assert.equal(resDown.status, 502);
  assert.equal(resDown.body.error, 'upstream_unavailable');
});

test('POST /api/v2/ehr/:patient_id/records creates a record and publishes audit.event', async () => {
  const { app, publisher, patientsClient } = setup();
  const res = await request(app)
    .post('/api/v2/ehr/pat-1001/records')
    .send({ type: 'lab-note', note: 'Fictional follow-up note.', allergies: ['sulfa'] });
  assert.equal(res.status, 201);
  assert.match(res.body.record_id, /^ehr-\d+$/);
  assert.equal(res.body.type, 'lab-note');
  assert.equal(res.body.note, 'Fictional follow-up note.');
  assert.deepEqual(res.body.allergies, ['sulfa']);
  assert.deepEqual(patientsClient.calls, ['pat-1001']);

  assert.equal(publisher.calls.length, 1);
  assert.equal(publisher.calls[0].topic, 'audit.event');
  assert.equal(publisher.calls[0].key, res.body.record_id);
  assert.equal(publisher.calls[0].value.actor, 'hc-ehr-service');
  assert.equal(publisher.calls[0].value.action, 'ehr.record.created');
  assert.equal(publisher.calls[0].value.resource_type, 'ehr_record');
  assert.equal(publisher.calls[0].value.resource_id, res.body.record_id);

  const list = await request(app).get('/api/v2/ehr/pat-1001/records');
  assert.equal(list.body.records.length, 2);
});

test('POST /api/v2/ehr/:patient_id/records returns 400 validation_error when type or note missing', async () => {
  const { app, publisher, patientsClient } = setup();
  const res = await request(app).post('/api/v2/ehr/pat-1001/records').send({ note: 'only a note' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'validation_error');
  assert.equal(patientsClient.calls.length, 0);
  assert.equal(publisher.calls.length, 0);
});

test('POST /api/v2/ehr/:patient_id/records maps upstream 404 to 404 patient_not_found', async () => {
  const { app, publisher } = setup({ clientBehavior: { error: httpError(404) } });
  const res = await request(app)
    .post('/api/v2/ehr/pat-9999/records')
    .send({ type: 'note', note: 'Fictional note.' });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'patient_not_found');
  assert.equal(publisher.calls.length, 0);
});

test('POST /api/v2/ehr/:patient_id/records maps upstream failure to 502 upstream_unavailable', async () => {
  const { app, publisher } = setup({ clientBehavior: { error: httpError(503) } });
  const res = await request(app)
    .post('/api/v2/ehr/pat-1001/records')
    .send({ type: 'note', note: 'Fictional note.' });
  assert.equal(res.status, 502);
  assert.equal(res.body.error, 'upstream_unavailable');
  assert.equal(publisher.calls.length, 0);
});

test('patient event consumer handler caches demographics from patient.created', async () => {
  const cache = new Map();
  const handle = createPatientEventHandler(cache);
  const envelope = {
    event_id: 'evt-1',
    event_type: 'patient.created',
    occurred_at: '2026-01-05T00:00:00Z',
    source: 'hc-patients-service',
    data: {
      patient_id: 'pat-1002',
      first_name: 'Ben',
      last_name: 'Sample',
      status: 'active',
      contact: { phone: '555-0102', preferred_channel: 'voice' },
      updated_at: '2026-01-05T00:00:00Z',
    },
  };
  await handle({ value: JSON.stringify(envelope) });
  assert.deepEqual(cache.get('pat-1002'), {
    patient_id: 'pat-1002',
    display_name: 'Ben Sample',
    status: 'active',
    preferred_channel: 'voice',
    updated_at: '2026-01-05T00:00:00Z',
  });
});

test('patient event consumer handler updates cache from patient.updated (Buffer value)', async () => {
  const cache = new Map();
  const handle = createPatientEventHandler(cache);
  await handle({
    value: Buffer.from(JSON.stringify({
      event_type: 'patient.updated',
      data: { patient_id: 'pat-1002', first_name: 'Benny', last_name: 'Sample', status: 'inactive', contact: null },
    })),
  });
  assert.equal(cache.get('pat-1002').display_name, 'Benny Sample');
  assert.equal(cache.get('pat-1002').status, 'inactive');
});

test('patient event consumer handler ignores payloads without patient_id', async () => {
  const cache = new Map();
  const handle = createPatientEventHandler(cache);
  await handle({ value: JSON.stringify({ event_type: 'patient.created', data: {} }) });
  assert.equal(cache.size, 0);
});

test('GET records prefers the demographics cache display_name when summary lacks it', async () => {
  const { app, demographicsCache } = setup({ clientBehavior: { summary: { display_name: undefined } } });
  demographicsCache.set('pat-1001', { patient_id: 'pat-1001', display_name: 'Ada Cached', status: 'active' });
  const res = await request(app).get('/api/v2/ehr/pat-1001/records');
  assert.equal(res.status, 200);
  assert.equal(res.body.display_name, 'Ada Cached');
});
