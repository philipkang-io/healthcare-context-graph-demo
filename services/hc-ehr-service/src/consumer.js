const { Kafka } = require('kafkajs');

const SERVICE_NAME = 'hc-ehr-service';

// Accepts both payload shapes: contact_methods[] (new) or contact (current).
function preferredChannel(patient) {
  if (Array.isArray(patient.contact_methods)) {
    const preferred = patient.contact_methods.find((method) => method && method.preferred);
    if (!preferred) {
      return null;
    }
    return preferred.type === 'phone' ? 'voice' : preferred.type;
  }
  return patient.contact ? patient.contact.preferred_channel : null;
}

function toCachedDemographics(patient) {
  const patientId = patient && (patient.id || patient.patient_id);
  if (!patientId) {
    return null;
  }
  return {
    patient_id: patientId,
    display_name: `${patient.first_name} ${patient.last_name}`,
    status: patient.status,
    preferred_channel: preferredChannel(patient),
    updated_at: patient.updated_at || null,
  };
}

// Message handler for patient.created / patient.updated events; maintains the
// local demographics cache. Accepts the raw kafkajs message (JSON string value).
function createPatientEventHandler(demographicsCache) {
  return async function handlePatientEvent(message) {
    let value = message && message.value;
    if (Buffer.isBuffer(value)) {
      value = value.toString('utf8');
    }
    if (typeof value === 'string') {
      value = JSON.parse(value);
    }
    const patient = value && value.data ? value.data : value;
    const cached = toCachedDemographics(patient);
    if (cached) {
      demographicsCache.set(cached.patient_id, cached);
    }
  };
}

async function startConsumer({ enabled = true, demographicsCache = new Map() } = {}) {
  if (!enabled) {
    console.log(`[${SERVICE_NAME}] kafka disabled; consumer not started`);
    return null;
  }
  const kafka = new Kafka({
    clientId: SERVICE_NAME,
    brokers: (process.env.KAFKA_BROKERS || 'localhost:9092').split(','),
  });
  const consumer = kafka.consumer({ groupId: SERVICE_NAME });
  await consumer.connect();
  await consumer.subscribe({ topic: 'patient.created' });
  await consumer.subscribe({ topic: 'patient.updated' });
  const handlePatientEvent = createPatientEventHandler(demographicsCache);
  await consumer.run({
    eachMessage: async ({ message }) => {
      try {
        await handlePatientEvent(message);
      } catch (err) {
        console.error(`[${SERVICE_NAME}] failed to handle patient event`, err);
      }
    },
  });
  return consumer;
}

module.exports = { createPatientEventHandler, startConsumer };
