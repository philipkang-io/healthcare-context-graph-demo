'use strict';

const express = require('express');
const { createProducer } = require('./kafka');
const { createPatientsClient } = require('./clients/patientsClient');
const { createAppointmentsClient } = require('./clients/appointmentsClient');

const SERVICE_NAME = 'hc-billing-service';

// Valid identifier shape for path params and body id fields (contract rule).
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function isValidId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function validationError(res, message) {
  return res.status(400).json({ error: 'validation_error', message });
}

function seedInvoices() {
  const invoices = new Map();
  invoices.set('inv-5001', {
    invoice_id: 'inv-5001',
    patient_id: 'pat-1001',
    appointment_id: 'apt-2001',
    amount_cents: 15000,
    status: 'issued',
  });
  return invoices;
}

function createApp(deps = {}) {
  const app = express();
  app.use(express.json({ limit: '32kb' }));

  const publisher = deps.publisher || createProducer();
  const patientsClient = deps.patientsClient || createPatientsClient();
  const appointmentsClient = deps.appointmentsClient || createAppointmentsClient();
  const invoices = deps.store || seedInvoices();

  let invoiceCounter = 5001;
  function nextInvoiceId() {
    invoiceCounter += 1;
    return `inv-${invoiceCounter}`;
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

  // The invoice is already stored when we publish, so a publish failure is logged
  // (topic + invoice id only) and the request still succeeds.
  function logPublishFailure(topic, invoiceId) {
    return (err) => {
      console.error(`[${SERVICE_NAME}] failed to publish ${topic} for invoice ${invoiceId}: ${err.message}`);
    };
  }

  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok', service: SERVICE_NAME });
  });

  app.post('/api/v2/invoices', async (req, res) => {
    const { patient_id: patientId, appointment_id: appointmentId, amount_cents: amountCents } = req.body || {};
    if (!isValidId(patientId)) {
      return validationError(res, 'patient_id must be a string matching ^[A-Za-z0-9_-]+$');
    }
    if (!isValidId(appointmentId)) {
      return validationError(res, 'appointment_id must be a string matching ^[A-Za-z0-9_-]+$');
    }
    if (!Number.isInteger(amountCents) || amountCents < 0) {
      return validationError(res, 'amount_cents must be a non-negative integer');
    }

    try {
      await patientsClient.getPatientSummary(patientId);
    } catch (err) {
      if (isUpstreamNotFound(err)) {
        return res.status(404).json({ error: 'patient_not_found', message: `Patient ${patientId} not found` });
      }
      return res.status(502).json({ error: 'upstream_unavailable', message: 'An upstream service is unavailable' });
    }

    let appointment;
    try {
      const response = await appointmentsClient.getAppointment(appointmentId);
      appointment = response.data;
    } catch (err) {
      if (isUpstreamNotFound(err)) {
        return res.status(404).json({ error: 'appointment_not_found', message: `Appointment ${appointmentId} not found` });
      }
      return res.status(502).json({ error: 'upstream_unavailable', message: 'An upstream service is unavailable' });
    }

    if (appointment.patient_id !== patientId) {
      return res.status(409).json({ error: 'appointment_patient_mismatch', message: `Appointment ${appointmentId} belongs to a different patient` });
    }

    const invoice = {
      invoice_id: nextInvoiceId(),
      patient_id: patientId,
      appointment_id: appointmentId,
      amount_cents: amountCents,
      status: 'issued',
    };
    invoices.set(invoice.invoice_id, invoice);

    await publisher.send({
      topic: 'invoice.issued',
      messages: [
        {
          key: invoice.invoice_id,
          value: JSON.stringify({
            event_id: `evt-${Date.now()}-${invoice.invoice_id}`,
            event_type: 'invoice.issued',
            occurred_at: new Date().toISOString(),
            source: SERVICE_NAME,
            data: {
              invoice_id: invoice.invoice_id,
              patient_id: invoice.patient_id,
              appointment_id: invoice.appointment_id,
              amount_cents: invoice.amount_cents,
              status: invoice.status,
            },
          }),
        },
      ],
    }).catch(logPublishFailure('invoice.issued', invoice.invoice_id));
    await publishAudit('invoice', invoice.invoice_id, 'create')
      .catch(logPublishFailure('audit.event', invoice.invoice_id));
    return res.status(201).json(invoice);
  });

  app.get('/api/v2/invoices/:invoice_id', (req, res) => {
    if (!isValidId(req.params.invoice_id)) {
      return validationError(res, 'invoice_id must match ^[A-Za-z0-9_-]+$');
    }
    const invoice = invoices.get(req.params.invoice_id);
    if (!invoice) {
      return res.status(404).json({ error: 'invoice_not_found', message: `Invoice ${req.params.invoice_id} not found` });
    }
    return res.status(200).json(invoice);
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
