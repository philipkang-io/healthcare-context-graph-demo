const express = require('express');
const defaultPatientsClient = require('./clients/patientsClient');

const SERVICE_NAME = 'hc-appointments-service';

function seedAppointments() {
  return new Map([
    ['apt-2001', {
      appointment_id: 'apt-2001',
      patient_id: 'pat-1001',
      start_time: '2026-02-01T15:00:00Z',
      reason: 'Annual checkup',
      status: 'booked',
    }],
  ]);
}

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

// Accepts ISO-8601 date-times such as 2026-02-01T15:00:00Z or with an offset.
function isIsoDateTime(value) {
  if (typeof value !== 'string') {
    return false;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?$/.test(value)) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

function validationError(res, message) {
  return res.status(400).json({ error: 'validation_error', message });
}

function createApp({ publisher, patientsClient } = {}) {
  const app = express();
  app.use(express.json({ limit: '32kb' }));

  const appointments = seedAppointments();
  let sequence = 2002;
  const publish = publisher || { publish: async () => {} };
  const patients = patientsClient || defaultPatientsClient;

  const publishAudit = (action, resourceId) => publish.publish('audit.event', resourceId, {
    actor: SERVICE_NAME,
    action,
    resource_type: 'appointment',
    resource_id: resourceId,
  });

  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok', service: SERVICE_NAME });
  });

  app.post('/api/v2/appointments', async (req, res) => {
    const { patient_id, start_time, reason } = req.body || {};
    if (!isValidId(patient_id)) {
      return validationError(res, 'patient_id is required and must match ^[A-Za-z0-9_-]+$');
    }
    if (!isIsoDateTime(start_time)) {
      return validationError(res, 'start_time is required and must be an ISO-8601 date-time');
    }
    if (!isNonEmptyString(reason)) {
      return validationError(res, 'reason is required and must be a non-empty string');
    }
    let patient;
    try {
      patient = await patients.getPatient(patient_id);
    } catch (err) {
      if (err && err.response && err.response.status === 404) {
        return res.status(404).json({ error: 'patient_not_found', message: `patient ${patient_id} not found` });
      }
      return res.status(502).json({ error: 'upstream_unavailable', message: 'patients service is unavailable' });
    }
    if (patient.status && patient.status !== 'active') {
      return res.status(409).json({ error: 'patient_inactive', message: `patient ${patient_id} is inactive` });
    }
    const appointment = {
      appointment_id: `apt-${sequence++}`,
      patient_id,
      start_time,
      reason,
      status: 'booked',
    };
    appointments.set(appointment.appointment_id, appointment);
    await publish.publish('appointment.booked', appointment.appointment_id, appointment);
    await publishAudit('appointment.booked', appointment.appointment_id);
    return res.status(201).json(appointment);
  });

  app.get('/api/v2/appointments/:appointment_id', (req, res) => {
    if (!isValidId(req.params.appointment_id)) {
      return validationError(res, 'appointment_id must match ^[A-Za-z0-9_-]+$');
    }
    const appointment = appointments.get(req.params.appointment_id);
    if (!appointment) {
      return res.status(404).json({
        error: 'appointment_not_found',
        message: `appointment ${req.params.appointment_id} not found`,
      });
    }
    return res.status(200).json(appointment);
  });

  app.post('/api/v2/appointments/:appointment_id/cancel', async (req, res) => {
    if (!isValidId(req.params.appointment_id)) {
      return validationError(res, 'appointment_id must match ^[A-Za-z0-9_-]+$');
    }
    const appointment = appointments.get(req.params.appointment_id);
    if (!appointment) {
      return res.status(404).json({
        error: 'appointment_not_found',
        message: `appointment ${req.params.appointment_id} not found`,
      });
    }
    if (appointment.status === 'cancelled') {
      return res.status(409).json({ error: 'already_cancelled', message: `appointment ${appointment.appointment_id} is already cancelled` });
    }
    appointment.status = 'cancelled';
    await publish.publish('appointment.cancelled', appointment.appointment_id, appointment);
    await publishAudit('appointment.cancelled', appointment.appointment_id);
    return res.status(200).json(appointment);
  });

  // Terminal error middleware: never leaks err.stack/err.message.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'invalid_json', message: 'request body is not valid JSON' });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'payload_too_large', message: 'request body exceeds the 32kb limit' });
    }
    return res.status(500).json({ error: 'internal_error', message: 'internal error' });
  });

  return app;
}

module.exports = { createApp };
