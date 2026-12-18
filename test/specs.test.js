'use strict';
// Root-level contract guard: every service's OpenAPI spec must parse and match
// the service name / port / health route declared in docs/ARCHITECTURE.md.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');

const SERVICES = {
  'hc-patients-service': 3001,
  'hc-appointments-service': 3002,
  'hc-ehr-service': 3003,
  'hc-lab-orders-service': 3004,
  'hc-pharmacy-service': 3005,
  'hc-billing-service': 3006,
  'hc-notifications-service': 3007,
  'hc-analytics-service': 3008,
};

for (const [name, port] of Object.entries(SERVICES)) {
  test(`${name}: openapi.yaml parses and matches contract`, () => {
    const file = path.join(__dirname, '..', 'services', name, 'openapi.yaml');
    const spec = YAML.parse(fs.readFileSync(file, 'utf8'));
    assert.match(spec.openapi, /^3\./);
    assert.strictEqual(spec.servers[0].url, `http://${name}:${port}`);
    assert.ok(spec.paths['/health'], 'declares /health');
    const apiPaths = Object.keys(spec.paths).filter((p) => p !== '/health');
    assert.ok(apiPaths.length > 0);
    for (const p of apiPaths) assert.ok(p.startsWith('/api/v2/'), `${p} uses /api/v2 prefix`);
  });
}
