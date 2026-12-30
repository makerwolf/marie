# ADR-0079: A calculator: a project told in words becomes a calculation, and the calculation an estimate draft

- Status: Proposed (2026-12-29), the open points decided by the owner on 2026-12-30. All slices are built: 0 (units), 1 (benchmark), 2 (the calculator on the server, through commands), 3 (the page in the web app, the warning for consumers) and 4 (telling a project in the app). A local model passes when it sees the items (second round), none does without them.
- Decided by: the owner wants it (2026-12-29: "einen KI-gestützten Kalkulator, dem ich ein Projekt ansagen kann, und er mit einem
  konfigurierten lokalen Modell oder einem Hetzner-Server dann automatisch ein Angebot kalkuliert und erstellt"). Everything
  below is a proposal, except the points under "Decided by the owner" (2026-12-30).
- Builds on: [ADR-0011](0011-one-command-layer-for-ui-and-mcp.md) (commands), [ADR-0036](0036-items-catalogue.md) (items),
  [ADR-0056](0056-extraction-set-up-in-the-web-app.md) and [ADR-0063](0063-a-second-provider-for-reading-receipts.md) (which model,
  where), [ADR-0078](0078-app-for-ios-scans-receipts-first.md) section 6 (the app)
- Changes: ADR-0078 section 6, point 3: a model proposes no price at all, instead of one that is marked

## Context

Writing an estimate means turning "sechs Türen abschleifen und lackieren, zwei Tage, Material kaufe ich" into lines with
quantities, units and prices. MARIE has the parts after that: items with prices, the estimate editor, tax and totals on the server.
What is missing is the step from the words to the lines.

What the code says today (read 2026-12-29):

- `estimate.draft.create` takes lines with name, description, quantity, unit, unit price and `itemId`. It **needs a contact**; a
  calculation is often made before there is one.
- An item has a net selling price and **no purchase price**. A line has a selling price only.
- The units are piece, hour, day, month, flat, km and set (more since slice 0). **There is no square metre, metre, litre or kilogram**, so a painter or a
  floor layer cannot calculate at all.
- The model setting belongs to the reading of receipts: one provider, one model that reads images. The **consent** for a public
  host says "Ich erlaube, dass MARIE die Belege meiner Firma an ihn sendet": it does not cover the text of a project.
- One model call at a time per server; the queue is in memory.
- A person who has connected an agent (Claude, say) can let it do this today with `item.list` and `estimate.draft.create`. The
  calculator is for those who have a model in MARIE and no agent, and for the phone.

## Decision proposed

**Everything runs on the server of MARIE**: the model call, the prices, the arithmetic, the storage. A phone or a browser sends text and shows the result.
Only turning speech into text happens on the device (section 10). The model itself runs where the setting points: a machine in the own network or a host such as Hetzner.

### 1. The model understands, MARIE calculates

| Who | Does |
|---|---|
| Model (called by the server) | Splits the project into lines, picks an item for each, says how a quantity comes about, what it assumed and what it has to ask |
| MARIE's code, on the server | Checks every one of these, takes prices from the items, multiplies, applies surcharges, adds up, finds the tax code |
| Person | Corrects, answers, enters missing prices, makes the draft, issues it |

A wrong price or sum in an estimate costs money, and a model is bad at both. So none of the two ever comes from it.

### 2. A calculation is a thing of its own

It is stored before there is an estimate: the text as told, the lines, assumptions, questions and answers, and how it was made
(provider, host, model, version of prompt and schema, tokens). It is a working paper and no part of the books. It can be changed,
calculated again and deleted, and it needs no contact. "Angebotsentwurf anlegen" makes an ordinary draft from it with
`estimate.draft.create`; from there on everything is as today. The calculation keeps a link to its draft; it does not
follow later changes of it, nor the draft those of the calculation.

The person chooses the form at that step:

- **Lines:** every line of the calculation becomes a line of the estimate.
- **Fixed price (Pauschale):** one line with the unit "flat" and the sum; its description lists the services without prices and without hours, so that
  it is clear what is included. Lines with different tax codes or income accounts cannot share one line: there is then one flat line for each such group,
  and the page says why.

### 3. What a line holds

- **Item:** the number of an entry in the list the model was given, or none. As with categories (ADR-0057) the model can only choose from
  the list and cannot invent an item.
- **Quantity as factors**, not as a result: "6 Türen × 1,5 h" arrives as 6 and 1.5 with a label each. The code multiplies.
- **Where each factor comes from:** *told*, with the words of the text it stands in, or *assumed*, with a reason. The code
  looks for these words in the text and for the number in them, as digits or as a word ("sechs"). What it does not find
  becomes *assumed*, whatever the model said. The page marks every assumed number.
- **Price:** typed by the person or said in the text, else from the item, else **missing** (changed 2026-12-30, decision 5). A missing price is an empty field and no draft can be made
  while there is one. MARIE offers to keep the line as a new item, so the next project finds its price.
- **Material that is bought:** the person may type the purchase price; the code adds the surcharge of section 4. Purchase price
  and surcharge stay in the calculation and never reach the estimate.

### 4. What a business sets once

"Kalkulationsgrundlagen", all optional and empty at first: a surcharge on bought material in percent; a reserve on working time in
percent; own rules in words ("Anfahrt ab 20 km verrechnen", "Kleinmengen mindestens 2 Stunden"). The two percentages are applied by code.
In the calculation both are shown apart. In the estimate the reserve is **part of the hours** (10 hours with 10 % become 11) and the surcharge part of the
price of the material; neither is named. The reserve applies to lines counted in time only, and the quantity is rounded before it is multiplied, so that the
printed line adds up. The rules go to the model with every project where section 6 allows it. Hourly rates are
items with the unit hour: no second place for prices.

### 5. Questions instead of guesses

When something is missing, the model asks at most five questions, each with the assumption it used in the meantime. The person answers
some, all or none and calculates again; or goes on, and the assumptions stand visibly. A line the person has changed
stays as it is in the next round. There is no chat: the text, the answers and the lines are the whole state.

### 6. What goes to the model: a checkbox for each kind of data

The person decides, not MARIE: whoever has a model whose data protection is in order may let it see more. The setting has one checkbox per kind of data:

| Kind of data | Without the tick |
|---|---|
| the text of the project and the answers | always goes, shown without a checkbox: without it there is no calculator |
| names and units of the items | the model leaves the item open; the code proposes one by the words, the person picks |
| descriptions of the items | the model chooses by the name alone |
| selling prices of the items | the usual case; nothing is lost for the sums |
| the own rules in words | the rules are not applied |
| surcharge and reserve | the usual case; the code applies them anyway |

- A tick for prices lets the model tell similar items apart by their order of size. It changes nothing in section 1: the price of a line still comes from the item or the person.
- **Starting values:** with a model on this machine or in the own network all are ticked. For a public host **none** is, and the page says next to each what is lost
  without it (in the spirit of [ADR-0007](0007-ai-provider-no-default.md): no choice is made for the person).
- The ticks belong to the host. Another host starts from the beginning. Only the owner, a person, can add one for a public host; an agent cannot. Removing one holds from the next call on, also for
  calculations that wait.
- Each calculation stores which kinds went to which host.
- Contacts, receipts, the bank and the books have no checkbox because the calculator does not use them. If a later slice needs another kind (earlier estimates as examples, say), it gets a checkbox of its own, not ticked.
- The text itself can name a person or an address; the page says so before sending to a public host.
- Up to 150 items go along; with more, the code picks those that share words with the text, and the page says that a selection was made.

### 7. Which model, and the consent

- A setting of its own beside the reading: off, or a model of the **same provider** the organization has set up (same address,
  same token). The model is chosen separately, because reading needs eyes and this needs understanding: Hetzner's GLM 5.3, for
  example, reads no images and is a candidate here. Without a provider the calculator does not appear, except for the owner, who gets the
  way to the setting.
- For a public host a **second consent** is needed, with its own sentence, which names exactly the kinds ticked in section 6; a further tick
  renews it. The
  one for receipts does not count for it, and withdrawing one leaves the other. Owner only, people only, as in ADR-0063.
- Nothing changes from local to external by itself, not even when the local model fails.
- The page shows the tokens of the month apart from those of the reading. As an order of size: 4 000 tokens in and 2 000 out with GLM 5.3
  are below one cent at the list prices in ADR-0063. The token counts are assumed, not measured.

### 8. The job

`calculation.create` stores the text and returns; a job asks the model and stores the result. It uses the one model lane that exists,
since two models at once would overload a small machine, but goes before receipts that wait: here a person is waiting. The state
is in the database, so a restart loses nothing. Failures use the codes of ADR-0063 and leave the text in place. Without a model the person can
fill the lines by hand.

### 9. Commands

`calculation.create`, `.get`, `.list`, `.update` (lines, with `expectedVersion`), `.answer`, `.run` (again), `.to_estimate`,
`.delete`; `calculation_settings.get`, `.check` (which models there are) and `.set`; `calculation_consent.give` and `.withdraw` for a public host. Reading needs `estimates:read`, the rest `estimates:write`; settings and consent the owner. Risk
`draft`: nothing here binds anybody. `estimate.issue` stays the only step that does, with its rights and approvals as they are.

### 10. Web app and iPhone

- **Web:** a page "Kalkulator" beside "Angebote": a large text field, then questions, lines with their origin, assumptions, sums.
- **iPhone, first:** the same page in the app. The microphone key of the keyboard already dictates into the text field, on the Mac
  too, so telling a project needs no code. Whether Apple processes this dictation on the device is a matter of the device and its settings.
- **iPhone, then:** a native area with a large "Projekt ansagen" button. Speech becomes text on the device
  (`requiresOnDeviceRecognition`, honoured only where `supportsOnDeviceRecognition` is true; from iOS 26 also `SpeechAnalyzer`; read in the iOS 27.3 SDK). If the device
  cannot do German locally, the app says so and does not send speech to Apple. The person always sees and corrects the text before
  it is sent. MARIE stores no recording.

## Measured before it is built

Whether a model small enough for the owner's machine can do this is unknown. So a benchmark comes first, like that for receipts (ADR-0014):
twelve invented projects from different trades (painter, electrician, gardener, photographer, IT, consulting, …), each with an
item list, the lines that must appear, the numbers that were told and what has to be asked. Two of them are told badly, one contains instructions meant for the model.

| Measured | Proposed bar |
|---|---|
| Lines that must appear are there | 90 % |
| Told numbers taken over rightly | 98 % |
| Right item, or rightly none | 90 % |
| Invented number passed off as told, after the check of section 3 | none |
| Answer fits the schema | 98 %, with one retry |
| Time | half a minute external, two minutes local |

The projects, four more measures and how an answer is compared are worked out in the [plan of the benchmark](../spikes/0048-calculator-benchmark-plan.md) (2026-12-30).

Below the bar locally, the page says that the model is not recommended for this. Below the bar everywhere, the calculator is not built.

## Law

- Towards a **consumer** the correctness of a cost estimate counts as guaranteed when a contract is based on it, unless the opposite is
  expressly declared (§ 5 Abs 2 KSchG, read in RIS on 2026-12-29). With such a guarantee the price cannot be raised, not
  even for unforeseen work (§ 1170a Abs 1 ABGB). Without it, a considerable overrun that becomes unavoidable must be reported at once, or the
  claim for the extra work is lost (Abs 2).
- An offer cannot be withdrawn before its period ends (§ 862 ABGB).
- So a calculator that is quick and wrong can bind a person to a loss. That is why it never issues, why no price may be missing and why assumptions
  are visible. It also made the gap named in [REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md) 9.1 more pressing: MARIE did not warn
  when an estimate to a consumer has no "unverbindlich" clause. It does since slice 3 (below); its wording needs a lawyer.
- Not examined: when an "Angebot" is a "Kostenvoranschlag" in this sense, what holds between businesses if nothing is said, whether a calculation must be kept
  (§ 132 BAO), and the EU rules on AI systems. Nobody with legal training has read this.

## Slices

| | Content | Ends with |
|---|---|---|
| 0 | More units: metre, running metre, square metre, cubic metre, gram, kilogram, tonne, litre, minute, week and year, and a unit named by the person ("Nacht", "Person", "Palette"), in items, documents, e-invoice and import. The codes of the e-invoice are to be read at the source then, also which one a unit of one's own gets. Useful without the calculator | documents that validate with the new units |
| 1 | The benchmark with a local model and Hetzner's | figures; the owner decides whether it goes on |
| 2 | Tables, commands, job, setting and consent | a calculation through the commands |
| 3 | The page in the web app, handbook; before it the warning for consumers | the owner calculates real projects, on the iPhone through the web view |
| 4 | "Projekt ansagen" as a native area of the app | a project told on the iPhone; the owner tries it with the real microphone |

## Consequences

- The quality depends on the items. With an empty catalogue the first project has only missing prices; the catalogue grows with
  use. The page has to say that, or the first impression is a disappointment.
- A second place in MARIE sends data to a model. Setting, consent and token count need to be general instead of "for receipts".
- No profit calculation: MARIE knows no costs of a working hour and does not judge whether a price pays off.

## Alternatives considered

- **The model writes the whole estimate with prices:** impressive in a demonstration. Its prices come from anywhere and its sums are sometimes wrong,
  which shows only after the customer has accepted.
- **Straight to an estimate draft, no calculation stored:** less to build, but needs a contact at once, loses what was assumed and
  has no place for questions or purchase prices.
- **A chat:** open to everything, hard to check and to test; the result would still have to become lines.
- **Earlier estimates as examples for the model:** would help it with style and quantities, but sends customers' documents.
  Perhaps later, behind a checkbox of its own (section 6).
- **Only through a connected agent:** works today without code and stays possible. It needs a subscription and sends more than section 6 does.
- **Calculating on the phone:** see ADR-0078.

## Decided by the owner (2026-12-30)

1. **No price from the model.** An unknown price stays an empty field and the person enters it.
2. **What goes to a model is the person's own decision**, with a checkbox for each kind of data ("Unsere Nutzer sind eigenverantwortlich"). Section 6 was
   rewritten for it; before, it fixed the list for everybody. **The starting values stay as they are** (decided later the same day, knowing that the local model narrowly
   failed with prices and percentages: everything ticked in the own network, nothing for a public host). The table and that contacts have no checkbox are a proposal.
3. **The reserve is part of the hours** and is not named to the customer.
4. **A fixed price lists the services without prices.**
5. **A price said in the text counts as entered by the person** ("dafür verrechne ich 95 Euro"), if the code finds the number there; it is marked as told. Asked together with it and taken as agreed:
   a total that is said ("Fixpreis 5.800") is shown beside the sum and changes no line.

Not asked, because MARIE is built for all self-employed people: that both forms of an estimate exist, that surcharge and reserve are there and optional, and
that the units of slice 0 are complete and not only those the owner needs.

## Changed while planning the benchmark (2026-12-30)

Writing down the right answers for twelve projects showed that section 3 is too narrow. The points below are built so in the check of an answer. Reasons and examples: [plan of the benchmark](../spikes/0048-calculator-benchmark-plan.md), section 1.

- A quantity is a sum of parts with factors that multiply or divide, not one product. The code converts units and percentages.
- A number can come from a *rule* of the business, beside *told* and *assumed*.
- A quantity may stay open like a price, with a question; no draft while one is open.
- A price said in the text counts as entered by the person: decided since, see decision 5.

## Changed after the first measurement (2026-12-30): the model converts nothing

Five runs failed in the same places, and a model twenty times larger did not help. The contract of section 3 asked the model for things the code does better. Now:

- **Units cancel in the code.** The model gives a number, the unit it was said in and, for a rate, the unit after "per" (2 per month, 25 per hour, 0.3 litres per m²). It names no unit to convert
  to. The code multiplies like on paper (2 per month × half a year × 90 minutes = 18 hours); what does not come out in the unit of the line stays open. Days and months have dimensions of their own: a day has
  no hours unless the text or a rule says how many. 52 weeks count as a year, and the line says so.
- **Waste is a field of the line** ("acht Prozent Verschnitt": 8), added to the whole quantity. A model that adds it as a last part "plus 8 percent" is understood as well.
- **The way to the customer is a field:** one way, there and back, or not said. The code doubles the first and marks it as assumed; where it is not said it counts once and marks that.
- **The sides of a thing** ("beide Seiten und oben") have a unit of their own. They count for an area and not for a running metre or a piece, whose price has them in it.
- How long or big one thing is does not count in a line that counts things ("zehn Einheiten zu 50 Minuten"). A time past midnight ends the next day. A price for all of something without a quantity means one.

A price for a whole line is divided into its quantity only where the price per unit, in whole cents, gives the line to the cent again (the price paid too, on what is bought). Else the line is flat, quantity 1 with the exact total;
its numbers are shown as not counted (`as_flat`), and an item with another unit is taken off the line (since 2026-12-30, after a review: 5000 screws for 15 euro had come to 0,00).

A number that was left out, and everything the code took for granted, is in the result (`counted`, `assumptions`), so that the page can show it.

## As built (2026-12-30, slice 0: units)

Migration 0128. New units for items, invoices and estimates: `minute`, `week`, `year`, `m`, `lfm` (linear metre), `m2`, `m3`, `g`, `kg`, `t`, `l`, and
`own` with a name in `unitName` (at most 20 characters, one line). The name is required with `own` and refused with any other unit, by the commands
and by the database.

- **E-invoice:** the codes MIN, WEE, ANN, MTR, LM, MTK, MTQ, GRM, KGM, TNE and LTR stand in the unit code list of the EN 16931 rules (the CII stylesheet in
  Mustang 2.26.0, rule BR-CL-23). An own unit is sent as C62 ("one"), and its name as a property of the item (BG-32), so that the data does not say less
  than the page. Mustang validated an invoice with a line in every unit, XML and PDF/A (case `units` of the validation script).
- **Revisions:** a line without an own unit looks in the JSON of a revision as before (no key `unit_name`), so earlier revisions still match.
- **Import from sevdesk:** the new codes are recognised. A unit with another code or none keeps its name as an own unit; without a name, or with
  a longer one, it is `piece` and flagged as before. What was imported earlier is not changed; a repeated import counts a part whose unit is now
  recognised as changed in the source, although it is not.
- **Web:** one field for the unit in the item form and in the lines (`UnitField.tsx`), the choices in groups and with short names, because the column of the unit is
  narrow in the table (66 px of text at a window of 1280 px).

Limits: a long name of an own unit is not seen whole in the narrow table (the preview shows it); in the PDF it wraps below the quantity and the row grows; its name is printed as typed in every language; own units
have no list of their own, an item keeps one; the import was tested with invented data only.

## As built (2026-12-30, slice 1: the part without a model)

The schema of the answer, the check of words and numbers, the arithmetic, twelve test projects and the comparison. What it holds, its limits and a first finding (without the items the code finds
at most 73 % of them) are in the [plan of the benchmark](../spikes/0048-calculator-benchmark-plan.md), section 7. The prompt, the command and the first figures followed on the same day: **no local model passes**; the best gets 23 of 36
estimates right to the cent ([results](../spikes/0048-calculator-benchmark-results/README.md)). GLM 5.3 at the Hetzner Inference API, about twenty times larger, was measured after it and does not pass either: 24 of 36, with mistakes in the same projects. What has to change first is the contract
between model and code (waste, the way back, conversions), not the size of the model.

**Second round, same day,** with the contract changed as above and twelve new projects by a second author: the local Qwen4 35B passes with the items (29 of 36 right to the cent; the old contract got 16 of the same). None of its wrong sums
could have become a draft, since a line stayed open in each; with the old contract 14 would have gone unnoticed. Without the items it does not pass, and among 150 items one sum was 3.7 times too high without a sign of it.

## As built (2026-12-30, slice 2: the calculator on the server)

Migration 0130 (`calculation_setting`, `calculation`, `calculation_run`), the commands of section 9, the job, setting and consent. The code is in `packages/server/src/calculator`.
What the sections above left open was decided so:

- **The address is a copy.** The calculator takes provider and address from the reading when it is turned on and keeps them. Reading turned off (its consent withdrawn, say) leaves the calculator as it is;
  reading that moves to another provider stops it (`calculator_provider_changed`) until the owner sets it again. So a text never goes to a host that nobody chose for it.
- **What may be sent is decided when the question is asked,** not when it was ordered. A tick taken away or a consent withdrawn holds for questions that wait. A kind once taken away for a public host comes back only with a new consent.
- **An agent** may change the setting only with the approval of a person, and can never give or withdraw a consent.
- **The queue is the table** `calculation_run`: one open question per calculation. A question goes before receipts that wait, not into one being read. After a restart it is asked again; one that was begun twice without an end is given up as `interrupted`.
- **The next answer and the lines of the person.** Lines a person made or changed stay, in front. A line of the answer that means the same (the same item and a similar name, or nearly the same name) is not added, nor is one that a person
  took out; both are named in `leftOut`, so that nothing disappears silently. All other lines are replaced.
- **Answers count like the text:** a number that stands in an answer is *told*.
- **The reserve** starts on lines counted in minutes, hours, days or weeks and can be switched for each line. It does not touch what is bought or a price said for a whole line. Surcharge and reserve are copied into the calculation when it is made and can be
  changed there; a later change of the setting changes no calculation.
- **An item chosen by hand** gives the line its unit, and the quantity is measured again from the words of the text. If it does not come out in that unit, it is open.
- **`shareOfSum`** says how much of the sum a line is, because of the sum that was 3.7 times too high (second round of the benchmark): the page has to make a line stand out that is most of the sum.
- **The estimate** is made by the ordinary commands in the same transaction. A fixed price is first made with all its lines, so that accounts and tax codes are found as always, and then joined per account and tax code.
- **The audit log holds no text,** name, price, rule or answer, only ids, counts and which fields changed. A deleted calculation is gone; that a model was asked stays (host, kinds, tokens).
- `measured` in the setting says `passed` only for the model and the ticks that did: the names of the items, with or without the rules.

**Measured with prices and percentages too** (same model, same 36 texts): it does not pass, narrowly, and one sum was a quarter of the right one without a sign of it
([results](../spikes/0048-calculator-benchmark-results/README.md)). One run, so no proof that they do harm; but no gain. Section 6 ticks both at the start in the own network. That is built as written, and the owner decided to leave it so (2026-12-30).

Limits:

- Whether one line means the same as another is decided by their words. A changed line whose counterpart is named quite differently in the next answer stands there twice; the person sees both.
- A calculation has at most 100 lines. What an answer has beyond that is not taken over and named in `leftOut`, so it is not in the sum.
- The flat line is called "Pauschale" when neither a name nor a title is given, also in an English estimate.
- The kinds a benchmark run did not cover (descriptions of the items, the answers of a second round) are not measured.

## As built (2026-12-30, slice 3: the warning and the page)

**The warning.** `invoiceRules.validateEstimate` of the country module gets whether the buyer is a business and every text that is printed (title, header, footer, payment terms, the footer of
the company, the texts of the layout). Austria answers with the warning `AT:estimate.consumer_without_non_binding` when the buyer is a consumer and no text says "unverbindlich", "nicht verbindlich",
"ohne Gewähr" or the like in German or English. It has to be acknowledged before `estimate.issue`, as the other warnings; it stops nothing, because a fixed price can be meant. MARIE offers no wording.

**The page** (`packages/web/src/features/calculator`): the told text stands beside the lines, with the words marked that quantities came from. This is the only help against the error the benchmark could
not catch: a number that was corrected while telling, or left out. What was open was decided so:

- **Offered** in the navigation when a provider for reading is set up or the calculator is on; to the owner always.
- **A field saves when it is left.** Changes are sent one after the other, each made from the calculation as it is then. If an answer of the model came in between, the change is made again from the new
  state, and refused with a word when its line is gone. What cannot be read or saved stays in the field, and the draft waits for it.
- **Every number shows how it came about**, all the time and not behind a disclosure: what was assumed, doubted or not counted has a mark.
- **A line stands out** from 60 % of the sum, among three lines or more. The bound is a guess.
- **A line taken out can be brought back** until the next one goes, as a new line: its quantity is there, the way it came about is not.
- **The consent** is given in the same step as saving, names the ticks, and has to be confirmed again after any change of them.
- **Without a model** everything but the question works.

Limits:

- Tested with a mock model in a browser; no real model has been asked through the page yet.
- Marked are words that stand in the text letter by letter, for quantities only: not for prices, and not in the answers.
- Days count as working time (slice 2), so a ladder rented by the day gets the reserve too. The line shows it and a tick takes it off.
- The warning looks for words and does not understand them. It follows Austrian law, also for a consumer abroad. Nobody with legal training has read it.

## As built (2026-12-30, slice 4: telling a project in the app)

"Projekt ansagen" is an area of the app for iPhone and iPad (`CalculatorFeature` in `ios/Packages/MarieMobile`): tell, read, correct, send. The app calculates nothing. It calls
`calculation_settings.get` and `calculation.create` and then opens the calculation as a page of the web app.

- **Speech becomes text with `SpeechAnalyzer` of iOS 26.** Apple writes that its modules send no audio of the person's voice to Apple's servers
  ([Asking permission to use speech recognition](https://developer.apple.com/documentation/speech/asking-permission-to-use-speech-recognition), read 2026-12-30). The app writes no sound to a file and sends none.
- **No `SFSpeechRecognizer`, which departs from section 10.** It would serve iOS 18 to 25 with `requiresOnDeviceRecognition`, but nobody here has tried it. There, and on a device without the recognition, the
  screen says so and points to the microphone key of the keyboard. What that key sends to Apple is a matter of the device's settings, as section 10 says.
- **The language model is loaded from Apple only after a question**, once, if the device does not have it.
- **The text stays on the device until the server has it.** It survives a restart of the app and a server that does not answer. Before it is sent the screen says where it goes and what the model sees, from the
  server's own setting; while that is unknown, nothing can be sent.
- **Without a model** the same button creates an empty calculation, as on the page.
- The area is shown to whoever may write estimates.

Limits:

- **The microphone of a real iPhone is not tried.** The code from the sound to the text ran on a Mac with a sound file (`ios/README.md`) and got every word and number of one sentence right; the simulator has the recognition but takes no sound.
- The spoken language is the first German or English one among the languages of the device.
- Listening ends when the app goes to the background, a call comes in or a headset goes away. What was heard until then stays.
- If the answer of the server is lost after it stored the text, sending again makes a second calculation. It can be deleted.
- The questions of the model and the lines are answered on the web page, not in the area.
