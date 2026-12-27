const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');

const BODY = { patient_id: 'pat-1001', channel: 'voice', phone: '555-0177' };
const noPatientsCall = {
  getPatientSummary() { throw new Error('confirmations must not call hc-patients-service'); },
};

test('POST /api/v2/notifications/confirmations stores a confirmation without calling patients', async () => {
  const app = createApp({ patientsClient: noPatientsCall });
  const res = await request(app).post('/api/v2/notifications/confirmations').send(BODY);
  assert.equal(res.status, 201);
  assert.equal(res.body.channel, 'voice');
  assert.equal(res.body.to_phone, '555-0177');
  assert.equal(res.body.subject, 'Your contact details were updated');
  const list = await request(app).get('/api/v2/notifications?patient_id=pat-1001');
  assert.deepEqual(list.body.notifications, [res.body]);
});

test('POST /api/v2/notifications/confirmations rejects invalid fields', async () => {
  const app = createApp({ patientsClient: noPatientsCall });
  for (const bad of [{ patient_id: 'pat/1' }, { channel: 'email' }, { phone: '' }, { phone: 5550177 }]) {
    const res = await request(app).post('/api/v2/notifications/confirmations').send({ ...BODY, ...bad });
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.equal(res.body.error, 'validation_error');
  }
});
