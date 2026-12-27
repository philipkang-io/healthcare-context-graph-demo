/**
 * Stand-in for hc-appointments-service, the one route hc-billing-service calls (hand-written).
 * Set the environment variable outage=true to answer 500.
 */
const http = require('http');
const PORT = process.env.PORT || 4509;

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const RECORDS = {
  'apt-2001': { appointment_id: 'apt-2001', patient_id: 'pat-1001', start_time: '2026-02-01T15:00:00Z', reason: 'Annual checkup', status: 'booked' },
};

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url || '', 'http://localhost').pathname;
  const match = req.method === 'GET' && pathname.match(/^\/api\/v2\/appointments\/([A-Za-z0-9_-]+)$/);

  if (!match) {
    return send(res, 501, { error: 'not_mocked', message: 'This mock only models the route billing calls' });
  }
  if (String(pm.environment.get('outage')) === 'true') {
    return send(res, 500, { error: 'internal_error', message: 'internal error' });
  }
  if (!Object.hasOwn(RECORDS, match[1])) {
    return send(res, 404, { error: 'appointment_not_found', message: `${match[1]} not found` });
  }
  return send(res, 200, RECORDS[match[1]]);
});

server.listen(PORT);
