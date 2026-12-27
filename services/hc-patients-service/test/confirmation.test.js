const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');

const NEW_CONTACT = { phone: '555-0177', preferred_channel: 'voice' };

function setup({ fail = false } = {}) {
  const published = [];
  const sent = [];
  const state = { fail };
  const app = createApp({
    publisher: { publish: async (topic) => published.push(topic) },
    notificationsClient: {
      async sendConfirmation(body) {
        sent.push(body);
        if (state.fail) throw Object.assign(new Error('down'), { response: { status: 500 } });
      },
    },
  });
  const patch = (body) => request(app).patch('/api/v2/patients/pat-1001').send(body);
  return { app, patch, published, sent, state };
}

test('a contact change sends one confirmation with the new channel and phone', async () => {
  const { patch, sent } = setup();
  const res = await patch({ contact: NEW_CONTACT });
  assert.equal(res.status, 200);
  assert.equal(res.body.confirmation_warning, undefined);
  assert.deepEqual(sent, [{ patient_id: 'pat-1001', channel: 'voice', phone: '555-0177' }]);
});

test('a change that leaves contact alone sends no confirmation', async () => {
  const { patch, sent } = setup();
  await patch({ last_name: 'Renamed' });
  assert.equal(sent.length, 0);
});

test('repeating a successful update sends nothing', async () => {
  const { patch, sent, published } = setup();
  await patch({ contact: NEW_CONTACT });
  published.length = 0;
  sent.length = 0;
  const res = await patch({ contact: NEW_CONTACT });
  assert.equal(res.status, 200);
  assert.deepEqual(sent, []);
  assert.deepEqual(published, []);
});

test('a failed confirmation keeps the update and returns 200 with a warning', async () => {
  const { app, patch } = setup({ fail: true });
  const res = await patch({ contact: NEW_CONTACT });
  assert.equal(res.status, 200);
  assert.equal(typeof res.body.confirmation_warning, 'string');
  const after = await request(app).get('/api/v2/patients/pat-1001');
  assert.deepEqual(after.body.contact, NEW_CONTACT);
  assert.equal(after.body.confirmation_warning, undefined);
});

test('repeating after a failure sends only the confirmation', async () => {
  const { patch, sent, published, state } = setup({ fail: true });
  await patch({ contact: NEW_CONTACT });
  state.fail = false;
  published.length = 0;
  sent.length = 0;
  const res = await patch({ contact: NEW_CONTACT });
  assert.equal(res.body.confirmation_warning, undefined);
  assert.equal(sent.length, 1);
  assert.deepEqual(published, []);
});
