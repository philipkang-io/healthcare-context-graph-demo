'use strict';

const express = require('express');
const { createPatientsClient } = require('./clients/patientsClient');

const SERVICE_NAME = 'hc-notifications-service';

function createApp(deps = {}) {
  const app = express();
  app.use(express.json());

  const patientsClient = deps.patientsClient || createPatientsClient();
  const notifications = deps.store || new Map();

  function isUpstreamNotFound(err) {
    return err && err.response && err.response.status === 404;
  }

  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok', service: SERVICE_NAME });
  });

  app.get('/api/v2/notifications', (req, res) => {
    const patientId = req.query.patient_id;
    if (!patientId) {
      return res.status(400).json({ error: 'missing_patient_id', message: 'Query parameter patient_id is required' });
    }
    const matches = [...notifications.values()].filter((notification) => notification.patient_id === patientId);
    return res.status(200).json({ notifications: matches });
  });

  app.post('/api/v2/notifications/preview', async (req, res) => {
    const { patient_id: patientId, subject } = req.body || {};
    if (!patientId || !subject) {
      return res.status(400).json({ error: 'validation_error', message: 'patient_id and subject are required' });
    }
    try {
      const summaryResponse = await patientsClient.getPatientSummary(patientId);
      const summary = summaryResponse.data;
      return res.status(200).json({
        channel: summary.preferred_channel,
        to_phone: summary.phone,
        subject,
      });
    } catch (err) {
      if (isUpstreamNotFound(err)) {
        return res.status(404).json({ error: 'patient_not_found', message: `Patient ${patientId} not found` });
      }
      return res.status(502).json({ error: 'upstream_unavailable', message: 'An upstream service is unavailable' });
    }
  });

  return app;
}

module.exports = { createApp };
