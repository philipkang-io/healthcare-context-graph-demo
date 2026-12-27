const axios = require('axios');

const NOTIFICATIONS_SERVICE_URL = process.env.NOTIFICATIONS_SERVICE_URL || 'http://hc-notifications-service:3007';

// 500, 429 and network errors (including timeouts) are worth another attempt.
function isRetryable(err) {
  return !err.response || err.response.status === 500 || err.response.status === 429;
}

function createNotificationsClient({ http = axios, maxRetries = 3, retryDelayMs = 200, timeoutMs = 2000 } = {}) {
  return {
    async sendConfirmation({ patient_id, channel, phone }) {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await http.post(
            `${NOTIFICATIONS_SERVICE_URL}/api/v2/notifications/confirmations`,
            { patient_id, channel, phone },
            { timeout: timeoutMs },
          );
        } catch (err) {
          if (attempt >= maxRetries || !isRetryable(err)) throw err;
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs * 2 ** attempt));
        }
      }
    },
  };
}

module.exports = { createNotificationsClient };
