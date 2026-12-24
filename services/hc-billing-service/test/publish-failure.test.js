'use strict';

// Publish-failure behavior for hc-billing-service (fictional data only, no
// network, no broker). Contract: once the invoice is stored, POST
// /api/v2/invoices must still return 201 with the invoice body even if Kafka
// publishing fails — a 500 would make clients retry and create duplicate
// invoices. Each failed publish is logged with the topic and invoice id (no
// payload, no patient data), and a failed invoice.issued must not prevent the
// audit.event attempt.

const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const { createApp } = require('../src/app');
const { createProducer } = require('../src/kafka');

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

function okAppointmentsClient() {
  return {
    async getAppointment(appointmentId) {
      return { data: { appointment_id: appointmentId, patient_id: 'pat-1001', status: 'booked' } };
    },
  };
}

// Publisher whose send() rejects for the topics in failTopics; records every
// attempted send (topic + key only).
function failingPublisher(failTopics) {
  const attempted = [];
  return {
    attempted,
    async send(msg) {
      attempted.push({ topic: msg.topic, key: msg.messages[0].key });
      if (failTopics.includes(msg.topic)) {
        throw new Error('broker down');
      }
    },
  };
}

function buildApp(publisher) {
  return createApp({
    publisher,
    patientsClient: okPatientsClient(),
    appointmentsClient: okAppointmentsClient(),
  });
}

function captureConsoleError(fn) {
  const calls = [];
  const original = console.error;
  console.error = (...args) => calls.push(args);
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      console.error = original;
    })
    .then((result) => ({ result, calls }));
}

function watchUnhandled(t) {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.removeListener('unhandledRejection', onUnhandled));
  return unhandled;
}

test('invoice.issued publish fails -> 201 with invoice body, invoice readable by GET, audit.event still attempted, failure logged', async (t) => {
  const unhandled = watchUnhandled(t);

  const publisher = failingPublisher(['invoice.issued']);
  const app = buildApp(publisher);

  const { result: res, calls: errorLogs } = await captureConsoleError(() =>
    request(app)
      .post('/api/v2/invoices')
      .timeout(3000) // unhandled publish errors leave the request unanswered; fail, don't hang
      .send({ patient_id: 'pat-1001', appointment_id: 'apt-2001', amount_cents: 15000 }),
  );

  assert.equal(res.status, 201);
  assert.equal(res.body.patient_id, 'pat-1001');
  assert.equal(res.body.appointment_id, 'apt-2001');
  assert.equal(res.body.amount_cents, 15000);
  assert.equal(res.body.status, 'issued');
  assert.match(res.body.invoice_id, /^inv-\d+$/);

  // Both topics were attempted, invoice.issued before audit.event.
  assert.deepEqual(
    publisher.attempted.map((a) => a.topic),
    ['invoice.issued', 'audit.event'],
  );
  assert.equal(publisher.attempted[0].key, res.body.invoice_id);
  assert.equal(publisher.attempted[1].key, res.body.invoice_id);

  // Failure was logged with the topic and invoice id only (no payload, no patient data).
  const logged = errorLogs.map((args) => args.join(' ')).join('\n');
  assert.match(logged, /invoice\.issued/);
  assert.match(logged, new RegExp(res.body.invoice_id));
  assert.doesNotMatch(logged, /pat-1001|apt-2001|15000/);

  // The stored invoice is readable by GET.
  const getRes = await request(app).get(`/api/v2/invoices/${res.body.invoice_id}`);
  assert.equal(getRes.status, 200);
  assert.deepEqual(getRes.body, res.body);

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unhandled, []);
});

test('all publishes fail -> 201 with invoice body, both topics attempted, both failures logged', async (t) => {
  const unhandled = watchUnhandled(t);

  const publisher = failingPublisher(['invoice.issued', 'audit.event']);
  const app = buildApp(publisher);

  const { result: res, calls: errorLogs } = await captureConsoleError(() =>
    request(app)
      .post('/api/v2/invoices')
      .timeout(3000) // unhandled publish errors leave the request unanswered; fail, don't hang
      .send({ patient_id: 'pat-1001', appointment_id: 'apt-2001', amount_cents: 4200 }),
  );

  assert.equal(res.status, 201);
  assert.equal(res.body.amount_cents, 4200);
  assert.match(res.body.invoice_id, /^inv-\d+$/);

  assert.deepEqual(
    publisher.attempted.map((a) => a.topic),
    ['invoice.issued', 'audit.event'],
  );

  // Each failed publish logged separately, with its topic and the invoice id
  // (no payload, no patient data).
  const loggedLines = errorLogs.map((args) => args.join(' '));
  const logged = loggedLines.join('\n');
  assert.match(logged, /invoice\.issued/);
  assert.match(logged, /audit\.event/);
  assert.ok(
    loggedLines.filter((line) => line.includes(res.body.invoice_id)).length >= 2,
    'each failed publish log line must include the invoice id',
  );
  assert.doesNotMatch(logged, /pat-1001|apt-2001|4200/);

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unhandled, []);
});

test('kafka producer: a failed connect is not cached, so a later publish can succeed', async () => {
  // Stub the kafkajs producer (prototype patch, no network): first connect
  // rejects, second connect succeeds. With the connect promise cached after
  // failure, the second send would re-await the rejected promise and fail;
  // fixed code retries the connect.
  const { Kafka } = require('kafkajs');
  const originalProducer = Kafka.prototype.producer;
  let connectCalls = 0;
  Kafka.prototype.producer = function producerStub() {
    return {
      async connect() {
        connectCalls += 1;
        if (connectCalls === 1) {
          throw new Error('connect failed');
        }
      },
      async send() {
        return [{ offset: '0' }];
      },
    };
  };
  try {
    const producer = createProducer({ kafkaEnabled: true });
    const message = { topic: 'invoice.issued', messages: [{ key: 'inv-x', value: '{}' }] };
    await assert.rejects(producer.send(message), /connect failed/);
    await producer.send(message); // must retry connect and succeed
    assert.equal(connectCalls, 2);
  } finally {
    Kafka.prototype.producer = originalProducer;
  }
});
