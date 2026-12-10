# Notify

One event, delivered to every matching subscriber, once. With signatures, retries and a delivery log.

**Live demo:** https://notify-web-zeta.vercel.app/

## What it does

- Subscribers register an endpoint and the event types they want.
- Publishing an event fans it out to every matching subscriber.
- Each delivery is signed, retried with backoff on failure, and logged with its status.
- The console shows the subscriber list, the event stream and each delivery attempt.

## Stack

- Vanilla HTML, CSS and JavaScript. No framework, no build step, no dependencies.
- Self-hosted fonts in `assets/`.
- The demo API is a separate deployment; this repo is the console that talks to it.

## Run it locally

```bash
git clone <this repo>
cd notify
python3 -m http.server 8080     # or any static server
# open http://localhost:8080
```

The console points at the deployed demo API by default; change the API base at the top of `app.js` to use another.

## Screens

- **Subscribers**: endpoints, their event filters and their health.
- **Publish**: send an event and watch it fan out.
- **Deliveries**: every attempt with status, timing and the signature header.
- **Log**: the raw event stream.

## Architecture

`index.html` is the shell, `style.css` the design, `app.js` the screens and API calls. Fan-out is server-side: one published event becomes one delivery row per matching subscriber, each with its own retry schedule, so a subscriber that is down never blocks another. Every request carries an HMAC signature over the body, which a subscriber can verify before acting on it.

## Tests and verification

Verified by hand against the API: publish once and count the deliveries (one per matching subscriber), force a subscriber failure and watch the retry schedule with increasing delays, and check the signature on a delivery matches an HMAC of its body.

## Notes

- The demo is seeded and nothing is sent outside the demo subscribers.
