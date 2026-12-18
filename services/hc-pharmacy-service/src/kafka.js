'use strict';

const { Kafka } = require('kafkajs');

const SERVICE_NAME = 'hc-pharmacy-service';

/**
 * Create the Kafka producer wrapper for this service.
 * When KAFKA_ENABLED=false every send is a no-op that logs (used by CI/collections).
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
      const knownTopics = ['prescription.issued', 'audit.event'];
      if (!knownTopics.includes(message.topic)) {
        throw new Error(`unknown topic: ${message.topic}`);
      }
      if (!connectPromise) {
        connectPromise = producer.connect();
      }
      await connectPromise;
      if (message.topic === 'prescription.issued') {
        return producer.send({ topic: 'prescription.issued', messages: message.messages });
      }
      return producer.send({ topic: 'audit.event', messages: message.messages });
    },
  };
}

module.exports = { createProducer };
