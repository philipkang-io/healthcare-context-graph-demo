// Event tests: the EHR consumer accepts both patient payload shapes.
//
// The breaking branch (breaking/patients-contact-payload) changes the patient
// payload that hc-patients-service puts on patient.created / patient.updated:
//   old: { patient_id, ..., contact: { phone, preferred_channel } }
//   new: { id, ..., contact_methods: [{ type, value, preferred }] }
// These tests feed BOTH shapes, wrapped in the real Kafka envelope the producer
// sends (see services/hc-patients-service/src/kafka.js `wrap`), straight to the
// existing consumer handler and assert the demographics cache updates for both.
// The new shape must work before the breaking change can merge; the
// old shape must keep working (backwards compatibility).

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPatientEventHandler } = require('../src/consumer');

// Mirrors the envelope in services/hc-patients-service/src/kafka.js `wrap`:
// message key = patient id, message value = JSON envelope with data = patient.
// Returns a kafkajs-shaped message: { key: Buffer, value: Buffer }.
function patientMessage(key, eventType, patient, { occurredAt = '2026-02-10T00:00:00Z' } = {}) {
  const envelope = {
    event_id: `evt-test-${eventType}-${key}`,
    event_type: eventType,
    occurred_at: occurredAt,
    source: 'hc-patients-service',
    data: patient,
  };
  return { key: Buffer.from(key), value: Buffer.from(JSON.stringify(envelope)) };
}

// Old shape, exactly as emitted today: contact.phone + contact.preferred_channel.
const OLD_SHAPE_PATIENT = {
  patient_id: 'pat-1002',
  first_name: 'Ben',
  last_name: 'Sample',
  date_of_birth: '1985-06-15',
  status: 'active',
  contact: { phone: '555-0102', preferred_channel: 'voice' },
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

// New shape, exactly as origin/breaking/patients-contact-payload emits it:
// `id` instead of `patient_id`, `contact_methods[]` instead of `contact`.
// Type values come from the breaking branch: 'phone' | 'sms' | 'portal'.
const NEW_SHAPE_PATIENT = {
  id: 'pat-1001',
  first_name: 'Ada',
  last_name: 'Example',
  date_of_birth: '1980-01-01',
  status: 'active',
  contact_methods: [
    { type: 'phone', value: '555-0101', preferred: false },
    { type: 'sms', value: '555-0101', preferred: true },
  ],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-02-10T00:00:00Z',
};

test('old-shape patient.updated event updates the demographics cache', async () => {
  const cache = new Map();
  const handle = createPatientEventHandler(cache);
  const message = patientMessage('pat-1002', 'patient.updated', OLD_SHAPE_PATIENT);
  await handle(message);
  assert.deepEqual(cache.get('pat-1002'), {
    patient_id: 'pat-1002',
    display_name: 'Ben Sample',
    status: 'active',
    preferred_channel: 'voice',
    updated_at: '2026-01-01T00:00:00Z',
  });
});

test('new-shape patient.updated event updates the demographics cache, cached channel from the preferred entry', async () => {
  const cache = new Map();
  const handle = createPatientEventHandler(cache);
  const message = patientMessage('pat-1001', 'patient.updated', NEW_SHAPE_PATIENT);
  await handle(message);
  // Preferred entry is the sms one, so the cached channel must be 'sms'.
  assert.deepEqual(cache.get('pat-1001'), {
    patient_id: 'pat-1001',
    display_name: 'Ada Example',
    status: 'active',
    preferred_channel: 'sms',
    updated_at: '2026-02-10T00:00:00Z',
  });
});

test('new-shape patient.updated maps a preferred "phone" contact method to cached channel "voice"', async () => {
  const cache = new Map();
  const handle = createPatientEventHandler(cache);
  const patient = {
    ...NEW_SHAPE_PATIENT,
    contact_methods: [
      { type: 'sms', value: '555-0101', preferred: false },
      { type: 'phone', value: '555-0101', preferred: true },
    ],
  };
  const message = patientMessage('pat-1001', 'patient.updated', patient);
  await handle(message);
  const cached = cache.get('pat-1001');
  assert.ok(cached, 'demographics cache must contain pat-1001 after a new-shape patient.updated');
  assert.equal(cached.preferred_channel, 'voice');
  assert.equal(cached.display_name, 'Ada Example');
  assert.equal(cached.status, 'active');
  assert.equal(cached.updated_at, '2026-02-10T00:00:00Z');
});

test('new-shape patient.updated with a preferred non-phone entry keeps its type as the cached channel (sms)', async () => {
  const cache = new Map();
  const handle = createPatientEventHandler(cache);
  const patient = {
    ...NEW_SHAPE_PATIENT,
    contact_methods: [
      { type: 'portal', value: 'portal', preferred: false },
      { type: 'sms', value: '555-0101', preferred: true },
    ],
  };
  const message = patientMessage('pat-1001', 'patient.updated', patient);
  await handle(message);
  const cached = cache.get('pat-1001');
  assert.ok(cached, 'demographics cache must contain pat-1001 after a new-shape patient.updated');
  assert.equal(cached.preferred_channel, 'sms');
});

test('new-shape patient.created event populates the demographics cache (preferred portal)', async () => {
  const cache = new Map();
  const handle = createPatientEventHandler(cache);
  const patient = {
    id: 'pat-1003',
    first_name: 'Cleo',
    last_name: 'Demo',
    date_of_birth: '1992-11-30',
    status: 'inactive',
    contact_methods: [{ type: 'portal', value: 'portal', preferred: true }],
    created_at: '2026-02-10T00:00:00Z',
    updated_at: '2026-02-10T00:00:00Z',
  };
  const message = patientMessage('pat-1003', 'patient.created', patient);
  await handle(message);
  assert.deepEqual(cache.get('pat-1003'), {
    patient_id: 'pat-1003',
    display_name: 'Cleo Demo',
    status: 'inactive',
    preferred_channel: 'portal',
    updated_at: '2026-02-10T00:00:00Z',
  });
});
