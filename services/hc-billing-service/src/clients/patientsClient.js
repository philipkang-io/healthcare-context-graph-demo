'use strict';

const axios = require('axios');

const PATIENTS_SERVICE_URL = process.env.PATIENTS_SERVICE_URL || 'http://hc-patients-service:3001';

function createPatientsClient(http = axios) {
  return {
    getPatientSummary(patientId) {
      return http.get(`${PATIENTS_SERVICE_URL}/api/v2/patients/${encodeURIComponent(patientId)}/summary`);
    },
  };
}

module.exports = { createPatientsClient };
