import { readFileSync } from 'node:fs';

// Share the hosting allowlist with Workbox so installed PWAs also return real 404s.
const redirects = readFileSync(new URL('../public/_redirects', import.meta.url), 'utf8');
export const spaPaths = ['/', ...redirects.split('\n')
  .map((line) => line.trim().split(/\s+/))
  .filter(([, target, status]) => target === '/' && status === '200')
  .map(([source]) => source)];

export const spaNavigationAllowlist = spaPaths.map((route) => {
  const pattern = route.split('/').map((segment) => segment.startsWith(':')
    ? '[^/]+'
    : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/');
  // Workbox tests pathname + search, so legitimate deep links may have query params.
  return new RegExp(`^${pattern}${route === '/' ? '' : '/?'}(?:\\?.*)?$`);
});
