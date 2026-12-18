const express = require('express');

const SERVICE_NAME = 'hc-analytics-service';

function createApp({ counters } = {}) {
  const app = express();
  app.use(express.json({ limit: '32kb' }));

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
