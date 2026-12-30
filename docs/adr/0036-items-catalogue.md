# ADR-0036: An items catalogue as a template for document lines

- Status: Accepted (built 2026-12-06; not tried with a real export)
- Date: 2026-12-06
- Decided by: project owner (2026-12-06, four questions on scope, import,
  stock and price kind)

Closes the open point "An items catalogue" of ROADMAP section I.

## Context

- An invoice or estimate line is typed in full every time: description,
  quantity, unit, unit price, optional discount, account and tax code.
- In the owner's sevdesk export almost every invoice position (about 95 %)
  and most order positions (about 90 %) point to a part (sevdesk's
  article). The price was changed on the document in about 70 % of those
  positions; the name was kept in about 83 %; almost every position has a
  text of its own. So the catalogue is a starting point, not a price list
  that binds.
- sevdesk parts carry a number, name, text, unit, net and gross price,
  tax rate, status, category, purchase price, stock and price fields for
  partners and customers. Some have stock keeping turned on; the purchase
  price, the partner and customer prices and the image are unused.

## Decision

1. **An item is a template, not a binding price.** Choosing an item in the
   invoice or estimate editor copies its values into the line. Every
   copied value stays editable in the line. A later change of the item
   changes no draft and no issued document.
2. **Fields of an item** (per organization): number (optional text, unique
   within the organization when set), name, description (optional, longer
   text), unit (the line's `UNITS`; more units and own names since
   [ADR-0079](0079-calculator-from-a-told-project-to-an-estimate-draft.md)), net unit price in minor units of the
   base currency, optional income account, optional preferred tax code,
   active or archived, a version for optimistic checks.
3. **The price is kept net.** In a document with `priceMode` `gross` the
   editor shows the gross price computed with the rate of the line's tax
   code, rounded to the cent. Gross prices per item are not stored.
4. **Tax code.** The line's tax code is still decided by the resolver for
   the customer and date. The item's preferred code is used only when the
   resolver offers it for that line; otherwise the resolver's default wins
   (an EU business customer gets reverse charge whatever the item says).
5. **The line remembers its item.** `lineInput` gets an optional `itemId`;
   draft and issued lines store it (nullable, no foreign-key cascade). It
   is for finding documents of an item and for later evaluations; it never
   changes amounts. The description of the line is the item's name, and
   its description on the following lines when there is one. (Replaced
   by [ADR-0054](0054-name-and-formatted-description-of-a-line.md): a
   line has a name and a formatted description of its own.)
6. **Archive instead of delete.** An item that is used on any line is
   archived, not deleted; an unused item can be deleted. Archived items
   are not offered in the editor and can be restored.
7. **Commands and queries** (web and MCP, same catalogue):
   `item.create`, `item.update` (with `expectedVersion`), `item.archive`,
   `item.restore`, `item.delete` (unused only), `item.list` (search over
   number, name and description, accent-insensitive like the contact
   search; active by default), `item.get`. All of risk `draft` (the class
   contacts use); audit
   entries as for contacts.
8. **Import from sevdesk.** The import draft gets a step for items: each
   part becomes an item (number, name, text as description, unit through
   `undocumented_Unity.json` as for positions, net price, status 100 as
   active and anything else as archived). The import is idempotent by the
   source id like the other entities. Imported invoice and estimate
   positions that point to a part carry the `itemId` of its item. Stock,
   category, purchase price, partner and customer prices and image are
   not taken over; the import report counts parts with stock keeping so
   the person knows the stock is left behind.

## Not in this decision

- A printable price list, prices per customer or customer group, quantity
  prices.
- Stock keeping, purchase prices, item categories, images.
- Prices in a foreign currency (invoices in a foreign currency are not
  built yet).

## Slices

1. Server: migration (table `item`, `item_id` on document lines),
   repository for PostgreSQL and memory, commands and queries, `itemId`
   on `lineInput`, MCP catalogue, API client.
