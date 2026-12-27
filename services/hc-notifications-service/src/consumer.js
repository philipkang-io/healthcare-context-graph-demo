'use strict';

const { Kafka } = require('kafkajs');

const SERVICE_NAME = 'hc-notifications-service';

/**
 * Build the topic handlers. Every handler looks up the patient summary via
 * hc-patients-service and stores a notification for the patient.
 *
 * @param {object} deps
 * @param {object} deps.patientsClient injected patients HTTP client
 * @param {Map}    deps.store          in-memory notification store (notification_id -> notification)
 * @param {object} [deps.counters]     id counter bucket shared with the HTTP app
 */
function createHandlers(deps) {
  const { patientsClient, store } = deps;
  const counters = deps.counters || { notification: 0 };

  async function storeNotification(patientId, topic, subject) {
    const summaryResponse = await patientsClient.getPatientSummary(patientId);
    const summary = (summaryResponse && summaryResponse.data) || {};
    counters.notification += 1;
    const notification = {
      notification_id: `ntf-${counters.notification}`,
      patient_id: patientId,
      // Fall back safely when the summary lacks channel/phone.
      channel: typeof summary.preferred_channel === 'string' && summary.preferred_channel
        ? summary.preferred_channel
        : 'portal',
      subject,
      topic,
    };
    notification.to_phone = typeof summary.phone === 'string' ? summary.phone : '';
    store.set(notification.notification_id, notification);
    return notification;
  }

  function parseMessage(message) {
    const envelope = JSON.parse(message.value.toString());
    return (envelope && envelope.data) || {};
  }

  function handle(topic, subjectOf) {
    return async ({ message }) => {
      try {
        const data = parseMessage(message);
        await storeNotification(data.patient_id, topic, subjectOf(data));
      } catch (err) {
        // Malformed event (or failed summary lookup): log and skip, never throw.
        console.error(`[${SERVICE_NAME}] skipping malformed ${topic} event: ${err.message}`);
      }
    };
  }

  return {
    'appointment.booked': handle('appointment.booked', (data) => `Appointment booked: ${data.appointment_id}`),
    'lab.result.available': handle('lab.result.available', (data) => `Lab result available: ${data.order_id}`),
    'invoice.issued': handle('invoice.issued', (data) => `Invoice issued: ${data.invoice_id}`),
    'invoice.approved': handle('invoice.approved', (data) => `Invoice approved: ${data.invoice_id}`),
    'invoice.denied': handle('invoice.denied', (data) => `Invoice denied: ${data.invoice_id}`),
    'prescription.issued': handle('prescription.issued', (data) => `Prescription issued: ${data.prescription_id}`),
  };
}

/**
 * Start the Kafka consumer for the topics this service consumes.
 * Returns null when KAFKA_ENABLED=false (consumers must not start).
 */
async function startConsumer(deps, options = {}) {
  const kafkaEnabled = options.kafkaEnabled !== undefined
    ? options.kafkaEnabled
    : process.env.KAFKA_ENABLED !== 'false';

  if (!kafkaEnabled) {
    console.log(`[${SERVICE_NAME}] KAFKA_ENABLED=false, consumer not started`);
    return null;
  }

  const handlers = deps.handlers || createHandlers(deps);

  const kafka = new Kafka({
    clientId: SERVICE_NAME,
    brokers: (process.env.KAFKA_BROKERS || 'localhost:9092').split(','),
  });
  const consumer = kafka.consumer({ groupId: SERVICE_NAME });

  await consumer.connect();
  await consumer.subscribe({ topic: 'appointment.booked' });
  await consumer.subscribe({ topic: 'lab.result.available' });
  await consumer.subscribe({ topic: 'invoice.issued' });
  await consumer.subscribe({ topic: 'prescription.issued' });
  await consumer.subscribe({ topic: 'invoice.approved' });
  await consumer.subscribe({ topic: 'invoice.denied' });

  await consumer.run({
    async eachMessage({ topic, partition, message }) {
      const handler = handlers[topic];
      if (handler) {
        await handler({ topic, partition, message });
      }
    },
  });

  return consumer;
}

module.exports = { createHandlers, startConsumer };
