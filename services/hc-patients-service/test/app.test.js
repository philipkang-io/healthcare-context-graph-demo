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
  assert.equal(res.body.id, 'pat-1001');
  assert.equal(res.body.first_name, 'Ada');
  assert.equal(res.body.last_name, 'Example');
  assert.equal(res.body.status, 'active');
  assert.ok(!('patient_id' in res.body));
  assert.ok(!('contact' in res.body));
  assert.deepEqual(res.body.contact_methods, [
    { type: 'phone', value: '555-0101', preferred: false },
    { type: 'sms', value: '555-0101', preferred: true },
  ]);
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
  assert.equal(res.body.results[0].id, 'pat-1001');
  assert.ok(!('patient_id' in res.body.results[0]));
  assert.ok(!('contact' in res.body.results[0]));

  const patient = await request(app).get('/api/v2/patients/pat-1001');
  assert.deepEqual(res.body.results[0], patient.body);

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
      contact_methods: [{ type: 'portal', value: '555-0142', preferred: true }],
    });
  assert.equal(res.status, 201);
  assert.match(res.body.id, /^pat-\d+$/);
  assert.equal(res.body.status, 'active');
  assert.equal(res.body.first_name, 'Dana');
  assert.ok(!('patient_id' in res.body));
  assert.ok(!('contact' in res.body));
  assert.deepEqual(res.body.contact_methods, [{ type: 'portal', value: '555-0142', preferred: true }]);

  assert.equal(publisher.calls.length, 2);
  assert.equal(publisher.calls[0].topic, 'patient.created');
  assert.equal(publisher.calls[0].key, res.body.id);
  assert.deepEqual(publisher.calls[0].value, res.body);
  assert.equal(publisher.calls[1].topic, 'audit.event');
  assert.equal(publisher.calls[1].value.actor, 'hc-patients-service');
  assert.equal(publisher.calls[1].value.action, 'patient.created');
  assert.equal(publisher.calls[1].value.resource_type, 'patient');
  assert.equal(publisher.calls[1].value.resource_id, res.body.id);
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
  assert.equal(res.body.id, 'pat-1002');

  assert.equal(publisher.calls.length, 2);
  assert.equal(publisher.calls[0].topic, 'patient.updated');
  assert.equal(publisher.calls[0].key, 'pat-1002');
  assert.equal(publisher.calls[0].value.last_name, 'Updated');
  assert.deepEqual(publisher.calls[0].value, res.body);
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

// --- Hardening rules (see docs/ARCHITECTURE.md "Validation & hardening rules") ---

test('POST /api/v2/patients with malformed JSON returns 400 invalid_json without stack text', async () => {
  const { app } = setup();
  const res = await request(app)
    .post('/api/v2/patients')
    .set('Content-Type', 'application/json')
    .send('{"first_name": ');
  assert.equal(res.status, 400);
  assert.deepEqual(Object.keys(res.body).sort(), ['error', 'message']);
  assert.equal(res.body.error, 'invalid_json');
  assert.equal(typeof res.body.message, 'string');
  assert.ok(!JSON.stringify(res.body).includes('entity.parse.failed'));
  assert.ok(!JSON.stringify(res.body).includes('SyntaxError'));
  assert.ok(!JSON.stringify(res.body).includes(' at '));
});

test('POST /api/v2/patients with an oversize body returns 413 payload_too_large', async () => {
  const { app } = setup();
  const res = await request(app)
    .post('/api/v2/patients')
    .send({ first_name: 'A'.repeat(40 * 1024), last_name: 'Big', date_of_birth: '1990-01-01' });
  assert.equal(res.status, 413);
  assert.equal(res.body.error, 'payload_too_large');
  assert.equal(typeof res.body.message, 'string');
});

test('src/kafka.js publishes via literal producer.send call sites per topic', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'kafka.js'), 'utf8');
  assert.ok(source.includes("producer.send({ topic: 'patient.created'"));
  assert.ok(source.includes("producer.send({ topic: 'patient.updated'"));
  assert.ok(source.includes("producer.send({ topic: 'audit.event'"));
});

test('GET/PATCH /api/v2/patients/:patient_id reject ids outside ^[A-Za-z0-9_-]+$', async () => {
  const { app } = setup();
  for (const badId of ['pat..1001', 'pat%201001', 'pat%3Fq']) {
    const res = await request(app).get(`/api/v2/patients/${badId}`);
    assert.equal(res.status, 400, badId);
    assert.equal(res.body.error, 'validation_error');
  }
  const resPatch = await request(app).patch('/api/v2/patients/pat..1001').send({ last_name: 'X' });
  assert.equal(resPatch.status, 400);
  assert.equal(resPatch.body.error, 'validation_error');
});

