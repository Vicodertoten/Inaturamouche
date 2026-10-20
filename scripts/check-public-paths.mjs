#!/usr/bin/env node

// Read-only deployment smoke check. Do not log response bodies or sensitive data.
const base = new URL(process.argv[2] || 'https://inaturaquizz.com');
if (!['https:', 'http:'].includes(base.protocol)) throw new Error('Expected an HTTP(S) site URL');

const checks = [
  ...['/.env', '/.env.local', '/.env.bak', '/.env.development', '/.env.production',
    '/.git/config', '/.git/HEAD', '/.git/index', '/server/.env', '/wp-login.php',
    '/wp-admin/', '/config.php', '/phpinfo.php', '/api/config',
    '/vendor/phpunit/phpunit/src/Util/PHP/eval-stdin.php', '/does-not-exist']
    .map((route) => ({ route, expected: [403, 404], app: false })),
  ...['/', '/play', '/play/', '/collection', '/guide', '/profile', '/about', '/legal',
    '/challenge/test-token', '/collection/share/test-token', '/results/share/test-token', '/pack/import/test-token']
    .map((route) => ({ route, expected: [200], app: true })),
];

let failures = 0;
for (const { route, expected, app } of checks) {
  try {
    const response = await fetch(new URL(route, base), {
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
      headers: { 'User-Agent': 'iNaturaQuizz-routing-check/1.0' },
    });
    const body = await response.text();
    const hasApp = /id=["']root["']/.test(body);
    const finalRoute = new URL(response.url).pathname;
    const keepsRoute = !app || finalRoute === route || finalRoute === route.replace(/\/$/, '');
    const passed = expected.includes(response.status) && hasApp === app && keepsRoute;
    if (!passed) failures += 1;
    console.log(`${passed ? 'PASS' : 'FAIL'} ${route} HTTP ${response.status} app=${hasApp} final=${finalRoute}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${route} ${error.name}`);
  }
}
console.log(`${checks.length - failures}/${checks.length} checks passed on ${base.origin}`);
process.exitCode = failures ? 1 : 0;
