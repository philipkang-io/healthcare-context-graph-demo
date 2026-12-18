'use strict';

const express = require('express');
const { createProducer } = require('./kafka');
const { createPatientsClient } = require('./clients/patientsClient');
const { createEhrClient } = require('./clients/ehrClient');

const SERVICE_NAME = 'hc-pharmacy-service';

// Valid identifier shape for path params and body id fields (contract rule).
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function validationError(res, message) {
  return res.status(400).json({ error: 'validation_error', message });
}

function seedPrescriptions() {
  const prescriptions = new Map();
  prescriptions.set('rx-4001', {
    prescription_id: 'rx-4001',
    patient_id: 'pat-1001',
    medication: 'Atorvastatin',
    dose: '20mg',
    status: 'issued',
  });
  return prescriptions;
}

function collectAllergies(records) {
  const allergies = [];
  for (const record of records || []) {
    if (Array.isArray(record.allergies)) {
      // Tolerate only string entries; ignore malformed allergy values.
      allergies.push(...record.allergies.filter((allergy) => typeof allergy === 'string'));
    }
  }
  return allergies;
}

function createApp(deps = {}) {
  const app = express();
  app.use(express.json({ limit: '32kb' }));

  const publisher = deps.publisher || createProducer();
  const patientsClient = deps.patientsClient || createPatientsClient();
  const ehrClient = deps.ehrClient || createEhrClient();
  const prescriptions = deps.store || seedPrescriptions();

  let prescriptionCounter = 4001;
  function nextPrescriptionId() {
    prescriptionCounter += 1;
    return `rx-${prescriptionCounter}`;
  }

  function isUpstreamNotFound(err) {
    return err && err.response && err.response.status === 404;
  }

  async function publishAudit(resourceType, resourceId, action) {
    await publisher.send({
      topic: 'audit.event',
      messages: [
        {
          key: resourceId,
          value: JSON.stringify({
            event_id: `evt-${Date.now()}-${resourceId}`,
            event_type: 'audit.event',
            occurred_at: new Date().toISOString(),
            source: SERVICE_NAME,
            data: {
              actor: SERVICE_NAME,
              action,
              resource_type: resourceType,
              resource_id: resourceId,
            },
          }),
        },
      ],
    });
  }

  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok', service: SERVICE_NAME });
  });

  app.post('/api/v2/prescriptions', async (req, res) => {
    const { patient_id: patientId, medication, dose } = req.body || {};
    if (!isValidId(patientId)) {
      return validationError(res, 'patient_id must be a string matching ^[A-Za-z0-9_-]+$');
    }
    if (!isNonEmptyString(medication)) {
      return validationError(res, 'medication must be a non-empty string');
    }
    if (!isNonEmptyString(dose)) {
      return validationError(res, 'dose must be a non-empty string');
    }

    let recordsResponse;
    try {
      await patientsClient.getPatient(patientId);
      recordsResponse = await ehrClient.getRecords(patientId);
    } catch (err) {
      if (isUpstreamNotFound(err)) {
        return res.status(404).json({ error: 'patient_not_found', message: `Patient ${patientId} not found` });
      }
      return res.status(502).json({ error: 'upstream_unavailable', message: 'An upstream service is unavailable' });
    }

    const allergies = collectAllergies(recordsResponse.data && recordsResponse.data.records);
    const conflict = allergies.find((allergy) => allergy.toLowerCase() === String(medication).toLowerCase());
    if (conflict) {
      return res.status(409).json({ error: 'allergy_conflict', message: `Medication ${medication} conflicts with a known patient allergy` });
    }

    const prescription = {
      prescription_id: nextPrescriptionId(),
      patient_id: patientId,
      medication,
      dose,
      status: 'issued',
    };
    prescriptions.set(prescription.prescription_id, prescription);

    await publisher.send({
      topic: 'prescription.issued',
      messages: [
        {
          key: prescription.prescription_id,
          value: JSON.stringify({
            event_id: `evt-${Date.now()}-${prescription.prescription_id}`,
            event_type: 'prescription.issued',
            occurred_at: new Date().toISOString(),
            source: SERVICE_NAME,
            data: {
              prescription_id: prescription.prescription_id,
              patient_id: prescription.patient_id,
              medication: prescription.medication,
              dose: prescription.dose,
              status: prescription.status,
            },
          }),
        },
      ],
    });
    await publishAudit('prescription', prescription.prescription_id, 'create');
    return res.status(201).json(prescription);
  });

  app.get('/api/v2/prescriptions/:prescription_id', (req, res) => {
    if (!isValidId(req.params.prescription_id)) {
      return validationError(res, 'prescription_id must match ^[A-Za-z0-9_-]+$');
    }
    const prescription = prescriptions.get(req.params.prescription_id);
    if (!prescription) {
      return res.status(404).json({ error: 'prescription_not_found', message: `Prescription ${req.params.prescription_id} not found` });
    }
    return res.status(200).json(prescription);
  });

  // Terminal error middleware: never leak err.stack/err.message.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'invalid_json', message: 'Request body is not valid JSON' });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'payload_too_large', message: 'Request body exceeds the 32kb limit' });
    }
    return res.status(500).json({ error: 'internal_error', message: 'internal error' });
  });

  return app;
}

module.exports = { createApp };