test('PATCH /api/v2/patients/:patient_id rejects a missing or non-object body', async () => {
  const { app } = setup();
  const resMissing = await request(app).patch('/api/v2/patients/pat-1002');
  assert.equal(resMissing.status, 400);
  assert.equal(resMissing.body.error, 'validation_error');
  const resArray = await request(app).patch('/api/v2/patients/pat-1002').send([{ last_name: 'X' }]);
  assert.equal(resArray.status, 400);
  assert.equal(resArray.body.error, 'validation_error');
});

test('PATCH /api/v2/patients/:patient_id validates names, status and contact', async () => {
  const { app } = setup();
  for (const body of [{ first_name: '' }, { first_name: 42 }, { last_name: '' }, { last_name: ['x'] }]) {
    const res = await request(app).patch('/api/v2/patients/pat-1002').send(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, 'validation_error');
  }
  for (const body of [{ status: 'paused' }, { status: 1 }]) {
    const res = await request(app).patch('/api/v2/patients/pat-1002').send(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, 'validation_error');
  }
  for (const body of [
    { contact: { phone: '555-0102', preferred_channel: 'sms' } },
  ]) {
    const res = await request(app).patch('/api/v2/patients/pat-1002').send(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, 'invalid_field');
  }
  for (const body of [
    { contact_methods: null },
    { contact_methods: 'sms' },
    { contact_methods: [{ type: 'sms' }] },
    { contact_methods: [{ type: 'sms', value: '555-0102' }] },
    { contact_methods: [{ type: 'sms', value: '555-0102', preferred: 'yes' }] },
    { contact_methods: [{ type: 'fax', value: '555-0102', preferred: true }] },
    { contact_methods: [{ type: 'sms', value: 5550102, preferred: true }] },
  ]) {
    const res = await request(app).patch('/api/v2/patients/pat-1002').send(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, 'validation_error');
  }
});

test('PATCH /api/v2/patients/:patient_id checks invalid_field before value validation', async () => {
  const { app } = setup();
  const res = await request(app)
    .patch('/api/v2/patients/pat-1002')
    .send({ id: 'pat-9000', status: 'bogus' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid_field');
});

test('POST /api/v2/patients defaults contact_methods and copies only type, value and preferred', async () => {
  const { app } = setup();
  const resDefault = await request(app)
    .post('/api/v2/patients')
    .send({ first_name: 'Noc', last_name: 'Ontact', date_of_birth: '1990-01-01' });
  assert.equal(resDefault.status, 201);
  assert.deepEqual(resDefault.body.contact_methods, [{ type: 'portal', value: 'portal', preferred: true }]);
  const summary = await request(app).get(`/api/v2/patients/${resDefault.body.id}/summary`);
  assert.equal(summary.status, 200);
  assert.equal(summary.body.phone, '555-0100');
  assert.equal(summary.body.preferred_channel, 'portal');

  const resExtra = await request(app)
    .post('/api/v2/patients')
    .send({
      first_name: 'Extra',
      last_name: 'Keys',
      date_of_birth: '1990-01-01',
      contact_methods: [{ type: 'sms', value: '555-0110', preferred: true, nickname: 'drop-me' }],
    });
  assert.equal(resExtra.status, 201);
  assert.deepEqual(resExtra.body.contact_methods, [{ type: 'sms', value: '555-0110', preferred: true }]);
});

test('POST /api/v2/patients enforces YYYY-MM-DD date_of_birth and contact_methods shape', async () => {
  const { app, publisher } = setup();
  const base = { first_name: 'Test', last_name: 'Patient' };
  for (const dob of ['1980-1-1', '01/01/1980', '19800101', 19800101, '1980-01-01T00:00:00Z']) {
    const res = await request(app).post('/api/v2/patients').send({ ...base, date_of_birth: dob });
    assert.equal(res.status, 400, String(dob));
    assert.equal(res.body.error, 'validation_error');
  }
  for (const contactMethods of [
    null,
    'sms',
    [{ type: 'sms' }],
    [{ type: 'sms', value: '555-0101' }],
    [{ type: 'sms', value: '555-0101', preferred: 'yes' }],
    [{ type: 'fax', value: '555-0101', preferred: true }],
    [{ type: 'sms', value: 5550101, preferred: true }],
  ]) {
    const res = await request(app)
      .post('/api/v2/patients')
      .send({ ...base, date_of_birth: '1980-01-01', contact_methods: contactMethods });
    assert.equal(res.status, 400, JSON.stringify(contactMethods));
    assert.equal(res.body.error, 'validation_error');
  }
  assert.equal(publisher.calls.length, 0);
});

test('GET /api/v2/patients/:patient_id/summary always returns non-null phone and preferred_channel', async () => {
  const { app } = setup();
  const res = await request(app).post('/api/v2/patients')
    .send({ first_name: 'Sum', last_name: 'Mary', date_of_birth: '1988-08-08' });
  const summary = await request(app).get(`/api/v2/patients/${res.body.id}/summary`);
  assert.equal(summary.status, 200);
  assert.equal(typeof summary.body.phone, 'string');
  assert.equal(typeof summary.body.preferred_channel, 'string');
});
