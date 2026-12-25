# ADR-0074: Drafts of an agent wait under approvals

- Status: Accepted
- Date: 2026-12-26
- Decided by: project owner

## Context

An agent books in two calls. The first (`receipt.book`,
`bank_transaction.match`, `invoice.record_payment`, …) has the risk `draft`:
it runs at once and leaves a draft entry. The second, `journal.post`, has the
risk `book`: only this call makes a card under "Freigaben".

The owner's agent matched receipts and stopped after the first call. The
owner expected the bookings under "Freigaben" and found nothing there. Nor
could the receipt list show them: a receipt with a draft stands under
"Bereit" and looks like one without.

For the person both cases are the same: an agent has prepared something and
they have to decide. Whether they hear of it must not hang on a second call,
which an agent may forget or, without the scope `ledger:post`, cannot make.

## Decision

1. **"Freigaben" shows every open draft entry an agent made**, whether the
   agent asked for the posting or not. A draft without a request is read from
   the ledger each time; nothing is stored for it before the decision, so it
   cannot go stale.
2. **One card per entry.** When a `journal.post` waits for the entry, that
   request is the card, with the agent's reason. A draft card says that the
   agent did not ask.
3. **Approving a draft card posts the entry as the person**, not as the
   agent: the agent never asked and may lack the scope. The person needs
   `ledger:post`. Approving a request stays as it is (ADR-0012).
4. **Declining discards the draft**, also when the agent had asked for the
   posting. Otherwise the declined entry would come back as a draft card. The
   bank link goes with it and the receipt is ready again. A draft that a
   person made stays when an agent's request to post it is declined.
5. **The decision is recorded** like that of a request, with the note, in
   `pending_action`; `origin` (`request` or `draft`) says which it was. So it
   stands under "Entschieden" and the agent reads it with `approval.status`.
6. **Whose drafts.** A person sees the drafts of the grants they gave, as with
   requests; a revoked grant does not hide its drafts. The entry stores the
   type of its maker and the grant.
7. **A decision made elsewhere closes the request.** When a person posts or
   discards an entry on another page, a waiting `journal.post` for it becomes
   approved or rejected.
8. **The receipt list gets the tab "Entwurf"** between "Bereit" and
   "Gebucht": ready receipts with a draft entry, whoever made it. "Bereit"
   holds those still to be booked. In "Alle" the row says "Entwurf". The
   overview counts a receipt with a draft no longer as "to book".

A person's own drafts are not under "Freigaben": they have the tab, the
journal and the bank's "Vorbereitet (Entwurf)".

## Consequences

- An agent that asks right after drafting shows a draft card for a moment,
  then the request takes its place. A decision on the draft card after the
  request has arrived is refused and the page reads the list again.
- The guides still tell the agent to call `journal.post`: only then does the
  card hold a reason.
- After a declined posting the agent has to book anew, not discard first.
- Migration 0121. Drafts that exist are assigned to a grant through the
  client id, if all grants of that client come from one person; others keep
  no grant and stay visible in the journal and the tab only.

## Alternatives considered

- **Only a filter in the receipt list:** the person must know to look, and
  drafts without a receipt stay hidden.
- **A stricter guide:** it names the second call already; not a guarantee.
- **Risk `book` for matching** (as docs/AI.md planned): no finished entry to
  check before the decision, and two approvals per booking.
- **Queue a `journal.post` with every draft:** a stored request goes stale
  when the draft is posted or discarded, and speaks for an agent that did not
  ask.

## Not part of this

Drafts of invoices and estimates made by an agent; approving several at once
(the owner's decision of 2026-12-25).

## As built (2026-12-26)

- `packages/server/src/agent-drafts.ts` lists the drafts beside the requests
  (`GET /api/pending-actions`) and decides them
  (`POST /api/agent-drafts/<entry>/approve|decline`). The command layer knows
  no journal: a command says what declining it also runs (`onDecline`) and
  which waiting request a person closes by running it (`closesRequest`).
- `journal_entry` stores `created_by_actor_type` and `created_by_grant_id`,
  set by the database and frozen with the maker's id.
- `receipt.list` takes `bookingDraft`; the tab's address is
  `status=drafted`. The status of the receipt itself stays `ready`.
- The page of a receipt with a draft says "Entwurf", and the document search
  of the bank page no longer offers such a receipt.

Limits: an agent that sends `journal.post` twice for one entry has two
requests, and approving one leaves the other, which can only be declined; an
agent that discards its own draft leaves its request in the same way;
declining a posting of an agent's draft needs `ledger:write` of the person;
the overview counts a draft of an agent under "Buchungsentwürfe im Journal"
and under the approvals; the checklist of the year close still counts a
receipt with a draft as ready.
