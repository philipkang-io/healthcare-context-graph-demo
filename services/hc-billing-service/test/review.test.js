const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');

const SUMMARY = {
  patient_id: 'pat-1001', display_name: 'Ada Example', status: 'active', preferred_channel: 'sms', phone: '555-0101',
};
const APPOINTMENT = {
  appointment_id: 'apt-2001', patient_id: 'pat-1001', start_time: '2026-02-01T09:00:00Z', reason: 'Checkup', status: 'booked',
};
const upstream = (status) => Object.assign(new Error(`status ${status}`), { response: { status } });

function setup({ patientError, appointmentError } = {}) {
  return createApp({
    publisher: { send: async () => {} },
    patientsClient: { async getPatientSummary() { if (patientError) throw patientError; return { data: SUMMARY }; } },
    appointmentsClient: { async getAppointment() { if (appointmentError) throw appointmentError; return { data: APPOINTMENT }; } },
  });
}
const review = (app, id = 'inv-5001') => request(app).get(`/api/v2/invoices/${id}/review`).timeout(3000);

test('review returns the invoice with patient and appointment details', async () => {
  const res = await review(setup());
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    invoice: { invoice_id: 'inv-5001', patient_id: 'pat-1001', appointment_id: 'apt-2001', amount_cents: 15000, status: 'issued' },
    patient: { patient_id: 'pat-1001', display_name: 'Ada Example', status: 'active' },
    appointment: APPOINTMENT,
  });
});

test('review does not expose the patient phone or channel', async () => {
  const res = await review(setup());
  assert.doesNotMatch(JSON.stringify(res.body), /555-0101|preferred_channel/);
});

for (const [label, options, status, error] of [
  ['unknown patient', { patientError: upstream(404) }, 404, 'patient_not_found'],
  ['unknown appointment', { appointmentError: upstream(404) }, 404, 'appointment_not_found'],
  ['patients down', { patientError: upstream(500) }, 502, 'upstream_unavailable'],
  ['appointments down', { appointmentError: new Error('ECONNREFUSED') }, 502, 'upstream_unavailable'],
]) {
  test(`review with ${label} returns ${status} ${error}`, async () => {
    const res = await review(setup(options));
    assert.equal(res.status, status);
    assert.equal(res.body.error, error);
  });
}

test('review of an unknown invoice returns 404, and a bad id 400', async () => {
  const app = setup();
  const missing = await review(app, 'inv-9999');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'invoice_not_found');
  const bad = await review(app, 'inv%201');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'validation_error');
});
