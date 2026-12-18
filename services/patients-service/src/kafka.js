'use strict';
const { Kafka } = require('kafkajs');

const TOPICS = Object.freeze({
  PATIENT_CREATED: 'patient.created',
});

const kafka = new Kafka({
  clientId: 'patients-service',
  brokers: (process.env.KAFKA_BROKERS || 'kafka:9092').split(','),
});

const producer = kafka.producer();

async function publishPatientCreated(patient) {
  await producer.send({
    topic: TOPICS.PATIENT_CREATED,
    messages: [{ key: patient.patient_id, value: JSON.stringify(patient) }],
  });
}

module.exports = { TOPICS, producer, publishPatientCreated };
