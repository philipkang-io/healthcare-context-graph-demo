const { Kafka } = require('kafkajs');

const SERVICE_NAME = 'hc-analytics-service';

function parseMessageValue(message) {
  let value = message && message.value;
  if (Buffer.isBuffer(value)) {
    value = value.toString('utf8');
  }
  if (typeof value === 'string') {
    value = JSON.parse(value);
  }
  return value;
}

// Handlers accept the raw kafkajs message (JSON string value in the
// {event_id, event_type, occurred_at, source, data} envelope).
function createAnalyticsHandlers(counters) {
  return {
    async handlePatientCreated(message) {
      parseMessageValue(message);
      counters.patients_created += 1;
    },
    async handlePatientUpdated(message) {
      parseMessageValue(message);
      counters.patients_updated += 1;
    },
    async handleAuditEvent(message) {
      parseMessageValue(message);
      counters.audit_events += 1;
    },
  };
}

async function startConsumer({ enabled = true, counters } = {}) {
  if (!enabled) {
    console.log(`[${SERVICE_NAME}] kafka disabled; consumer not started`);
    return null;
  }
  const counts = counters || { patients_created: 0, patients_updated: 0, audit_events: 0 };
  const kafka = new Kafka({
    clientId: SERVICE_NAME,
    brokers: (process.env.KAFKA_BROKERS || 'localhost:9092').split(','),
  });
  const consumer = kafka.consumer({ groupId: SERVICE_NAME });
  await consumer.connect();
  await consumer.subscribe({ topic: 'patient.created' });
  await consumer.subscribe({ topic: 'patient.updated' });
  await consumer.subscribe({ topic: 'audit.event' });
  const handlers = createAnalyticsHandlers(counts);
  const handlerByTopic = {
    'patient.created': handlers.handlePatientCreated,
    'patient.updated': handlers.handlePatientUpdated,
    'audit.event': handlers.handleAuditEvent,
  };
  await consumer.run({
    eachMessage: async ({ topic, message }) => {
      const handler = handlerByTopic[topic];
      if (!handler) {
        return;
      }
      try {
        await handler(message);
      } catch (err) {
        console.error(`[${SERVICE_NAME}] failed to handle message on ${topic}`, err);
      }
    },
  });
  return consumer;
}

module.exports = { createAnalyticsHandlers, startConsumer };
