'use strict';

const { createApp } = require('./app');
const { createHandlers, startConsumer } = require('./consumer');
const { createPatientsClient } = require('./clients/patientsClient');

const PORT = process.env.PORT || 3007;

const store = new Map();
const counters = { notification: 0 };
const patientsClient = createPatientsClient();
const handlers = createHandlers({ patientsClient, store, counters });

const app = createApp({ patientsClient, store, counters });

startConsumer({ patientsClient, store, counters, handlers }).catch((err) => {
  console.error(`hc-notifications-service consumer failed to start: ${err.message}`);
});

app.listen(PORT, () => {
  console.log(`hc-notifications-service listening on port ${PORT}`);
});
