const { Kafka } = require('kafkajs');

const SERVICE_NAME = 'hc-appointments-service';

function createKafkaProducer({ enabled = true } = {}) {
  if (!enabled) {
    return {
      async publish(topic, key, value) {
        console.log(`[${SERVICE_NAME}] kafka disabled; skipping publish to ${topic}`);
      },
      async disconnect() {},
    };
  }
  const kafka = new Kafka({
    clientId: SERVICE_NAME,
    brokers: (process.env.KAFKA_BROKERS || 'localhost:9092').split(','),
  });
  const producer = kafka.producer();
  let connected = false;
  const wrap = (topic, key, value) => ({
    key,
    value: JSON.stringify({
      event_id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      event_type: topic,
      occurred_at: new Date().toISOString(),
      source: SERVICE_NAME,
      data: value,
    }),
  });
  return {
    async connect() {
      if (!connected) {
        await producer.connect();
        connected = true;
      }
    },
    // Each call site uses a string-literal topic (one call per topic).
    async publish(topic, key, value) {
      if (!connected) {
        await this.connect();
      }
      if (topic === 'appointment.booked') {
        await producer.send({ topic: 'appointment.booked', messages: [wrap(topic, key, value)] });
      } else if (topic === 'appointment.cancelled') {
        await producer.send({ topic: 'appointment.cancelled', messages: [wrap(topic, key, value)] });
      } else if (topic === 'audit.event') {
        await producer.send({ topic: 'audit.event', messages: [wrap(topic, key, value)] });
      } else {
        throw new Error(`unknown topic: ${topic}`);
      }
    },
    async disconnect() {
      if (connected) {
        await producer.disconnect();
        connected = false;
      }
    },
  };
}

module.exports = { createKafkaProducer };
