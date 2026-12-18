'use strict';

const axios = require('axios');

const APPOINTMENTS_SERVICE_URL = process.env.APPOINTMENTS_SERVICE_URL || 'http://hc-appointments-service:3002';

function createAppointmentsClient(http = axios) {
  return {
    getAppointment(appointmentId) {
      return http.get(`${APPOINTMENTS_SERVICE_URL}/api/v2/appointments/${encodeURIComponent(appointmentId)}`);
    },
  };
}

module.exports = { createAppointmentsClient };
