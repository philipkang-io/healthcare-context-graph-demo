'use strict';

const express = require('express');
const { createProducer } = require('./kafka');
const { createPatientsClient } = require('./clients/patientsClient');
const { createEhrClient } = require('./clients/ehrClient');

const SERVICE_NAME = 'hc-lab-orders-service';

function seedOrders() {
  const orders = new Map();
  orders.set('lab-3001', {
    order_id: 'lab-3001',
    patient_id: 'pat-1001',
    test_code: 'CBC',
    status: 'ordered',
  });
  return orders;
}

function createApp(deps = {}) {
  const app = express();
  app.use(express.json());

  const publisher = deps.publisher || createProducer();
  const patientsClient = deps.patientsClient || createPatientsClient();
  const ehrClient = deps.ehrClient || createEhrClient();
  const orders = deps.store || seedOrders();

  let orderCounter = 3001;
  function nextOrderId() {
    orderCounter += 1;
    return `lab-${orderCounter}`;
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

  app.post('/api/v2/lab-orders', async (req, res) => {
    const { patient_id: patientId, test_code: testCode } = req.body || {};
    if (!patientId || !testCode) {
      return res.status(400).json({ error: 'validation_error', message: 'patient_id and test_code are required' });
    }
    try {
      await patientsClient.getPatient(patientId);
      await ehrClient.getRecords(patientId);
    } catch (err) {
      if (isUpstreamNotFound(err)) {
        return res.status(404).json({ error: 'patient_not_found', message: `Patient ${patientId} not found` });
      }
      return res.status(502).json({ error: 'upstream_unavailable', message: 'An upstream service is unavailable' });
    }

    const order = {
      order_id: nextOrderId(),
      patient_id: patientId,
      test_code: testCode,
      status: 'ordered',
    };
    orders.set(order.order_id, order);
    await publishAudit('lab_order', order.order_id, 'create');
    return res.status(201).json(order);
  });

  app.get('/api/v2/lab-orders/:order_id', (req, res) => {
    const order = orders.get(req.params.order_id);
    if (!order) {
      return res.status(404).json({ error: 'lab_order_not_found', message: `Lab order ${req.params.order_id} not found` });
    }
    return res.status(200).json(order);
  });

  app.post('/api/v2/lab-orders/:order_id/results', async (req, res) => {
    const order = orders.get(req.params.order_id);
    if (!order) {
      return res.status(404).json({ error: 'lab_order_not_found', message: `Lab order ${req.params.order_id} not found` });
    }
    const { result_value: resultValue, unit } = req.body || {};
    if (resultValue === undefined || resultValue === null || !unit) {
      return res.status(400).json({ error: 'validation_error', message: 'result_value and unit are required' });
    }

    order.status = 'resulted';
    order.result_value = resultValue;
    order.unit = unit;

    await publisher.send({
      topic: 'lab.result.available',
      messages: [
        {
          key: order.order_id,
          value: JSON.stringify({
            event_id: `evt-${Date.now()}-${order.order_id}`,
            event_type: 'lab.result.available',
            occurred_at: new Date().toISOString(),
            source: SERVICE_NAME,
            data: {
              order_id: order.order_id,
              patient_id: order.patient_id,
              test_code: order.test_code,
              status: order.status,
              result_value: resultValue,
              unit,
            },
          }),
        },
      ],
    });
    await publishAudit('lab_order', order.order_id, 'result');
    return res.status(200).json(order);
  });

  return app;
}

module.exports = { createApp };
