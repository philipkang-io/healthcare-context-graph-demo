const { createApp } = require('./app');
const { startConsumer } = require('./consumer');

const PORT = Number(process.env.PORT || 3008);
const KAFKA_ENABLED = (process.env.KAFKA_ENABLED || 'true') !== 'false';

async function main() {
  const counters = { patients_created: 0, patients_updated: 0, audit_events: 0 };
  await startConsumer({ enabled: KAFKA_ENABLED, counters });
  const app = createApp({ counters });
  app.listen(PORT, () => {
    console.log(`hc-analytics-service listening on port ${PORT} (kafka ${KAFKA_ENABLED ? 'enabled' : 'disabled'})`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
