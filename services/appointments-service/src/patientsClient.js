'use strict';
const axios = require('axios');

const PATIENTS_SERVICE_URL = process.env.PATIENTS_SERVICE_URL || 'http://patients-service:3001';

// Calls patients-service: GET /api/patients/:patient_id
async function getPatient(patientId) {
  const res = await axios.get(`${PATIENTS_SERVICE_URL}/api/patients/${patientId}`);
  return res.data;
}

module.exports = { getPatient, PATIENTS_SERVICE_URL };
