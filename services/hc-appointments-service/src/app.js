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

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function createApp({ publisher, patientsClient } = {}) {
  const app = express();
  app.use(express.json());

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
    if (!isNonEmptyString(patient_id) || !isNonEmptyString(start_time) || !isNonEmptyString(reason)) {
      return res.status(400).json({
        error: 'validation_error',
        message: 'patient_id, start_time and reason are required',
      });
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

  return app;
}

module.exports = { createApp };
