const express = require('express');
const defaultPatientsClient = require('./clients/patientsClient');

const SERVICE_NAME = 'hc-ehr-service';

function seedRecords() {
  const records = new Map();
  records.set('ehr-6001', {
    record_id: 'ehr-6001',
    patient_id: 'pat-1001',
    type: 'note',
    note: 'Baseline intake visit; fictional data.',
    allergies: ['penicillin'],
    created_at: '2026-01-02T00:00:00Z',
  });
  return records;
}

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function validationError(res, message) {
  return res.status(400).json({ error: 'validation_error', message });
}

function createApp({ publisher, patientsClient, demographicsCache } = {}) {
  const app = express();
  app.use(express.json({ limit: '32kb' }));

  const records = seedRecords();
  let sequence = 6002;
  // Local demographics cache, kept warm by the patient.created / patient.updated consumers.
  const cache = demographicsCache || new Map();
  const publish = publisher || { publish: async () => {} };
  const patients = patientsClient || defaultPatientsClient;

  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok', service: SERVICE_NAME });
  });

  app.get('/api/v2/ehr/:patient_id/records', async (req, res) => {
    const patientId = req.params.patient_id;
    if (!isValidId(patientId)) {
      return validationError(res, 'patient_id must match ^[A-Za-z0-9_-]+$');
    }
    let summary;
    try {
      summary = await patients.getPatientSummary(patientId);
    } catch (err) {
      if (err && err.response && err.response.status === 404) {
        return res.status(404).json({ error: 'patient_not_found', message: `patient ${patientId} not found` });
      }
      return res.status(502).json({ error: 'upstream_unavailable', message: 'patients service is unavailable' });
    }
    const patientRecords = [...records.values()]
      .filter((record) => record.patient_id === patientId)
      .map(({ patient_id, created_at, ...record }) => record);
    const cached = cache.get(patientId);
    const displayName = (summary && summary.display_name)
      || (cached && cached.display_name)
      || null;
    return res.status(200).json({
      patient_id: patientId,
      display_name: displayName,
      records: patientRecords,
    });
  });

  app.post('/api/v2/ehr/:patient_id/records', async (req, res) => {
    const patientId = req.params.patient_id;
    if (!isValidId(patientId)) {
      return validationError(res, 'patient_id must match ^[A-Za-z0-9_-]+$');
    }
    const { type, note, allergies } = req.body || {};
    if (!isNonEmptyString(type) || !isNonEmptyString(note)) {
      return validationError(res, 'type and note are required non-empty strings');
    }
    if (allergies !== undefined && !isStringArray(allergies)) {
      return validationError(res, 'allergies must be an array of strings');
    }
    try {
      await patients.getPatientSummary(patientId);
    } catch (err) {
      if (err && err.response && err.response.status === 404) {
        return res.status(404).json({ error: 'patient_not_found', message: `patient ${patientId} not found` });
      }
      return res.status(502).json({ error: 'upstream_unavailable', message: 'patients service is unavailable' });
    }
    const record = {
      record_id: `ehr-${sequence++}`,
      patient_id: patientId,
      type,
      note,
      created_at: new Date().toISOString(),
    };
    if (allergies !== undefined) {
      record.allergies = allergies;
    }
    records.set(record.record_id, record);
    await publish.publish('audit.event', record.record_id, {
      actor: SERVICE_NAME,
      action: 'ehr.record.created',
      resource_type: 'ehr_record',
      resource_id: record.record_id,
    });
    const { patient_id, created_at, ...responseRecord } = record;
    return res.status(201).json(responseRecord);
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
