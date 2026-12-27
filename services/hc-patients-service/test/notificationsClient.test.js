const test = require('node:test');
const assert = require('node:assert/strict');
const { createNotificationsClient } = require('../src/clients/notificationsClient');

const BODY = { patient_id: 'pat-1001', channel: 'voice', phone: '555-0177' };
const status = (code) => Object.assign(new Error(`status ${code}`), { response: { status: code } });
const networkError = () => Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' });

// Fake HTTP client that throws each queued error in turn, then succeeds.
function setup(errors) {
  const calls = [];
  const http = {
    async post(url, body, config) {
      calls.push({ url, body, config });
      if (errors.length) throw errors.shift();
      return { status: 201 };
    },
  };
  return { calls, client: createNotificationsClient({ http, retryDelayMs: 0 }) };
}

test('posts the confirmation once, with a timeout', async () => {
  const { client, calls } = setup([]);
  await client.sendConfirmation(BODY);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/v2\/notifications\/confirmations$/);
  assert.deepEqual(calls[0].body, BODY);
  assert.ok(calls[0].config.timeout > 0);
});

for (const [label, make] of [['500', () => status(500)], ['429', () => status(429)], ['a network error', networkError]]) {
  test(`retries ${label} three times, then gives up`, async () => {
    const { client, calls } = setup([make(), make(), make(), make()]);
    await assert.rejects(client.sendConfirmation(BODY));
    assert.equal(calls.length, 4);
  });
}

test('succeeds when a later attempt works', async () => {
  const { client, calls } = setup([status(500), networkError()]);
  await client.sendConfirmation(BODY);
  assert.equal(calls.length, 3);
});

test('does not retry a 400', async () => {
  const { client, calls } = setup([status(400)]);
  await assert.rejects(client.sendConfirmation(BODY));
  assert.equal(calls.length, 1);
});
