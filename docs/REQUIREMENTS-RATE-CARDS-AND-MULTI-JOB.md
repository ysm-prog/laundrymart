# Rate cards and multiple jobs per customer — requirements, decisions and build plan

Received 2026-12-03. Reviewed the same day against branch `claude/admiring-allen-l29wds`
(commit `6f58b5d`), which already carries a first cut of both features. The owner's instruction
after the review: **go with the recommendations, build it in the next session.**

Nothing here is deployed. `0068_rate_cards` is **not applied** to the hosted project, which is
why it is to be **amended in place** rather than followed by a second migration.

---

## 1. Decisions (taken 2026-12-03)

Recommended in the review and accepted:

1. **Customers' own prices are retired into rate cards.** The 2 live customers holding own prices
   (3 `laundry_prices` rows with `customer_id`) each get an individual card: a duplicate of
   Standard with their overrides applied, assigned to them. The per-customer price screen
   (`/customers/:id/prices`) is removed; the "Laundry prices" button on the customer page points
   at their card instead. The `customer_id` rows are deleted only after the migration has copied
   them and asserted the copy. Pricing then has one way to price a customer.
2. **A default card called "Standard"** holds the current usual prices (the 117
   `laundry_prices` rows with no customer). A customer with no card is priced from Standard and
   shown as **"Standard (no card assigned)"** — with a filter on the Customers list. Decide in the
   build whether Standard becomes a real `rate_cards` row (`is_default`) with the usual list moved
   into it, or the usual list is presented as Standard; prefer the real row if every reader of
   the usual list can be moved in the same change (list them with grep first).
3. **A deactivated card** cannot be newly assigned, and its customers **keep being priced from
   it** until moved, with a warning on their profile and on the card. **Deactivate replaces
   Delete** (keeps history).
4. **The job form keeps the lot switch on** after Create Job & Add Another, and the button is
   renamed **Create Job & Add Another**.
5. **Contract rates stay** above every card (1 contract live). No change.
6. **Price freeze timing is accepted as is**: the live laundry runs the simplified workflow, so a
   job is priced when it is saved; in the Full workflow it is priced at completion and frozen at
   approval.

Chosen by Claude where the review gave no recommendation — **say so to the owner when shipping**:

7. **A blank code on a card charges the Standard price** (current behaviour). The card page
   marks which codes inherit Standard, so a card's gaps are visible. Not zero, not held.
8. **The item's own selling price stays the last tier** for everyone (current behaviour; 23 of
   140 sellable items have no usual price and bill at their MYOB price). Nothing silently bills at
   zero: an item nothing prices is still held under "Needs a price".
9. **Rental vs own**: a card carries an **optional rental price** per code. A job row marked
   *rental* uses it when set, and the card's normal price otherwise. This supports both
   categories without changing a single existing price (0 items have a rental price today;
   49 job rows are marked rental). Reverses CLAUDE.md §7's "0051 — never read by pricing"; say so
   in the same commit.
10. **Take another clears the laundry rows** (the requirement's wording) rather than pre-filling
    the customer's last job — pass a marker on the redirect so the intake default is skipped for
    that one load only. The lot switch (decision 4) is kept.

---

## 2. Build plan (next session)

Order matters: schema first, then pricing, then screens, then import.

**A. Amend `supabase/migrations/0068_rate_cards.sql` (not yet applied, so edit in place)**
- `rate_cards`: `code` (e.g. `RC0001`, from `next_number()` — add the sequence kind),
  `is_active boolean not null default true`, `is_default boolean` (one per laundry, partial
  unique index), `description` (rename `notes`), `updated_at` shown on screen.
- `rate_card_prices`: `rental_price numeric(12,2)` nullable.
- `rate_card_lot_prices` or a `lot_price_ex_gst` column on `rate_cards` — the card's lot price.
  Rebuild `sync_lot_booking_price` (from 0067's body, the latest) to take the customer's card
  price, else the laundry setting, else $40. Bookings already taken keep their price.
- Migration of data: Standard card from the usual list; individual cards for the 2 customers with
  own prices; assert counts before deleting anything.
- Guard: a customer cannot be newly assigned an inactive card (trigger, raises with a sentence).
- Extend `rate_cards.test.sql` for every new rule; keep the assertion style (row counts, not
  `lives_ok`, for policy refusals).

**B. Pricing**
- `itemPriceListFor` / `buildItemPriceRows`: drop the customer-own tier once migrated; card →
  Standard. Rental price when the row's `ownership = 'rental'` and the card sets one.
- `priceJob` needs the row's `ownership` (it is on `laundry_order_items`; load it in
  `loadJobItems`).
- Lot pricing via the card (trigger above).

**C. Screens**
- Rate cards list: code, name, status, customers on it, codes priced, created, modified;
  search by card name **or customer name**; status filter; pagination (§29's filter language:
  chips + search in the URL, `filterHref`).
- Card page: **Duplicate** (name prompt → copies prices, lot price, rental prices; never
  customers), **Deactivate/Activate**, rental price column, lot price field, "inherits Standard"
  marking on blank codes.
- **Confirm before saving prices on a card with more than one customer**, naming the count
  ("This changes pricing for 37 customers"). `ConfirmSubmit` around the save.
- Customer profile: label **Assigned Rate Card**; inactive card warning.
- Customers list: Rate card column + "Standard (no card assigned)" filter.
- Take a Laundry: show the customer's rate card name once a customer is picked (the intake
  defaults read already loads the customer; add the card name to it).
