'use strict';

// Approve / deny on invoice review (docs/ARCHITECTURE.md). No network, no broker.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const { createApp } = require('../src/app');

const SEED = {
  invoice_id: 'inv-5001', patient_id: 'pat-1001', appointment_id: 'apt-2001', amount_cents: 15000, status: 'issued',
};

// The decisions must not depend on any upstream, so both clients fail if called.
function setup({ failTopics = [] } = {}) {
  const sent = [];
  const upstreamCalls = [];
  const app = createApp({
    publisher: {
      async send(msg) {
        sent.push({ topic: msg.topic, key: msg.messages[0].key, value: JSON.parse(msg.messages[0].value) });
        if (failTopics.includes(msg.topic)) throw new Error('broker down');
      },
    },
    patientsClient: { async getPatientSummary() { upstreamCalls.push('patients'); throw new Error('down'); } },
    appointmentsClient: { async getAppointment() { upstreamCalls.push('appointments'); throw new Error('down'); } },
  });
  return { app, sent, upstreamCalls };
}

const approve = (app, id = 'inv-5001') => request(app).post(`/api/v2/invoices/${id}/approve`).timeout(3000);
const deny = (app, body = { reason: 'Duplicate charge' }, id = 'inv-5001') =>
  request(app).post(`/api/v2/invoices/${id}/deny`).timeout(3000).send(body);
const get = (app) => request(app).get('/api/v2/invoices/inv-5001').timeout(3000);

test('approve marks the invoice approved and publishes invoice.approved then audit.event', async () => {
  const { app, sent, upstreamCalls } = setup();
  const res = await approve(app);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ...SEED, status: 'approved' });
  assert.deepEqual((await get(app)).body, { ...SEED, status: 'approved' });
  assert.deepEqual(sent.map((s) => s.topic), ['invoice.approved', 'audit.event']);
  assert.equal(sent[0].key, 'inv-5001');
  assert.equal(sent[0].value.event_type, 'invoice.approved');
  assert.equal(sent[0].value.source, 'hc-billing-service');
  assert.deepEqual(sent[0].value.data, { ...SEED, status: 'approved' });
  assert.equal(sent[1].value.data.action, 'approve');
  assert.equal(sent[1].value.data.resource_id, 'inv-5001');
  assert.deepEqual(upstreamCalls, []);
});

test('deny marks the invoice denied, keeps the reason on the invoice and out of the event', async () => {
  const { app, sent, upstreamCalls } = setup();
  const res = await deny(app);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ...SEED, status: 'denied', denial_reason: 'Duplicate charge' });
  assert.deepEqual((await get(app)).body, res.body);
  assert.deepEqual(sent.map((s) => s.topic), ['invoice.denied', 'audit.event']);
  assert.equal(sent[0].value.event_type, 'invoice.denied');
  assert.deepEqual(sent[0].value.data, { ...SEED, status: 'denied' });
  assert.doesNotMatch(JSON.stringify(sent), /Duplicate charge/);
  assert.equal(sent[1].value.data.action, 'deny');
  assert.deepEqual(upstreamCalls, []);
});

test('deny requires a reason: a non-blank string of at most 500 characters', async () => {
  const { app, sent } = setup();
  for (const body of [{}, { reason: '' }, { reason: '   ' }, { reason: 7 }, { reason: ['x'] }, { reason: 'x'.repeat(501) }]) {
    const res = await deny(app, body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, 'validation_error');
  }
  assert.equal((await get(app)).body.status, 'issued');
  assert.equal(sent.length, 0);
  assert.equal((await deny(app, { reason: 'x'.repeat(500) })).status, 200);
});

test('unknown invoice returns 404 and a bad id 400, with nothing published', async () => {
  const { app, sent } = setup();
  for (const res of [await approve(app, 'inv-9999'), await deny(app, undefined, 'inv-9999')]) {
    assert.equal(res.status, 404);
    assert.equal(res.body.error, 'invoice_not_found');
  }
  for (const res of [await approve(app, 'inv%201'), await deny(app, undefined, 'inv%201')]) {
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'validation_error');
  }
  assert.equal(sent.length, 0);
});

for (const [first, second] of [[approve, approve], [approve, deny], [deny, approve], [deny, deny]]) {
  test(`${second.name} after ${first.name} returns 409 already_reviewed and does not notify again`, async () => {
    const { app, sent } = setup();
    const before = (await first(app)).body;
    const res = await second(app);
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'already_reviewed');
    assert.equal(sent.length, 2);
    assert.deepEqual((await get(app)).body, before);
  });
}

test('concurrent approve and deny: exactly one wins and one decision event is published', async () => {
  const { app, sent } = setup();
  const results = await Promise.all([approve(app), deny(app)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(sent.filter((s) => s.topic !== 'audit.event').length, 1);
});

for (const [action, decide, status] of [['approved', approve, 'approved'], ['denied', deny, 'denied']]) {
  test(`invoice.${action} publish failure: decision kept, 200 with notification_warning, audit still attempted`, async (t) => {
    const logged = [];
    t.mock.method(console, 'error', (...args) => logged.push(args.join(' ')));
    const { app, sent } = setup({ failTopics: [`invoice.${action}`] });
    const res = await decide(app);
    assert.equal(res.status, 200);
    assert.equal(res.body.status, status);
    assert.equal(typeof res.body.notification_warning, 'string');
    assert.deepEqual(sent.map((s) => s.topic), [`invoice.${action}`, 'audit.event']);
    const stored = (await get(app)).body;
    assert.equal(stored.status, status);
    assert.equal(stored.notification_warning, undefined);
    assert.match(logged.join('\n'), new RegExp(`invoice\\.${action}.*inv-5001`));
    assert.doesNotMatch(logged.join('\n'), /pat-1001|Duplicate charge/);
  });
}

test('audit.event publish failure alone does not warn about the notification', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { app } = setup({ failTopics: ['audit.event'] });
  const res = await approve(app);
  assert.equal(res.status, 200);
  assert.equal(res.body.notification_warning, undefined);
});

test('kafka.js has one literal call site for each decision topic', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'kafka.js'), 'utf8');
  for (const topic of ['invoice.approved', 'invoice.denied']) {
    assert.ok(source.includes(`producer.send({ topic: '${topic}', messages: message.messages })`), topic);
  }
});

test('kafka producer sends each decision to its own topic', async (t) => {
  const { Kafka } = require('kafkajs');
  const topics = [];
  t.mock.method(Kafka.prototype, 'producer', () => ({
    async connect() {},
    async send({ topic }) { topics.push(topic); },
  }));
  const { createProducer } = require('../src/kafka');
  const producer = createProducer({ kafkaEnabled: true });
  await producer.send({ topic: 'invoice.approved', messages: [] });
  await producer.send({ topic: 'invoice.denied', messages: [] });
  assert.deepEqual(topics, ['invoice.approved', 'invoice.denied']);
});
