const { createApp } = require('./app');
const { createKafkaProducer } = require('./kafka');
const { createNotificationsClient } = require('./clients/notificationsClient');

const PORT = Number(process.env.PORT || 3001);
const KAFKA_ENABLED = (process.env.KAFKA_ENABLED || 'true') !== 'false';

async function main() {
  const publisher = createKafkaProducer({ enabled: KAFKA_ENABLED });
  if (KAFKA_ENABLED && publisher.connect) {
    await publisher.connect();
  }
  const app = createApp({ publisher, notificationsClient: createNotificationsClient() });
  app.listen(PORT, () => {
    console.log(`hc-patients-service listening on port ${PORT} (kafka ${KAFKA_ENABLED ? 'enabled' : 'disabled'})`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
