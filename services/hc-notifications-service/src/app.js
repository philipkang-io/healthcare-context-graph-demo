'use strict';

const express = require('express');
const { createPatientsClient } = require('./clients/patientsClient');

const SERVICE_NAME = 'hc-notifications-service';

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

function createApp(deps = {}) {
  const app = express();
  app.use(express.json({ limit: '32kb' }));

  const patientsClient = deps.patientsClient || createPatientsClient();
  const notifications = deps.store || new Map();
  const counters = deps.counters || { notification: 0 };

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

  // The caller passes channel and phone, so this route never calls
  // hc-patients-service back (patients calls it during a contact update).
  app.post('/api/v2/notifications/confirmations', (req, res) => {
    const { patient_id: patientId, channel, phone } = req.body || {};
    if (!isValidId(patientId)) {
      return validationError(res, 'patient_id must be a string matching ^[A-Za-z0-9_-]+$');
    }
    if (!['sms', 'voice', 'portal'].includes(channel)) {
      return validationError(res, 'channel must be one of sms|voice|portal');
    }
    if (!isNonEmptyString(phone)) {
      return validationError(res, 'phone must be a non-empty string');
    }
    counters.notification += 1;
    const notification = {
      notification_id: `ntf-${counters.notification}`,
      patient_id: patientId,
      channel,
      subject: 'Your contact details were updated',
      to_phone: phone,
    };
    notifications.set(notification.notification_id, notification);
    return res.status(201).json(notification);
  });

  app.post('/api/v2/notifications/preview', async (req, res) => {
    const { patient_id: patientId, subject } = req.body || {};
    if (!isValidId(patientId)) {
      return validationError(res, 'patient_id must be a string matching ^[A-Za-z0-9_-]+$');
    }
    if (!isNonEmptyString(subject)) {
      return validationError(res, 'subject must be a non-empty string');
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
