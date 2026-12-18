const express = require('express');

const SERVICE_NAME = 'hc-analytics-service';

function createApp({ counters } = {}) {
  const app = express();
  app.use(express.json());

  const counts = counters || { patients_created: 0, patients_updated: 0, audit_events: 0 };

  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok', service: SERVICE_NAME });
  });

  app.get('/api/v2/analytics/summary', (req, res) => {
    res.status(200).json({
      patients_created: counts.patients_created,
      patients_updated: counts.patients_updated,
      audit_events: counts.audit_events,
    });
  });

  return app;
}

module.exports = { createApp };
