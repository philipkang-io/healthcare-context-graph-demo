'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandlers, startConsumer } = require('../src/consumer');

const patientsClient = {
  async getPatientSummary() {
    return { data: { preferred_channel: 'sms', phone: '555-0101' } };
  },
};
const message = (data) => ({ value: Buffer.from(JSON.stringify({ data })) });

for (const [topic, subject] of [
  ['invoice.approved', 'Invoice approved: inv-5001'],
  ['invoice.denied', 'Invoice denied: inv-5001'],
]) {
  test(`consumer handler for ${topic} stores a notification for the patient`, async () => {
    const store = new Map();
    const handlers = createHandlers({ patientsClient, store });
    await handlers[topic]({ message: message({ invoice_id: 'inv-5001', patient_id: 'pat-1001' }) });
    const [notification] = store.values();
    assert.deepEqual(notification, {
      notification_id: 'ntf-1', patient_id: 'pat-1001', channel: 'sms', subject, topic, to_phone: '555-0101',
    });
  });
}

test('the consumer subscribes to the decision topics', async (t) => {
  const { Kafka } = require('kafkajs');
  const subscribed = [];
  t.mock.method(Kafka.prototype, 'consumer', () => ({
    async connect() {},
    async subscribe({ topic }) { subscribed.push(topic); },
    async run() {},
  }));
  await startConsumer({ patientsClient, store: new Map() }, { kafkaEnabled: true });
  assert.ok(subscribed.includes('invoice.approved'), 'invoice.approved');
  assert.ok(subscribed.includes('invoice.denied'), 'invoice.denied');
});
