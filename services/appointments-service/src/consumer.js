'use strict';
const { Kafka } = require('kafkajs');

const kafka = new Kafka({
  clientId: 'appointments-service',
  brokers: (process.env.KAFKA_BROKERS || 'kafka:9092').split(','),
});

const consumer = kafka.consumer({ groupId: 'appointments-service' });

async function start(onPatientCreated) {
  await consumer.connect();
  await consumer.subscribe({ topic: 'patient.created', fromBeginning: false });
  await consumer.run({
    eachMessage: async ({ message }) => onPatientCreated(JSON.parse(message.value.toString())),
  });
}

module.exports = { start };
