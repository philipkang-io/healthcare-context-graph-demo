'use strict';
// Billing -> notifications across the event boundary: what billing publishes is
// handed to the notifications consumer handlers. Stands in for the broker only.
const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const billing = require('../services/hc-billing-service/src/app');
const notifications = require('../services/hc-notifications-service/src/app');
const { createHandlers } = require('../services/hc-notifications-service/src/consumer');

const patientsClient = {
  async getPatientSummary() {
    return { data: { preferred_channel: 'sms', phone: '555-0101' } };
  },
};

for (const [action, body, subject] of [
  ['approve', {}, 'Invoice approved: inv-5001'],
  ['deny', { reason: 'Duplicate charge' }, 'Invoice denied: inv-5001'],
]) {
  test(`${action} leads to one patient notification`, async () => {
    const store = new Map();
    const handlers = createHandlers({ patientsClient, store });
    const billingApp = billing.createApp({
      publisher: {
        async send({ topic, messages }) {
          for (const message of messages) {
            if (handlers[topic]) await handlers[topic]({ message: { value: Buffer.from(message.value) } });
          }
        },
      },
    });
    const notificationsApp = notifications.createApp({ patientsClient, store });

    const url = `/api/v2/invoices/inv-5001/${action}`;
    assert.strictEqual((await request(billingApp).post(url).send(body).timeout(3000)).status, 200);
    assert.strictEqual((await request(billingApp).post(url).send(body).timeout(3000)).status, 409);

    const res = await request(notificationsApp).get('/api/v2/notifications?patient_id=pat-1001').timeout(3000);
    assert.deepStrictEqual(res.body.notifications.map((n) => n.subject), [subject]);
  });
}
