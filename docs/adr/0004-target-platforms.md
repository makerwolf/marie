# ADR-0004: Target platforms: browser and PWA in the MVP, native apps after

- Status: Accepted
- Date: 2026-11-24, revised 2026-11-25
- Decided by: project owner
- Changed by: [ADR-0078](0078-app-for-ios-scans-receipts-first.md) (2026-12-29): the app for iOS exists; it starts with scanning and
  shows the rest as the web app, and native areas are to follow

## Context

On 2026-11-24 the owner selected desktop browser, mobile PWA and native
mobile apps for the MVP. Native apps for two operating systems are the
largest single cost driver in that list (two store processes, signing,
review, releases), and the first user's daily bookkeeping happens at a desk.
On 2026-11-25 the owner moved the native apps out of the MVP.

## Decision

1. **Desktop browser** is the primary workspace: full functionality,
   keyboard-first.
2. **Mobile PWA** is the same web application, responsive and installable.
   In the MVP it is the only mobile client, including receipt capture
   through the browser camera.
3. **Native apps (iOS and Android)** come after the MVP. Their first version
   is a capture companion (document scanner with edge detection and offline
   queue, share-to-MARIE, receipt inbox, approvals, push notifications), not
   a second full client.

## Consequences

- One web codebase serves desktop and mobile in the MVP.
- Capture quality in the MVP depends on the browser camera: no edge
  detection or offline queue unless built in the PWA. The PWA capture flow
  therefore gets explicit attention (multi-page capture, retry on poor
  connection).
- Approvals of pending agent actions reach the user by e-mail or web push in
  the MVP.
- The API and the command layer are designed so that a native client can be
  added without server changes.
- App-store accounts, publisher identity and push relay for self-hosted
  servers are not needed for the MVP.

## Alternatives considered

- **Native capture companion in the MVP:** better scanning, more effort and
  store processes before the product is proven.
- **Full native clients from the start:** best mobile experience, roughly a
  second product to build and maintain.
