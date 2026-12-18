const { createApp } = require('./app');
const { createKafkaProducer } = require('./kafka');
const { startConsumer } = require('./consumer');

const PORT = Number(process.env.PORT || 3003);
const KAFKA_ENABLED = (process.env.KAFKA_ENABLED || 'true') !== 'false';

async function main() {
  const demographicsCache = new Map();
  const publisher = createKafkaProducer({ enabled: KAFKA_ENABLED });
  if (KAFKA_ENABLED && publisher.connect) {
    await publisher.connect();
  }
  await startConsumer({ enabled: KAFKA_ENABLED, demographicsCache });
  const app = createApp({ publisher, demographicsCache });
  app.listen(PORT, () => {
    console.log(`hc-ehr-service listening on port ${PORT} (kafka ${KAFKA_ENABLED ? 'enabled' : 'disabled'})`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
