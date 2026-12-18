'use strict';

const { Kafka } = require('kafkajs');

const SERVICE_NAME = 'hc-notifications-service';

/**
 * hc-notifications-service publishes nothing, but keeps the standard producer
 * factory so the service can emit in future. When KAFKA_ENABLED=false every
 * send is a no-op that logs (used by CI/collections).
 */
function createProducer(options = {}) {
  const kafkaEnabled = options.kafkaEnabled !== undefined
    ? options.kafkaEnabled
    : process.env.KAFKA_ENABLED !== 'false';

  if (!kafkaEnabled) {
    return {
      async send({ topic }) {
        console.log(`[${SERVICE_NAME}] KAFKA_ENABLED=false, skipping publish to ${topic}`);
      },
    };
  }

  const kafka = new Kafka({
    clientId: SERVICE_NAME,
    brokers: (process.env.KAFKA_BROKERS || 'localhost:9092').split(','),
  });
  const producer = kafka.producer();
  let connectPromise = null;

  return {
    async send(message) {
      if (!connectPromise) {
        connectPromise = producer.connect();
      }
      await connectPromise;
      return producer.send(message);
    },
  };
}

module.exports = { createProducer };
