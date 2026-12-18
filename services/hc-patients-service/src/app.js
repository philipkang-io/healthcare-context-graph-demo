const express = require('express');

const SERVICE_NAME = 'hc-patients-service';

const ALLOWED_PATCH_FIELDS = new Set(['first_name', 'last_name', 'contact', 'status']);

function seedPatients() {
  return new Map([
    ['pat-1001', {
      patient_id: 'pat-1001',
      first_name: 'Ada',
      last_name: 'Example',
      date_of_birth: '1980-01-01',
      status: 'active',
      contact: { phone: '555-0101', preferred_channel: 'sms' },
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }],
    ['pat-1002', {
      patient_id: 'pat-1002',
      first_name: 'Ben',
      last_name: 'Sample',
      date_of_birth: '1985-06-15',
      status: 'active',
      contact: { phone: '555-0102', preferred_channel: 'voice' },
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }],
    ['pat-1003', {
      patient_id: 'pat-1003',
      first_name: 'Cleo',
      last_name: 'Demo',
      date_of_birth: '1992-11-30',
      status: 'inactive',
      contact: { phone: '555-0103', preferred_channel: 'portal' },
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }],
  ]);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function createApp({ publisher } = {}) {
  const app = express();
  app.use(express.json());

  const patients = seedPatients();
  let sequence = 1004;
  const publish = publisher || { publish: async () => {} };

  const publishAudit = (action, resourceId) => publish.publish('audit.event', resourceId, {
    actor: SERVICE_NAME,
    action,
    resource_type: 'patient',
    resource_id: resourceId,
  });

  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok', service: SERVICE_NAME });
  });

  app.post('/api/v2/patients', async (req, res) => {
    const { first_name, last_name, date_of_birth, contact } = req.body || {};
    if (!isNonEmptyString(first_name) || !isNonEmptyString(last_name) || !isNonEmptyString(date_of_birth)) {
      return res.status(400).json({
        error: 'validation_error',
        message: 'first_name, last_name and date_of_birth are required',
      });
    }
    if (contact !== undefined && (typeof contact !== 'object' || contact === null)) {
      return res.status(400).json({ error: 'validation_error', message: 'contact must be an object' });
    }
    const now = new Date().toISOString();
    const patient = {
      patient_id: `pat-${sequence++}`,
      first_name,
      last_name,
      date_of_birth,
      status: 'active',
      contact: contact || null,
      created_at: now,
      updated_at: now,
    };
    patients.set(patient.patient_id, patient);
    await publish.publish('patient.created', patient.patient_id, patient);
    await publishAudit('patient.created', patient.patient_id);
    return res.status(201).json(patient);
  });

  // Declared before /:patient_id so "search" is not treated as an id.
  app.get('/api/v2/patients/search', (req, res) => {
    const q = req.query.q;
    if (!isNonEmptyString(q)) {
      return res.status(400).json({ error: 'missing_query', message: 'query parameter q is required' });
    }
    const needle = q.trim().toLowerCase();
    const results = [...patients.values()].filter((p) =>
      p.first_name.toLowerCase().includes(needle) || p.last_name.toLowerCase().includes(needle));
    return res.status(200).json({ results, total: results.length });
  });

  app.get('/api/v2/patients/:patient_id', (req, res) => {
    const patient = patients.get(req.params.patient_id);
    if (!patient) {
      return res.status(404).json({ error: 'patient_not_found', message: `patient ${req.params.patient_id} not found` });
    }
    return res.status(200).json(patient);
  });

  app.patch('/api/v2/patients/:patient_id', async (req, res) => {
    const patient = patients.get(req.params.patient_id);
    if (!patient) {
      return res.status(404).json({ error: 'patient_not_found', message: `patient ${req.params.patient_id} not found` });
    }
    const body = req.body || {};
    const unknown = Object.keys(body).filter((key) => !ALLOWED_PATCH_FIELDS.has(key));
    if (unknown.length > 0) {
      return res.status(400).json({
        error: 'invalid_field',
        message: `cannot update field(s): ${unknown.join(', ')}`,
      });
    }
    for (const key of Object.keys(body)) {
      patient[key] = body[key];
    }
    patient.updated_at = new Date().toISOString();
    await publish.publish('patient.updated', patient.patient_id, patient);
    await publishAudit('patient.updated', patient.patient_id);
    return res.status(200).json(patient);
  });

  app.get('/api/v2/patients/:patient_id/summary', (req, res) => {
    const patient = patients.get(req.params.patient_id);
    if (!patient) {
      return res.status(404).json({ error: 'patient_not_found', message: `patient ${req.params.patient_id} not found` });
    }
    return res.status(200).json({
      patient_id: patient.patient_id,
      display_name: `${patient.first_name} ${patient.last_name}`,
      status: patient.status,
      preferred_channel: patient.contact ? patient.contact.preferred_channel : null,
      phone: patient.contact ? patient.contact.phone : null,
    });
  });

  return app;
}

module.exports = { createApp };
