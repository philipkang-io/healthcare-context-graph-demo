'use strict';

const express = require('express');
const { createProducer } = require('./kafka');
const { createPatientsClient } = require('./clients/patientsClient');
const { createEhrClient } = require('./clients/ehrClient');

const SERVICE_NAME = 'hc-pharmacy-service';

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
      allergies.push(...record.allergies);
    }
  }
  return allergies;
}

function createApp(deps = {}) {
  const app = express();
  app.use(express.json());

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
    if (!patientId || !medication || !dose) {
      return res.status(400).json({ error: 'validation_error', message: 'patient_id, medication and dose are required' });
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
    const prescription = prescriptions.get(req.params.prescription_id);
    if (!prescription) {
      return res.status(404).json({ error: 'prescription_not_found', message: `Prescription ${req.params.prescription_id} not found` });
    }
    return res.status(200).json(prescription);
  });

  return app;
}

module.exports = { createApp };