2. Web: a page "Artikel" (list, search, create, edit, archive) and the
   choice of an item in the line description of the invoice and estimate
   editors (keyboard first, like the contact combobox).
3. Import: the items step of the import draft and the link of imported
   positions.

## Consequences

- Lines keep everything they need without the item, so issued documents,
  the PDF and the e-invoice are unchanged.
- Agents can create invoices by item (`itemId` plus quantity) and still
  set their own price.

## As built

Slice 1 (server, 2026-12-06):

- Scopes `items:read` and `items:write`; the read-only accountant role
  gets `items:read`. Risk `draft` (there is no class `normal`).
- `item.update` requires `expectedVersion`; archive and restore raise the
  version. `item.get` returns `inUse`.
- `document_line.item_id` has a foreign key without cascade, so a used
  item cannot be deleted. `document_lines_json()` leaves the key out for a
  line without an item, so revisions issued before migration 0055 still
  equal their documents. Such an old revision, reopened and issued again,
  has no `itemId` on its lines.
- The preferred tax code is free text, checked only when a line uses it.
  It counts as offered when it is among the resolver's suggestions.
- A kept line (header change, duplicate, convert) may keep an item that
  was archived since; a new line with an archived item is refused
  (`item_archived`).

Slice 2 (web, 2026-12-06):

- Page "Artikel" at `/items` (navigation, records group, chord `g t`, shown
  with `items:read`), form at `/items/new` and `/items/$itemId`; the list
  shows active or archived items; delete only while no line uses the item, with a
  confirmation; a version conflict offers "Aktuelle Fassung laden".
- The description of a line finds items while typing (list under the field,
  arrows, Enter chooses only a shown option, Escape closes, Tab leaves). It
  copies description (name, then text), unit, price, account and `itemId`;
  the preferred tax code only when the resolver's suggestions hold it. The
  gross price uses the rate of the line's code; without a rate (no
  suggestion yet) a gross document keeps the price field as it is.
- Limits: the picker reads the first 200 active items; the screen filters
  archived ones client-side per page; no screenshot review of the list
  under the field in the narrow card layout; account and tax code are
  shown only with `ledger:read`.

Slice 3 (import, 2026-12-06):

- `parts.json` is a resource of the export reader (not essential). Every part
  becomes an item through the new command `item.import` (scope
  `import:write`, risk `irreversible` like `contact.import`; migration 0056
  lets an external reference point at an item, source kind `part`, the part
  number as source number). It is idempotent by source id; an item made
  before is never touched, a changed part row is only counted
  (`item_source_changed`). Items come before the invoices in `applyPlan`;
  `IMPORT_RUN_SCOPES` needed no change.
- Taken over: number, name, text as description, unit (through
  `undocumented_Unity.json`; unknown: `piece`, flagged), net price (`priceNet`,
  else `price`, none at all is 0) and the status (100 active, else archived).
  No tax code, no account. Left out with a reason: no name, a price that is
  unreadable or negative. A repeated number: the first part (by id) keeps it,
  the others come without (`item_number_duplicate`); a number that an item
  of MARIE holds already is dropped as well (`item_number_taken`).
- Invoice lines whose position has `part.id` carry the `itemId` of that item
  (`invoice.import_issued` takes an optional `itemId` per line; an archived
  item is allowed); the cancellation document copies the lines of its
  invoice and so the link. A line whose part was not imported comes without
  an item (`open_invoice_item_not_imported`). Estimates (orders) are
  imported since 2026-12-06 and link their lines to items the same way
  (`estimate_item_not_imported`).
- The report and the dry run count the items and the parts with
  `stockEnabled` (`planned.items`, `planned.partsWithStock`, `applied.items`);
  the report screen shows them next to the contacts (German and English).
- Limits: not tried with a real export; the unit of a part is looked up like
  that of a position (an unknown code falls back to `piece`); the tax rate,
  category, purchase price and image of a part are not taken over; an item
  keeps no link to the part after a later run (a changed price is not
  carried over).
