/**
 * Stand-in for hc-notifications-service, confirmations route only (hand-written).
 * Set the environment variable outage=true to answer 500 on every confirmation.
 */
const http = require('http');
const PORT = process.env.PORT || 4507;

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url || '', 'http://localhost').pathname;

  if (req.method !== 'POST' || pathname !== '/api/v2/notifications/confirmations') {
    return send(res, 501, { error: 'not_mocked', message: 'This mock only models confirmations' });
  }
  if (String(pm.environment.get('outage')) === 'true') {
    return send(res, 500, { error: 'internal_error', message: 'internal error' });
  }
  const { patient_id, channel, phone } = req.body || {};
  if (!patient_id || !['sms', 'voice', 'portal'].includes(channel) || !phone) {
    return send(res, 400, { error: 'validation_error', message: 'patient_id, channel and phone are required' });
  }
  return send(res, 201, {
    notification_id: 'ntf-1',
    patient_id,
    channel,
    subject: 'Your contact details were updated',
    to_phone: phone,
  });
});

server.listen(PORT);
