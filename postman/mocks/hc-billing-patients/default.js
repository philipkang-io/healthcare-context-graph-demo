/**
 * Stand-in for hc-patients-service, the one route hc-billing-service calls (hand-written).
 * Set the environment variable outage=true to answer 500.
 */
const http = require('http');
const PORT = process.env.PORT || 4508;

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const RECORDS = {
  'pat-1001': { patient_id: 'pat-1001', display_name: 'Ada Example', status: 'active', preferred_channel: 'sms', phone: '555-0101' },
};

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url || '', 'http://localhost').pathname;
  const match = req.method === 'GET' && pathname.match(/^\/api\/v2\/patients\/([A-Za-z0-9_-]+)\/summary$/);

  if (!match) {
    return send(res, 501, { error: 'not_mocked', message: 'This mock only models the route billing calls' });
  }
  if (String(pm.environment.get('outage')) === 'true') {
    return send(res, 500, { error: 'internal_error', message: 'internal error' });
  }
  if (!Object.hasOwn(RECORDS, match[1])) {
    return send(res, 404, { error: 'patient_not_found', message: `${match[1]} not found` });
  }
  return send(res, 200, RECORDS[match[1]]);
});

server.listen(PORT);
