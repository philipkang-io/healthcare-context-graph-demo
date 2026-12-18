'use strict';
const express = require('express');

function createApp({ store, publisher }) {
  const app = express();
  app.use(express.json());

  // GET /api/patients/:patient_id
  app.get('/api/patients/:patient_id', (req, res) => {
    const patient = store.get(req.params.patient_id);
    if (!patient) return res.status(404).json({ error: 'patient_not_found' });
    return res.json(patient);
  });

  // POST /api/patients (spike: used to emit patient.created)
  app.post('/api/patients', async (req, res) => {
    const patient = store.create(req.body);
    await publisher.publishPatientCreated(patient);
    return res.status(201).json(patient);
  });

  return app;
}

module.exports = { createApp };
