const axios = require('axios');

const PATIENTS_SERVICE_URL = process.env.PATIENTS_SERVICE_URL || 'http://hc-patients-service:3001';

async function getPatientSummary(patientId) {
  const response = await axios.get(`${PATIENTS_SERVICE_URL}/api/v2/patients/${encodeURIComponent(patientId)}/summary`);
  return response.data;
}

module.exports = { getPatientSummary };
