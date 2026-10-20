import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spaPaths, spaNavigationAllowlist } from '../client/config/spa-routes.mjs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const matchesSpa = (route) => spaNavigationAllowlist.some((pattern) => pattern.test(route));

test('every React route keeps its direct link, trailing slash, and query string', () => {
  const app = read('../client/src/App.jsx');
  const routes = ['/', ...Array.from(app.matchAll(/<Route\s+path="([^"]+)"/g), ([, route]) => `/${route}`)
    .filter((route) => route !== '/*')];
  for (const route of routes) {
    assert.ok(spaPaths.includes(route), `Missing hosting rule for ${route}`);
    const sample = route.replace(':token', 'shared-token_123');
    assert.ok(matchesSpa(sample), sample);
    assert.ok(matchesSpa(`${sample}?utm_source=test`), `${sample} with query`);
    if (sample !== '/') assert.ok(matchesSpa(`${sample}/`), `${sample} with trailing slash`);
  }
});

test('sensitive and unknown paths never enter the SPA or offline fallback', () => {
  const probes = [
    '/.env', '/.env.local', '/.env.bak', '/.env.development', '/.env.production',
    '/.git/config', '/.git/HEAD', '/.git/index', '/server/.env', '/config.php',
    '/phpinfo.php', '/wp-login.php', '/wp-admin/', '/api/config', '/api/health',
    '/vendor/phpunit/phpunit/src/Util/PHP/eval-stdin.php',
    '/does-not-exist', '/assets/missing.js', '/play/.env', '/collection/not-a-route',
    '/challenge/token/extra', '/play.php', '/%2eenv',
  ];
  for (const route of probes) {
    assert.equal(matchesSpa(route), false, route);
    assert.equal(matchesSpa(`${route}?scan=1`), false, `${route} with query`);
  }
  assert.ok(!read('../client/public/_redirects').split('\n').some((line) => line.trim().startsWith('/*')));
  assert.doesNotMatch(read('../netlify.toml'), /from\s*=\s*"\/\*"/);
  const page = read('../client/public/404.html');
  assert.match(page, /noindex/);
  assert.doesNotMatch(page, /<script|id="root"|cloudflareinsights/i);
});
