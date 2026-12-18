'use strict';

const { createApp } = require('./app');
const { createProducer } = require('./kafka');

const PORT = process.env.PORT || 3006;

const publisher = createProducer();
const app = createApp({ publisher });

app.listen(PORT, () => {
  console.log(`hc-billing-service listening on port ${PORT}`);
});
