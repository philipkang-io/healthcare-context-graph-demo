'use strict';

const { Kafka } = require('kafkajs');

const SERVICE_NAME = 'hc-lab-orders-service';

/**
 * Create the Kafka producer wrapper for this service.
 * When KAFKA_ENABLED=false every send is a no-op that logs (used by CI/collections).
 * Each producer.send call site uses a string-literal topic (one call per topic),
 * per the architecture contract.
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
      const knownTopics = ['lab.result.available', 'audit.event'];
      if (!knownTopics.includes(message.topic)) {
        throw new Error(`unknown topic: ${message.topic}`);
      }
      if (!connectPromise) {
        connectPromise = producer.connect();
      }
      await connectPromise;
      if (message.topic === 'lab.result.available') {
        return producer.send({ topic: 'lab.result.available', messages: message.messages });
      }
      return producer.send({ topic: 'audit.event', messages: message.messages });
    },
  };
}

module.exports = { createProducer };