- Job form: **running summary** of jobs created this session — carry created job ids on the
  take-another redirect (`?made=`, capped), render "Created so far: LJ… LJ…" above the form.

**D. Audit**
- Per item: previous price → new price, in the audit row's metadata, for every changed code on a
  card save (and rental and lot price). Who and when are already recorded.
- Assignment changes: store card **names** as well as ids.

**E. Bulk import (Excel/CSV)**
- Layout as the requirement's example: item codes down the first column, one column per card,
  header = card name. Dry run first (what would be created/changed, unknown codes, bad numbers),
  then apply. Reuse the import screen pattern under Settings › Your records. Read the real file
  first if the owner supplies one — CLAUDE.md §25's rule.

**F. Done means**: `verify` green; DB suite on a fresh Postgres 16 with the seed; browser check
of the new screens at 320/390/1440 in both themes via `/design-preview` fixtures; CLAUDE.md §4,
§6, §7, §18 and MEMORY.md updated; then ask before applying 0068 to the hosted project and
before merging to `Dev`/`Prod`.

---

## 3. The client's requirements note (2026-12-03), as received

### 1. Multiple laundry jobs for the same customer
Add **Create Job & Add Another** beside **Create Job** on Take a Laundry. It saves the job
(own unique job number), opens a new form with the same customer and location, clears items,
quantities, notes and other job-specific details, and can be repeated without limit. Each job is
saved independently; a confirmation message on each save; a running summary of jobs created in
the session is beneficial; existing creation stays available; works for every job type including
Laundry by Lot. Example: five orders from one location entered in one session.

### 2. Customer-specific rate card management
- **2.1 Rate Cards section**: create, view, edit, duplicate, search, view assigned customers,
  activate/deactivate. Each card: ID, name, optional description, all laundry items, item pricing,
  assigned customers, status, created date, last modified date.
- **2.2 Pricing**: every item from the master list shown on a new card with its own price;
  includes Laundry by Lot (example: $40 / $45 / $35 across three cards); support rental and
  customer-owned pricing where they differ.
- **2.3 Assignment**: "Assigned Rate Card" field on the customer profile; stored until changed;
  many customers may share a card; a customer may have their own.
- **2.4 Automatic pricing**: picking a customer finds their card and prices the items entered;
  the pricing is saved against the job; no per-job selection; applies at every location; the
  card's name is shown on the job creation page.
- **2.5 Changing a customer's card**: from their profile; applies to all future jobs.
- **2.6 Updating a price on a card**: applies to all future jobs of every customer on it; **warn
  before saving when the card has several customers**.
- **2.7 Historical protection**: a job keeps the price used when it was created; later card
  changes never alter existing jobs or invoices (example: $2.00 on 1 Dec stays $2.00 after the
  card moves to $2.50 on 5 Dec).
- **2.8 Duplicate**: copy all items and prices under a new name, edit the differences, assign.
- **2.9 Search and management**: by card name, by customer name, active/inactive filter,
  customers-per-card count, customer list per card, pagination.
- **2.10 New items**: appear on existing cards automatically; items without configured pricing
  are identified and not processed at a zero or incorrect price.
- **2.11 Migration**: existing pricing must not be disrupted; migrate existing customer-specific
  pricing; Excel/CSV bulk import beneficial; a default card for standard pricing; customers
  without a card clearly identified.
- **2.12 Permissions and audit**: only authorised users create, modify or assign; audit history
  of previous price, new price, user, date and time, and assignment changes.

### 3. End-to-end workflow
Setup: create card → price items → assign to customer → save profile.
Daily: Take a Laundry → customer and location → card loads → enter laundry → priced
automatically → Create Job & Add Another → repeat → Create final job.
Changes: update card → save → applies to future jobs → history preserved.

### 4. Acceptance criteria
Multiple independent jobs per customer and location without leaving the workflow; hundreds of
cards; all items on every card; individual or shared cards; assignments retained until changed;
pricing retrieved automatically; card updates apply to future jobs; history and invoices
unaffected; existing functionality, reporting and invoicing keep working.
