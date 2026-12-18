'use strict';

const axios = require('axios');

const EHR_SERVICE_URL = process.env.EHR_SERVICE_URL || 'http://hc-ehr-service:3003';

function createEhrClient(http = axios) {
  return {
    getRecords(patientId) {
      return http.get(`${EHR_SERVICE_URL}/api/v2/ehr/${encodeURIComponent(patientId)}/records`);
    },
  };
}

module.exports = { createEhrClient };
