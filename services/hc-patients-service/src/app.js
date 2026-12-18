const express = require('express');

const SERVICE_NAME = 'hc-patients-service';

const ALLOWED_PATCH_FIELDS = new Set(['first_name', 'last_name', 'contact_methods', 'status']);
const PATIENT_STATUSES = new Set(['active', 'inactive']);
const CONTACT_METHOD_TYPES = new Set(['phone', 'sms', 'portal']);
const DEFAULT_CONTACT_METHODS = Object.freeze([Object.freeze({ type: 'portal', value: 'portal', preferred: true })]);
const DEFAULT_PHONE = '555-0100';
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const DATE_OF_BIRTH_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function seedPatients() {
  return new Map([
    ['pat-1001', {
      id: 'pat-1001',
      first_name: 'Ada',
      last_name: 'Example',
      date_of_birth: '1980-01-01',
      status: 'active',
      contact_methods: [
        { type: 'phone', value: '555-0101', preferred: false },
        { type: 'sms', value: '555-0101', preferred: true },
      ],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }],
    ['pat-1002', {
      id: 'pat-1002',
      first_name: 'Ben',
      last_name: 'Sample',
      date_of_birth: '1985-06-15',
      status: 'active',
      contact_methods: [{ type: 'phone', value: '555-0102', preferred: true }],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }],
    ['pat-1003', {
      id: 'pat-1003',
      first_name: 'Cleo',
      last_name: 'Demo',
      date_of_birth: '1992-11-30',
      status: 'inactive',
      contact_methods: [{ type: 'portal', value: 'portal', preferred: true }],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }],
  ]);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function validationError(res, message) {
  return res.status(400).json({ error: 'validation_error', message });
}

// Copies only type/value/preferred into fresh plain objects; when the
// contact_methods array is omitted entirely the default keeps summary.phone
// and summary.preferred_channel never null.
function sanitizeContactMethods(contactMethods) {
  if (contactMethods === undefined) {
    return DEFAULT_CONTACT_METHODS.map((method) => ({ ...method }));
  }
  if (!Array.isArray(contactMethods) || contactMethods.length === 0) {
    return null;
  }
  const sanitized = [];
  for (const method of contactMethods) {
    if (!isPlainObject(method)
        || !CONTACT_METHOD_TYPES.has(method.type)
        || !isNonEmptyString(method.value)
        || typeof method.preferred !== 'boolean') {
      return null;
    }
    sanitized.push({ type: method.type, value: method.value, preferred: method.preferred });
  }
  return sanitized;
}

// The /summary response keeps its legacy shape: preferred_channel is the type
// of the preferred method (a preferred phone means voice) and phone is the
// value of the first phone/sms method, falling back to the default phone.
function deriveSummaryContact(patient) {
  const methods = Array.isArray(patient.contact_methods) ? patient.contact_methods : [];
  const preferred = methods.find((method) => method.preferred === true);
  const phoneMethod = methods.find((method) => method.type === 'phone' || method.type === 'sms');
  return {
    preferred_channel: preferred ? (preferred.type === 'phone' ? 'voice' : preferred.type) : 'portal',
    phone: phoneMethod ? phoneMethod.value : DEFAULT_PHONE,
  };
}

function createApp({ publisher } = {}) {
  const app = express();
  app.use(express.json({ limit: '32kb' }));

  const patients = seedPatients();
  let sequence = 1004;
  const publish = publisher || { publish: async () => {} };

  const publishAudit = (action, resourceId) => publish.publish('audit.event', resourceId, {
    actor: SERVICE_NAME,
    action,
    resource_type: 'patient',
    resource_id: resourceId,
  });

  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok', service: SERVICE_NAME });
  });

  app.post('/api/v2/patients', async (req, res) => {
    if (!isPlainObject(req.body)) {
      return validationError(res, 'request body must be a JSON object');
    }
    const { first_name, last_name, date_of_birth, contact_methods } = req.body;
    if (!isNonEmptyString(first_name) || !isNonEmptyString(last_name)) {
      return validationError(res, 'first_name and last_name are required non-empty strings');
    }
    if (!isNonEmptyString(date_of_birth) || !DATE_OF_BIRTH_PATTERN.test(date_of_birth)) {
      return validationError(res, 'date_of_birth is required in YYYY-MM-DD format');
    }
    const sanitizedContactMethods = sanitizeContactMethods(contact_methods);
    if (sanitizedContactMethods === null) {
      return validationError(res, "contact_methods must be an array of {type: 'phone'|'sms'|'portal', value: string, preferred: boolean}");
    }
    const now = new Date().toISOString();
    const patient = {
      id: `pat-${sequence++}`,
      first_name,
      last_name,
      date_of_birth,
      status: 'active',
      contact_methods: sanitizedContactMethods,
      created_at: now,
      updated_at: now,
    };
    patients.set(patient.id, patient);
    await publish.publish('patient.created', patient.id, patient);
    await publishAudit('patient.created', patient.id);
    return res.status(201).json(patient);
  });

  // Declared before /:patient_id so "search" is not treated as an id.
  app.get('/api/v2/patients/search', (req, res) => {
    const q = req.query.q;
    if (!isNonEmptyString(q)) {
      return res.status(400).json({ error: 'missing_query', message: 'query parameter q is required' });
    }
    const needle = q.trim().toLowerCase();
    const results = [...patients.values()].filter((p) =>
      p.first_name.toLowerCase().includes(needle) || p.last_name.toLowerCase().includes(needle));
    return res.status(200).json({ results, total: results.length });
  });

  app.get('/api/v2/patients/:patient_id', (req, res) => {
    if (!isValidId(req.params.patient_id)) {
      return validationError(res, 'patient_id must match ^[A-Za-z0-9_-]+$');
    }
    const patient = patients.get(req.params.patient_id);
    if (!patient) {
      return res.status(404).json({ error: 'patient_not_found', message: `patient ${req.params.patient_id} not found` });
    }
    return res.status(200).json(patient);
  });

  app.patch('/api/v2/patients/:patient_id', async (req, res) => {
    if (!isValidId(req.params.patient_id)) {
      return validationError(res, 'patient_id must match ^[A-Za-z0-9_-]+$');
    }
    const patient = patients.get(req.params.patient_id);
    if (!patient) {
      return res.status(404).json({ error: 'patient_not_found', message: `patient ${req.params.patient_id} not found` });
    }
    if (!isPlainObject(req.body) || Object.keys(req.body).length === 0) {
      return validationError(res, 'request body must be a JSON object with at least one field');
    }
    const body = req.body;
    // Field allow-list is checked before any value validation.
    const unknown = Object.keys(body).filter((key) => !ALLOWED_PATCH_FIELDS.has(key));
    if (unknown.length > 0) {
      return res.status(400).json({
        error: 'invalid_field',
        message: `cannot update field(s): ${unknown.join(', ')}`,
      });
    }
    if (body.first_name !== undefined && !isNonEmptyString(body.first_name)) {
      return validationError(res, 'first_name must be a non-empty string');
    }
    if (body.last_name !== undefined && !isNonEmptyString(body.last_name)) {
      return validationError(res, 'last_name must be a non-empty string');
    }
    if (body.status !== undefined && !PATIENT_STATUSES.has(body.status)) {
      return validationError(res, 'status must be one of active|inactive');
    }
    let sanitizedContactMethods;
    if (body.contact_methods !== undefined) {
      sanitizedContactMethods = sanitizeContactMethods(body.contact_methods);
      if (sanitizedContactMethods === null) {
        return validationError(res, "contact_methods must be an array of {type: 'phone'|'sms'|'portal', value: string, preferred: boolean}");
      }
    }
    for (const key of Object.keys(body)) {
      patient[key] = key === 'contact_methods' ? sanitizedContactMethods : body[key];
    }
    patient.updated_at = new Date().toISOString();
    await publish.publish('patient.updated', patient.id, patient);
    await publishAudit('patient.updated', patient.id);
    return res.status(200).json(patient);
  });

  app.get('/api/v2/patients/:patient_id/summary', (req, res) => {
    if (!isValidId(req.params.patient_id)) {
      return validationError(res, 'patient_id must match ^[A-Za-z0-9_-]+$');
    }
    const patient = patients.get(req.params.patient_id);
    if (!patient) {
      return res.status(404).json({ error: 'patient_not_found', message: `patient ${req.params.patient_id} not found` });
    }
    const contact = deriveSummaryContact(patient);
    return res.status(200).json({
      patient_id: patient.id,
      display_name: `${patient.first_name} ${patient.last_name}`,
      status: patient.status,
      preferred_channel: contact.preferred_channel,
      phone: contact.phone,
    });
  });

  // Terminal error middleware: body-parse failures and unexpected errors keep
  // the {error,message} envelope and never leak err.stack/err.message.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'invalid_json', message: 'request body is not valid JSON' });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'payload_too_large', message: 'request body exceeds the 32kb limit' });
    }
    return res.status(500).json({ error: 'internal_error', message: 'internal error' });
  });

  return app;
}

module.exports = { createApp };
