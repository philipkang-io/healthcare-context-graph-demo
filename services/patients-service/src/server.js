'use strict';
const { createApp } = require('./app');
const kafka = require('./kafka');

const patients = new Map([
  ['pat-1001', { patient_id: 'pat-1001', first_name: 'Ada', last_name: 'Example', date_of_birth: '1980-01-01' }],
]);
const store = {
  get: (id) => patients.get(id),
  create: (body) => {
    const patient = { patient_id: `pat-${1000 + patients.size + 1}`, ...body };
    patients.set(patient.patient_id, patient);
    return patient;
  },
};

const port = process.env.PORT || 3001;
kafka.producer.connect().then(() => {
  createApp({ store, publisher: kafka }).listen(port, () => console.log(`patients-service on ${port}`));
});
