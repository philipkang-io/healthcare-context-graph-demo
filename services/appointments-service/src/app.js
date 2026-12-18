'use strict';
const express = require('express');
const { getPatient } = require('./patientsClient');

const app = express();
app.use(express.json());

// GET /api/appointments/:appointment_id
app.get('/api/appointments/:appointment_id', async (req, res) => {
  const patient = await getPatient('pat-1001');
  res.json({ appointment_id: req.params.appointment_id, patient });
});

module.exports = { app };
