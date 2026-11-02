// Self-hosted install: no analytics. Upstream sent UI events to the upstream
// author's Google Analytics and a cloud function; Plausible is injected by
// Caddy on this deployment instead. Keep this a no-op when merging upstream.
export function trackEvent() {}
