# MEMORY — working session handoff
> Auto-loaded each session. Canonical state is CLAUDE.md; this is the live delta.

## There is one tenancy: Adelaide Towel Service
`ats.coreit.com.au` **is** Adelaide Towel Service — its customers, its 648 invoices, its 254 items,
its 268 chart-of-accounts rows. **Every question about live data is a question about that tenant.**
`Harbour Commercial Laundry` is the demo seed in `supabase/seed.sql`, not a laundry; name it only
where that is genuinely what it is. The multi-tenancy architecture stays: one operating tenancy is a
fact about today's data, not a reason to drop `tenant_id`, RLS, or §23's rule that a read feeding a
write names its tenant.

## Latest: Rate Card menu row, and deleting a rate card (2026-12-22)
- Menu row: `nav.ts` only. Delete: `0072_rate_card_delete`, **not applied; apply before merging**. On `claude/funny-sagan-xk1nvr`, **not merged yet**.

## Previously: messages auto-close, "Launder Only", fuel levy = Other (2026-12-22)
- Toast, label and job form only, no migration. Merged to Dev and Prod 2026-12-22 on the owner's go-ahead. CLAUDE.md §18.

## Previously: edit a draft invoice's lines (2026-12-22)
- `0071_invoice_line_edits` applied live 2026-12-22 (`20261222050855`), then merged to Dev and Prod.
  Live check still to do: edit a real draft line on ats.coreit.com.au and save. Details in CLAUDE.md §18/§30.

## Previously: lot-job edit and activity wording fixed (2026-12-22)
- `updateOrder` no longer sends an empty list to `save_laundry_order_items` for a lot booking; billing
  steps on the timeline read as sentences. No migration. **Live 2026-12-22**
  (`9915543`, Dev and Prod, CI green, Vercel production deployment read as success via the GitHub API).
- New-staff picture guide exists as a private artifact (its red-message tip is removed).

## Previously: part lots (2026-12-18)
- Lots accept up to two decimals (0.5, 1.5, 0.25); priced `count × unit` (card lot price → laundry
  setting → $40). `0069_fractional_lots`: `lot_count` integer → unconstrained numeric + trunc check.
- **0069 applied live 2026-12-18** (`20261218061910`); probe as the Office manager priced the client's
  table exactly, 0.555 refused, no existing booking or price changed. **Merged to Dev and Prod
  2026-12-18** (`c992ce9`, fast-forwards, CI green on both). Vercel deploy confirmed green by the owner; live
  check still to do: a 1.5-lot job should read $66.00 and `1.5 × $44.00` on the draft.
- 1866 tests, 883 pgTAP across 49 files, verify green, browser-checked on /design-preview.

## Previously: rate cards to the client's spec + Create Job & Add Another (2026-12-03)
- `docs/REQUIREMENTS-RATE-CARDS-AND-MULTI-JOB.md` is the spec, decisions and plan. Decisions 7–10
  were Claude's (owner: "go with your recommendations").
- `0068` **applied live** (`20261203060843`): RC00001 ZZ TEST Demo Laundry rates, RC00002 128 Hair
  rates; customers' own prices retired. 128 Hair T40 was $200.00 unit (swapped
  box) — **corrected to $0.44 on 2026-12-03**, audited, no charge had used it.
- Pricing: contract lines → customer's card → Standard (usual list) → item selling price.
  Rental rows use card rental price; lot bookings use card lot price (trigger).
- Screens: Billing › Rate cards (list/search/filter/paging, Standard pinned), card page
  (duplicate, deactivate, shared-card confirm), `/rate-cards/import` (CSV dry run).
- Job form: "Create Job & Add Another" (`then=another`, `made=`, `fresh=1`).
- 1836 tests, 866 pgTAP across 48 files, verify green.

## Previously: Dependabot #146 + safe half of #147 (2026-11-28)
- Runtime: supabase-js 2.119.2, lucide-react 1.82.0, resend 6.41.0. Dev: Playwright 1.65.1, Tailwind
  4.3.5, @types/node 26.6.11, postcss 8.5.34, vitest 5.1.2. TS 7 / ESLint 10 still blocked
  (typescript-eslint 8.74.0 peer `<6.1.0`). No source change. verify green, 1799 tests.
- Merged to Dev and Prod (`4a01c2e`), CI green (runs 546, 545). Then #148: @react-pdf/renderer
  4.9.2 (pdfkit 0.21, fontkit 3). Hyphenation callback takes a 2nd arg; test updated. Same invoice
  rendered identically before/after (187 words, same positions, no pixel diff).
- #146/#147/#148 superseded by what landed; close on GitHub if Dependabot does not. #149 is TS7/ESLint10
  again, still blocked.

## Previously: the lot price is a setting (2026-11-27)
- `0067`: `tenant_lot_prices` (pricing roles read; Owner/Office manager write), 0066's trigger reads
  it, $40 default. Card on Money › Laundry prices; job form reads the saved price.
- 0067 applied live (`20261127035137`), proved as real logins (§11). Merged to `Dev` and `Prod` (`894faae`); CI green on both (runs 539, 540). Vercel deploy green (owner confirmed in the dashboard).
  No price saved yet, so live is still the $40 default.

## Previously: Laundry by Lot (2026-11-27)
- Job form switch "Laundry by Lot" → Number of Lots + Item Notes; $40/lot excl. GST fixed on the
  booking by 0066's trigger in `laundry_order_lot_prices` (pricing roles only). One "Laundry
  Services – Per Lot" charge, GST-inclusive ($44/lot), auto-approvable, merges across jobs.
- 0066 applied live 2026-11-27 (`20261127024958`), verified as real logins (§11).
- Merged to `Dev` and `Prod` (`970ffa4`); CI green on both (runs 531, 532). Vercel deploy green
  (owner confirmed in the dashboard).
- Verified live by the owner (2026-11-27): 10 lots read $440.00 and landed as one "Laundry
  Services – Per Lot" line on the customer's draft.

## Previously: review of the whole backdated + simplified range (2026-11-24)
- Eight fixes: no auto-assign to a round in the simplified workflow; quick-create carries via +
  pickup day/driver; unreadable settings = `full` (`workflowFromRead`); refused saves and the
  quick-create carry the laundry rows (`?rows=`, `carriedItems`); Today shows Ready to complete in
  simplified; take-in toast keeps "from the collection"; void-only refusal wording; failed draft move
  restores `completed_at`. No migration.
- Before trusting it live: in the simplified workflow, refuse a save with three laundry rows and
  check all three come back; add a customer mid-form on a driver pickup and check it stays one.
- Merged to `Dev` and `Prod` (`15ff2dc`); CI green on both (runs 525, 526). Vercel deploy not
  confirmable from here — check the dashboard.

## Previously: fifth review of backdated jobs (2026-11-24)
- Five fixes: refused saves carry received-via + pickup day/driver (`?via=`, `?picked=`,
  `?collector=`), so a refused take-in is not reopened as a drop-off; `receivedEdits` ticket drops
  date answers for a day since left; round hint only while the box shows that date; intake loads
  `.catch(() => null)`. No migration.
- Merged to `Dev` and `Prod` (`ba8d8f8`); CI green on both (runs 518, 517). Vercel deploy green
  (owner confirmed in the dashboard, with `Prod` at `340199a`).
- Before trusting it live: refuse a take-in whose customer was archived and check it reopens as
  "Pickup by driver" with its day and driver.

## Previously: fourth review of backdated jobs (2026-11-24)
- Four fixes: intake tickets rule (`orders/intake-tickets.ts`, date ticket moves only when a
  request is sent), out-for-delivery refusal carries `delivery=yes`, customer-refused take-in drops
  `?pickup=`, stale ticket test rewritten. No migration.
- Merged to `Dev` and `Prod` (`525783a`); CI green on both (runs 509, 510); Vercel deploy green
  (owner confirmed in the dashboard).
- Verified live by the client: Angela ran both checks (out-for-delivery refusal reopens as a
  delivery; received-date change after choosing a customer keeps the laundry) and reported them
  all working.

## Previously: third review of backdated jobs (2026-11-24)
- Five fixes: two intake tickets (a date change no longer drops the customer's laundry),
  `?delivery=yes|no` carried back, customer-not-found keeps the dates, quick-create keeps collect +
  pickup choice, collection date controlled. No migration. On `Prod`; Vercel deploy green (owner
  confirmed in the dashboard, with `Prod` at `525783a`).
- Merged to `Dev` and `Prod` (`50830d1`); CI green on both (runs 502, 503).
- Before trusting it live: refuse a backdated customer pickup's save (it should reopen as a pickup
  with its collection date), and change the received date right after choosing a customer.

## Previously: a completed job's received date correction moves its completion (2026-11-24)
- `receivedDateMove` + `planCompletionMove` in `updateOrder`: a simplified completion's
  `completed_at` follows a corrected received date; across a billing period the job comes off its
  draft and is placed on the new one. Refused once its invoice is issued or sent. No migration.
- Merged to `Dev` and `Prod` (`80a843e`); CI green on both (runs 496, 497); Vercel deploy green
  (owner confirmed in the dashboard).
- Verified live by the client: Angela tested it on `ats.coreit.com.au` and reported it all working.

## Previously: backdated jobs checked against the simplified workflow (2026-11-24)
- Tests only: a backdated job completes as at its received instant and joins that month's draft
  (6 unit cases, 6 pgTAP). Found the gap closed above.

## Previously: second review of backdated jobs (2026-11-24)
- Six fixes: real-date check on `?received=` (no more 500), ticketed intake loads, quick-create
  keeps the dates, `?due=`/`?collect=` carried back, `orders/carry.ts`, `carriedDate` tested.
- Merged to `Dev` and `Prod` (`f4756a2`); CI green on both (runs 492, 493). No migration.
  Still to check live: quick-create inside a backdated job keeps the received date.

## Previously: review fixes for backdated jobs (2026-11-23)
- A refused save carries `?received=` back, so a backdated job is not reset to today; the suggested
  return date counts from the received date (`returnDateFrom`); collection date capped at received.
- Merged to `Dev` and `Prod` (`698b1a9`) after the simplified workflow; CI green on both
  (runs 486, 487). No migration. Still to check live: a refused backdated save keeps its date.

## Previously: simplified workflow (2026-11-23)
- Settings › How you work › Workflow: Simplified (default) / Full. Simplified completes a new job
  on save (as at its received instant, no handover recorded), priced and auto-approved onto the
  draft where clean. Never issues/sends. Job Charges card links to its draft invoice.
- `0065` relaxes rule 4 from plant stages when simplified. **Applied live 2026-11-23**
  (`20261123230737`), probed as the Office manager; then merged to `Dev` and `Prod` (`bf14cbb`),
  CI green on both (runs 480, 481); Vercel production deploy green (owner, dashboard).
- Checked live by Angela (2026-11-23): job opened Completed, draft invoice issued and sent. All working.

## Previously: Next.js 16.4.6 (2026-11-23)
- `next` 16.4.3 → 16.4.6 for a moderate advisory; no source change. Done in a worktree, then on the work
  branch. Merged to `Dev` and `Prod` (`deff08c`), CI green on both (runs 474, 475).
  Dependabot #142 overlaps (bumps next to 16.4.5).

## Previously: backdated jobs and Take laundry (2026-11-23)
- Any role with `orders.write` can record a job received on an earlier day; future days still
  refused. Return-date `min` is now the received date, not today. No migration.
- Take laundry button on a customer's record opens `/orders/new?customer=<id>`.
- Merged to `Dev` and `Prod` (`0d95bc3`), CI green on both (runs 470, 471).
- Still to check live: enter three backdated jobs as the counter.

## Previously: handover accounts and 0064 (2026-11-19)
- Nine logins on Adelaide: Angelo (Owner), Christian + shared `manager@ats.example.com` (Office
  manager), `board1@`–`board4@ats.example.com` (one per board), Darshan and Jay (Core IT). Mario
  Forte's access removed (login kept); 11 `@roles.example.com` logins banned.
- Christian had never signed in (stale October link); new password set. The new passwords live only
  in the developer's hands, never in the repo.
- `0064` applied: a board can no longer take over another board's round, and an Office manager can
  no longer make themselves Owner. People › Set new password resets logins that cannot get email.
- Still to do: one browser sign-in per account; office to clear 10 stale past-dated board jobs.

## Previously: number sequences are Owner-only (2026-11-03)
- `0063` makes `park_number_sequence` Owner-only; before it any member could jump the invoice
  numbering through the REST API. Applied live and probed: boards and the Office manager refused,
  Owner allowed, invoice sequence still 15360. No `src/` change.

## Previously: Statements like ysm-hub (2026-11-03)
- Billing › Statements has a statement date (invoices after it left off by default), View /
  Download / Send per customer, contact and phone, search and order, and a confirm counting who has
  no email. Sends report skipped apart from failed.
- Monthly statements: Settings › Invoicing › Automation, **off**. The sweep sends on the 1st–3rd,
  dated the last day of the month before, once per customer per month. Turning it on is Darshan's
  call while most of the balance is in Xero. No migration.

## Previously: MYOB history from Xero (2026-11-03), imported and tied
- 18,656 MYOB invoices are in the app with their lines, through Settings › Bring in your books. Running
  it again refreshes balances and duplicates nothing. **0062 applied.**
- Tied to Xero's Awaiting Payment to the cent. The gap is 34 invoices Xero holds twice, plain and
  `-OB`, $2,739.17, for the bookkeeper. The trusted date has not moved: statements still leave off
  imports before 1 October until Darshan decides.
- MYOB credits now come from Xero's credit notes too: 38 credits, -$1,479.55, equal to Xero. Darshan
  said the number clash with Xero's `INV-00415360` on is not to be changed.
- A credit note writes only to a credit row (`creditWritesTo`). The first run closed `00414407` and
  `00414424`, both still owed in Xero, because each shares a number with a used credit note.

## Previously: standard template, statements, text option (2026-11-02)
- Invoice and credit note redrawn from Xero's `INV-0015359` in `standard-layout.tsx`. Statements on the
  customer and Billing › Statements. Email, text or both on the invoice, by ClickSend, through a signed
  `/i/:token` link.
- **0061 applied** (`20261102052427`) with Darshan's explicit approval, before any ClickSend key exists.
- Texting waits on Darshan: create the ClickSend account and add its keys in Vercel.
- ClickSend has never met a real account, so the first real text is the proof.
- Statements leave off MYOB imports and most of the real balance is in Xero, so a statement is not yet
  a customer's whole balance. See the changelog.

## Previously: 0060 live (2026-11-02), Send back for review works
- `reopenJobCharges` was refused by the charge guard after moving the job, so a sent-back job sat in
  review with charges nobody could change. A frozen charge may now be deleted while its job is back
  in `awaiting_review`, and at no other time. Found by a live dry run on test job `LJ00033`.

## Previously: the GST tick moves the money (2026-11-02)
- Unticking **GST applies** strips the GST from the rate and ticking grosses it back up, on the
  charge editor and the invoice line composer (`rateForGstTick`). Totals say `including $x GST` or
  `no GST` (`inclusiveTotals`, `gstPhrase`). No migration. See the changelog.

## Previously: 0059 live (2026-10-19), hot foreign keys indexed
- Four indexes on the FKs real reads use: pickups(route_id), pickups(customer_id, pickup_date desc),
  invoice_source_jobs(order_id), inventory_pools(vehicle_id). Chosen by matching src/ reads against
  existing indexes; the other 141 advisor INFOs are audit columns, config refs, or already served by
  tenant-leading composites. Applied via the connector (`20261019060507`, sorts before 0058's
  hand-picked version). Advisor: unindexed FKs 145→141; unused indexes 24→28 until the new four see
  traffic.

## Previously: 0058 live (2026-10-19), billing write policies split
- The eight money tables' permissive `for all` write policies become explicit INSERT/UPDATE/DELETE,
  predicates copied from the catalogue. No access changes (write set inside read set). Clears 8
  `multiple_permissive_policies` WARNs. **Applied** (`20261019090000`) via the SQL editor after the
  connector timed out twice; read back clean. A rerun of the paste fails 23505 on the ledger row
  and rolls back — harmless.
- Left on the advisor: memberships/tenants WARNs (needed), 145 unindexed-FK and 24 unused-index INFOs.

## Previously: 0053–0057 live, Phases 1–3 on Prod (2026-10-18)
- **0053–0057 applied** to laundrymart-syd by Darshan via the SQL editor (`20261018105300`…`105700`);
  the connector's `apply_migration` came back `cancelled` twice. Verified: function bodies match the
  rehearsal once comments/whitespace are stripped, activity policy byte-identical, 646 imports /
  7 app invoices, 11 stops completed, 2 runs returning. CLAUDE.md §11 has the record.
- **#82 merged into Dev** (`e02f7e5`); **#95 carried Dev into Prod** (`5847b2e`), CI green before the merge.
- Next for Darshan: bank details, phone, accounts email in Settings › Invoicing (Issue is blocked
  until then); the three open decisions in #82's description.

## Previously: Xero and email mocked (2026-10-18), `claude/relaxed-faraday-4ey58h-mocks`
Tests only, stacked on Phase 3. The brief's rule 5 ("mock both") and section 5's mocked Xero payload:
`push-mocked`, `push-payment-mocked`, `email/send-mocked`, `invoices/send-mocked`, over a recording
fake client in `src/test-support/`. First `vi.mock` in the suite. The void push and the token
refresh followed on `claude/relaxed-faraday-4ey58h-mocks2` (`push-void-mocked`, `tokens-mocked`),
so every Xero call the app makes is now driven against a stubbed `fetch`.

## Previously: Darshan's BA review, Phase 3 (2026-10-18), `claude/relaxed-faraday-4ey58h-phase3`
Items 3.1–3.10, **stacked on Phase 2** (#85), which is stacked on #82. Same one-pass instruction.
CLAUDE.md's Phase 3 changelog entry and §6 have the detail.
- **0057 written, NOT applied.** Apply after 0056 and before Phase 3 merges — it only adds the
  `operations` key to `save_tenant_settings`; without it Settings › How you work refuses to save
  (22023, said in words). Changes no row.
- Rail is five areas (Today, Laundry, Deliveries, Customers, Billing); the rest is in the account
  menu. Money is "Billing", its old Billing tab "By period". `/laundry`, `/deliveries`, `/money`
  redirect.
- Today is an inbox of five sections; Laundry opens on a five-column board with bulk Mark ready /
  Assign / Approve and a docket scan box; intake prefills from the last job, sets the return date
  from the round or the turnaround, shows prices to a role that may read them, and prints a Code
  128 docket.
- **Plant hidden by default** (Settings › How you work) — hidden, not linked: no join from a batch
  to a laundry job exists.
- **Section 5's E2E spec is updated for Phase 3** (repeat intake held to ≤4 actions, docket scan,
  Issue blocked then passing via `E2E_INVOICE_*` secrets) and **still never run** — it needs a
  seeded Supabase branch + preview + login secrets, which only Darshan can set up.
- Found on the way: the customer page's contact Name label pointed at the *site* form's input
  (two fields called `name`); merged invoice lines kept the first job's count in the description;
  moving a job between boards logged the old board's id.

## Previously: Darshan's BA review, Phase 2 (2026-10-18), `claude/relaxed-faraday-4ey58h-phase2`
Items 2.1–2.5, **stacked on Phase 1** (#82), so its PR waits for #82. Written in one pass under the
same instruction. CLAUDE.md's Phase 2 changelog entry has the detail.
- **0056 written, NOT applied.** Apply after 0053–0055 and **before** Phase 2 merges — My Runs and
  both job pages select the proof columns. **It changes rows** (completes open stops whose jobs are
  done — `JOB00025` at least — and moves emptied `in_progress` runs to `returning`).
- What runs itself now: a delivery finishes its stop and run (trigger); Ready puts a job on the
  customer's round; a cleanly priced job approves itself onto the draft; Start my day is one press;
  Delivered is on each card with signature/photo/counts; Month end issues every ready draft.
  Switches: Settings › Invoicing › Automation (assign and approve on; issue-per-job and email off).
- **Found on the way:** 0034's restrictive insert on `laundry_order_activity` refused every
  timeline row a board or driver wrote — silently. 0056 lets a round write its own job's timeline.
- **The E2E spec has never run** (`e2e/golden-path.spec.ts`, `workflow_dispatch`): it needs a
  seeded Supabase branch, a preview URL and secrets. The 4-action intake target is Phase 3.4.
- **Not done:** any screen opened behind the auth gate; `npm audit`'s 9 advisories (pre-existing).

## Previously: Darshan's BA review, Phase 1 (2026-10-18), `claude/relaxed-faraday-4ey58h`
Items 1.1–1.10 except 1.7 (dropped — "Electro Services" is the product name), one PR into `Dev`.
CLAUDE.md's 2026-10-18 entry has the detail. **Darshan's instruction mid-session: write it in one
pass, no per-item tests or browser checks, docs once, verify once.**
- **Three migrations, all written and NOT applied.** 0053 (issue guard) can follow the merge; **0054
  (logo bucket) and 0055 (`billing_hold_reason`, received-at guard, `invoices.source` + backfill,
  `receivables` settings key) must go on before it** — the queue, the register, Today and the Xero
  gate select the new columns. 0055's backfill changes rows (marks the MYOB imports `import`).
- **The side-by-side PDF screenshot is done** (`docs/screenshots/2026-10-18-invoice-pdf-vs-myob.png`,
  embedded in the PR). Comparing the renders caught what measuring the template alone had missed —
  hyphenated words ("Ex-ample"), the bank line's spacing (`BSB:…` / `No.…`, no space) and a set of
  1.5–6pt offsets — all fixed; everything now sits within half a point vertically. **The repo is
  public**: the template's customer, phone, email and bank details are blacked out in the image.
- **Not done, and to say so:** a mocked end-to-end Xero push; any screen opened behind the auth
  gate. The test-data clean-up has **not been run** — Darshan confirms the customer list (Test1,
  Jay, ZZ TEST Demo Laundry, ZZ TEST – Claude BA, Core IT) first.
- **Open for Darshan:** whether new invoices continue MYOB's 8-digit numbering (`next_number()`
  untouched); whether an adjustment note's total should print **negative** as MYOB's does (ours
  prints the credit positive); bank details, phone and email are his to enter in Settings › Invoicing.
- Completion now prices the job on the **service-role** client (rounds and drivers read no price);
  every read there names the tenant, and a test reads the source to keep it so.

## Previously: #77 and #78 merged and on Prod (2026-10-12)
`Dev` is at `426cb5a` and `Prod` at `26fb2a1` (#79). The trees are identical. 0051 and 0052 are
**live** (Darshan applied them through the SQL editor). The ledger has 57 entries, verified over the
connector, and advisors are at 30. CI is green on Dev (run 342) and on Prod. CLAUDE.md's merge
record lists eight live checks. **None of them has been done**, because nothing behind the auth gate
has been opened.

**The Supabase MCP `apply_migration` cannot apply SQL containing `delete` from this chat.** It
waits on a confirmation prompt that never arrives and times out at 60 s. Hand such migrations to
Darshan for the SQL editor, then verify over the connector.

## Previously: e2e gap fixes (2026-10-12), `claude/e2e-gap-fixes`
18 gaps from the end-to-end test (`0052_invoice_money_guards`). Credit rule: issued credits must
not exceed total − payments.

## Previously: Jay's ATS changes (2026-10-12), on `claude/ats-jay-changes`
Merged (#77) and on Prod. CLAUDE.md's 2026-10-12 entry has the detail. 0051 is live.
- Customer prices: `attachListPrices` now hands pickers `effectiveListPrice` (own → usual). It
  used to drop the usual price for every customer without an override.
- The note for the driver goes into `delivery_instructions`; the bulk move never clears it.
- `issueRefusal` stops a $0 emptied draft going out; `canTakePayment` is the one payment-form rule.
- Credit notes now reduce the balance (#78); #76's record reached Prod with #79.

## Previously: vitest 5, and the Node 22 floor
2026-09-10, on `claude/driver-instructions-invoice-fixes-1q42fb`. Dependabot #68 taken in part.
**No migration; `git diff` over `src/` and `supabase/` is empty.** §10a has the evidence.

- **vitest `^4.1.11` → `^5.0.0`.** Both changes that made it look risky are inert here: it clears
  mocks by default and **this suite has no `vi.mock`/`vi.fn`/`vi.spyOn` in any file**; it drops
  `sequential`, which the config never set. 1233 tests across 76 files pass, no source change.
- **Node 20 → 22 in three places**: the two `ci.yml` pins *and* `engines.node`, because Vercel
  reads that field to choose the build's Node. Leaving it would have let Vercel fail the gate,
  fall through to `next build` and deploy silently (§5).
- **Six `@supabase/*` packages already required `>=22`** — that is the six `EBADENGINE` install
  warnings and six "Node.js 20 is deprecated" build notices, now gone. Gate read at source:
  `shouldShowDeprecationWarning()` ends `return majorVersion <= 20`.
- **576 → 569 packages** (vitest 5 absorbs its own `@vitest/*` helpers); `vite` unmoved, all
  `dev: true`, nothing in the production bundle. First recorded as 575 → 568, one low on both
  sides — the delta of 7 was right, and §10a now states which of the three rival counts is meant.
- **On `Prod` at `d1b8ad6`**, a clean fast-forward, nothing to apply. **CI run 324 is the first
  this repo has made at Node 22** and was read off the logs: the six `EBADENGINE` warnings and the
  six Node 20 deprecation notices are **gone**, 1233 tests across 76 files, Next.js 16.3.4,
  `pgTAP suite passed`, 0 vulnerabilities. `verify.sh` ran seventy seconds.
  **Read the Vercel deploy in the dashboard**: `engines.node` is what puts that build on 22.
- **Still blocked, settled without installing**: `typescript-eslint@8.70.0` declares
  `typescript: >=4.8.4 <6.1.0`, so TS 7 stays out. ESLint 10 wants the nested-copy experiment
  §10a records. `@types/react-dom` 19.3.0 left alone deliberately.
- **`Dev` is level** (`60087a9`, a merge because Dev's own history is fourteen catch-up merges;
  `git diff HEAD origin/Prod` empty). Its one non-merge commit `Prod` lacks, `6df2f15`, is the
  same patch as Prod's cherry-picked `4384780`. Gate re-run on the merged tree, not assumed:
  **CI run 327** green on all three, `verify.sh` 11:21:43 → 11:22:38 (fifty-five seconds, off the
  runner's own step timestamps), 1233/76, Next 16.3.4, `pgTAP suite passed`, seed committed.

## Previously: a collection becomes a laundry job, exactly once
2026-09-10, on `claude/driver-instructions-invoice-fixes-1q42fb`. The loop §33 recorded as *"the
obvious next piece of work and is not built"*. One migration (`0050`), **applied live**; one
nullable column, one partial unique index, one guard — **no policy, no capability, no role change
and no existing row altered.** §4 has the rule, §7 the migration, §33 the design, §11 the record.

- **A collection moves stock and bills nobody.** `/run` writes `pickups` + `pickup_lines` and
  calls `move_inventory()`; what a customer *pays* comes from a laundry job priced per item code.
  So every collection had to be re-typed off another screen, and one nobody re-typed was never
  billed, silently. **All 18 of this laundry's jobs say `driver_pickup`** — the loop, done by hand
  eighteen times.
- **Take in** on the Collections list and the stop's Pickup card → `/orders/new?pickup=<id>`, the
  **ordinary job form**, seeded. `createOrder` is untouched apart from carrying the link. A form
  and not one press because `chk_laundry_orders_delivery_date` needs a return date and only the
  counter knows it.
- **Only `quantity` crosses.** Damaged and missing are already billed off `pickup_lines` as
  replacement charges and `total_weight_kg` already feeds `per_kg` contract lines — carrying either
  would bill the same loss twice on one invoice. Bag count too: it counts bags, the job's rows count
  items. `PICKUP_INTAKE_EXCLUSIONS` says so **on the form**.
- **Once is a database fact.** Since 0040 the charges join a *running* draft and merge into one line
  per item, so a second take-in is not two entries — it is a quantity quietly doubled. Partial index,
  so **cancelling releases the collection** (`uq_invoice_source_jobs_once`'s reasoning). The guard
  also refuses another customer's collection, and names the job when it refuses a duplicate.
- **1233 tests / 76 files** (was 1205/74) and **612 pgTAP assertions / 32 files** (was 596/31).
  `verify` green; whole DB job on a fresh Postgres 16 with all 54 migrations and the seed.
- **Every guard proved to catch its defect**: 3 mutations of the pure rule, 5 of the wiring, 12
  migration assertion classes, and the proof run without 0050 plus 3 targeted mutations.
- **Applied live before the merge** as `20260910041516`, ledger's 55th. Both object hashes matched a
  local build **first attempt**. Proved as real sessions, rolled back: office **1 row**, second
  take-in refused *by job number*, another customer's refused, cancel → release → **1 row**, a
  **board** refused **42501**. Advisors 28, unchanged. Nothing survived.
- **Inert today, said plainly: 0 pickups and 0 pickup lines.** No collection has ever been captured
  — the weekly schedule landed two days ago and creates the *stops* (1, none worked). This closes a
  gap before it bites. **Check on `ats.coreit.com.au`: record a pickup, press Take in, confirm the
  counts arrive filled in and the collection then reads as taken in.**
- **Merged to `Prod` (`5526e9e`) on 2026-09-10**, a clean fast-forward (0 behind, 2 ahead); never
  force-pushed. **CI run 319 green on all three jobs, read off the logs** — 1233 tests across 76
  files, the build on Next.js 16.3.4, `pgTAP suite passed` over 54 migrations with **612 assertions
  across 32 files and 0 `not ok`**, the seed on top, gitleaks strict and 0 vulnerabilities.
  `verify.sh` ran 05:26:14 → 05:26:54, forty seconds, read off the runner's own timestamps.
  **Nothing left to apply** — 0050 went on the hosted project seventy minutes earlier.
- **`Dev` brought up the same hour** (`9e9f01a`), trees identical to `Prod` (`git diff` empty), a
  merge commit with both parents recorded. **The gate was re-run on the merged tree** — CI run 321,
  all three jobs green off the logs: 1233 tests across 76 files, the build on Next.js 16.3.4,
  `pgTAP suite passed` with 612 assertions across 32 files and 0 `not ok`, the seed on top.
  `verify.sh` ran 05:33:36 → 05:34:27, fifty-one seconds. The standing catch-up drift is closed.

## Previously: the dependency backlog cleared, and both advisories with it
2026-09-09, on `claude/driver-instructions-invoice-fixes-1q42fb`, restarted from `Prod` because its
previous pull request was already merged. **No migration; `git diff` over `src/` and `supabase/` is
empty**, and 1205 tests / 596 pgTAP assertions are unchanged in count — a dependency bump adds no
rule to test. §10a has the evidence, §18 the entry.

- **#62 (production) taken and verified**, not waved through: `resend` sends every email and
  `@react-pdf/renderer` draws the invoice. **57 packages in, 63 out** of 589, measured as package
  sets per §10a. The one to know: **`@react-pdf/pdfkit@6.0.1` → upstream `pdfkit@0.20.1`**, the
  renderer dropping its own fork, which took five small transitive packages with it.
- **Two resolved higher than Dependabot wrote** (the PR was a week old, a caret takes the newest in
  range): `next` 16.3.4, `lucide-react` 1.43.0. `@supabase/supabase-js` 2.112.3 → 2.116.0 came
  underneath `@supabase/ssr` — the seventh update its title counts and its diff does not show.
- **#63 (dev) stays closed, fourth time.** TypeScript 7 needed **no install**: `typescript-eslint@8.70.0`
  still declares `typescript: >=4.8.4 <6.1.0`, so check the peer range first and only install if it
  moves. ESLint 10 *was* run and fails on the identical line. **New:** 8.70.0 now accepts
  `eslint ^10`, so that half may be a *resolution* problem — but the nested copy stays 8.67.0 and a
  root `overrides` block **did not lift it** (npm recorded `overrides: null`). Forcing it is the
  next experiment and was deliberately not a rider on this. Took `@types/node`, `lefthook`,
  `eslint-config-next` 16.3.4 out of it.
- **`npm audit` is 0 vulnerabilities, from 2** — and CI's audit step is `continue-on-error`, so
  neither had ever failed a build. Both fixes were **inside existing ranges**: `js-yaml` came free
  with `eslint-config-next`; `nanoid` needed `postcss` 8.5.26 → **8.5.28**, pinned back only by the
  lockfile. Proved not introduced by the production bump by diffing package sets either side of it.
- `verify` green on the final tree: typecheck, lint, 1205 tests / 74 files, production build.
- **Merged to `Prod` (`9559680`)**, a clean fast-forward, never force-pushed. **CI run 312 green on
  all three jobs**, read off the logs: 1205 tests / 74 files and the build on Next.js 16.3.4,
  `pgTAP suite passed` over 53 migrations plus the seed, and `npm audit` **0 vulnerabilities** —
  which is the assertion, since that step is `continue-on-error`. Verify took 70s, read off the
  runner's own timestamps. **Nothing to apply**: no migration, ledger still at
  `0049_fleet_and_site_write`.
- **Dependabot closed #62 and #63 itself and opened #68 two minutes later** — the same two blocked
  pins, now with **`vitest` 5.0.0** and `@types/react-dom` 19.2.7. Vitest 5 is a major (needs Node
  22 and Vite 6.4, clears mocks before each test, drops `sequential`), so it is its own decision
  rather than a rider on a pin re-test. **Check `typescript-eslint`'s peer range before installing
  anything.**
- **`Dev` is level with `Prod` again** (`1526696`, 2026-09-10) — identical trees, **0** non-merge
  commits `Prod` lacks. CI run 316 green on all three jobs, **re-run on the merged tree rather than
  assumed** from Prod's: 1205 tests across 74 files, `pgTAP suite passed`, `== PASSED ==`.

## Earlier: a round could hand itself another driver's runs, and now cannot
2026-09-09, on `claude/driver-instructions-invoice-fixes-1q42fb`. The four tables 0048 named
as a separate decision, decided. One migration (`0049`), **applied live**; **no schema change,
no capability, no role change and no screen change** — the only `src/` file is a test. §3 has
the rule, §7 the migration, §11 the apply record.

- **The sixth and last table family on the `for all` shape** (0006→0017, 0018→0033, 0021→0036,
  0002→0040, 0002→0048). `depots`, `vehicles`, `drivers`, `fuel_logs` — the rest of 0002's
  `apply_tenant_policy` list. **Nothing in `public` carries that shape any more.**
- **It is an escalation, not a disclosure, and that is the finding.** `drivers.user_id` is what
  `current_driver_id()` matches against `auth.uid()`, and the `daily_routes`/`jobs` policies
  narrow a driver-only member to the row it returns — so anyone who could write `drivers` could
  point another driver's row at their own login and inherit that driver's runs. Proved as
  `board2@ats.example.com`, a real board member: **1 row**. It could also rename, **retire** and
  delete the depot (every site picker filters `status = 'active'`, so one PATCH empties all
  seven) and add a vehicle and a fuel log.
- **Three reads stay open**: `drivers` (decisive — `/run` reads the caller's own row to answer
  "which run is mine", and a driver holds no `fleet.read`), `depots` and `vehicles` (the plant
  floor and the run sheet). `fuel_logs` **narrows** to `can_read_fleet()`, free because
  **nothing in `src/` reads it**.
- **A site is `admin.write`, the fleet is `fleet.write`.** `admin.write` ⊆ `fleet.write`, so
  `linkDriverLogin` keeps working; `fleet-write-gate.test.ts` pins it and was broken from both
  sides. **`drivers` is deliberately not narrowed to `admin.write`** — `createDriver` accepts a
  `user_id` on `fleet.write`, so a dispatcher can already link a login through the create form;
  that is recorded as pre-existing rather than dressed up as fixed.
- **Two of the four are empty live** (0 vehicles, 0 fuel logs), so those halves are inert today.
  Said plainly: "an empty table is not a proof". What is live is 1 depot and 2 drivers.
- Live proof, all rolled back: every board write **0 rows or 42501**, its reads unchanged, and
  **Mario Forte's own driver row still resolves** through `current_driver_id()`. The Office
  manager runs the fleet (**1 row** each) and is refused a site; the Owner adds one and links a
  driver login. Advisors **28**, the three additions being this migration's own helpers.
- 1205 tests / 74 files; **596 pgTAP assertions / 31 files**. 14 of the new proof's 27 fail
  without 0049 while the five road-reads pass in both.
- **Merged to `Prod` (`264ac38`) and `Dev` (`a57324f`)**, identical trees, clean fast-forward,
  `Prod` never force-pushed. CI green on all three jobs for runs 308 and 309, read off the logs:
  1205 tests, `== PASSED ==`, 53 migrations to a fresh Postgres 16, `pgTAP suite passed`, seed on
  top. `0049` went on the hosted project six minutes before the merge. The Vercel production
  deploy is not confirmable from here (§5), and matters least on a release that changes no screen.

## Previously: a round can no longer rewrite a customer's record
2026-09-09, on `claude/customer-record-write`. The finding the collection release deliberately
left open, closed at the owner's instruction. One migration (`0048`), **applied live**; **no
schema change, no capability, no role change and no screen change** — the only `src/` file is a
test. §3 has the rule, §7 the migration, §11 the apply record.

- **Worse than first reported, and re-probed before anything was written.** All three tables of
  a customer's record came off 0002's `apply_tenant_policy`, so a **board** could rename a
  customer, rewrite the standing driver note, **rewrite a site's address and its `access_notes`**,
  **delete the site**, and **rewrite all 471 contact emails in one statement**. The access notes
  are the sharp end: that column tells the van which door to use.
- **The fifth table family on the `for all` shape** (0006→0017, 0018→0033, 0021→0036, 0002→0040).
  Dropped, never supplemented — its USING half grants the writes too.
- **The read splits three ways.** `customers` and `customer_locations` **keep an open SELECT**,
  because a round reads the name, phone, instructions, address and access notes off its run sheet
  and narrowing them is a login that works and shows nothing. `customer_contacts` narrows to
  `can_read_customers()` — one screen reads it and it is already gated.
- **`customers.write` is the whole write set, measured.** `updateCustomerBilling` (`billing.write`)
  and the Xero contact write (`invoices.write`, on the caller's client) are a strict subset.
  `customer-write-gate.test.ts` reads the migration's role arrays back out and compares them with
  `roles.ts`, and was proved to fail from **both** sides.
- Live proof, all rolled back: every board write **0 rows**, its run sheet still **511 customers /
  446 sites**; the office manager renames and fixes the access notes **1 row** each. Advisors 25.
- 1197 tests / 73 files; 569 pgTAP assertions / 30 files.

**That open item is closed by `0049`** the same day — see Latest. Working the write set out
showed the family's exposure was sharper than this paragraph assumed: not a disclosure but a
route into another driver's runs.

## Earlier: the standing weekly collection
2026-09-08, on `claude/weekly-collection-schedule`. The owner's own description of the business —
*"Customer gives us towels weekly, we bill monthly per item collected."* The monthly half already
worked; **nothing anywhere recorded that a customer is collected at all.** One migration (`0047`),
applied live before the merge. §33 has the design, §7 the migration, §11 the apply record.

- **Three owner decisions, do not re-guess:** a **due list plus a button that creates the work**,
  **weekly on the same day each week**, and the work is **a stop on the board's run**.
- **`customers.collection_weekday` (ISO 1–7) + `collection_board_id`**, both nullable, carrying
  **no price**. Emphatically **not** a `service_agreement`: a contract's `per_item` line bills
  `standard_quantity × visits`, and since 0040 both land on the same monthly draft — a weekly
  towel contract plus the real jobs would bill the same towels **twice**.
- **A stop, not a laundry order** — the only shape the database accepts (a job with nothing
  collected has no items, and `chk_laundry_orders_assignment_delivery` refuses a round on a
  non-delivery). `/run` already offers the collection capture for `service_type = 'pickup'`.
- **The loop to money is deliberately open and the screen says so**: a captured pickup writes
  `pickups`/`pickup_lines`, which move inventory and bill nothing. What comes back is taken in at
  the counter and priced per item. **Turning a captured pickup into a priced job is the obvious
  next piece and is not built.**
- **Runs gained a tab, `/runs/collections`**, gated on `routes.write` — page *and* tab, because
  the list is of customers and a board holds `routes.read` and not `customers.read`.
  `roles.test.ts` pins that the two sets stay together.
- **`clearable` moved into `lib/actions.ts`** so a customer can be taken *off* a schedule;
  `optionalUuid` folds `""` to `undefined` and supabase-js drops it.
- 1191 tests / 72 files; 548 pgTAP assertions / 29 files. Nine migration assertions, the pgTAP
  proof and six source-sweep assertions **each proved to fail** by breaking what they guard.
  Browser: 96 assertions at 320/390/768/1440 × both themes, 0 failures.

**FINDING, `customers`-wide and pre-existing — CLOSED by `0048` the next day (see Latest).**
Probed as a real `board` login: a round could **rename a customer, rewrite the standing driver
instructions and put a customer on hold** off `/rest/v1/customers`. `customers` carries one permissive
`for all … is_member(tenant_id)` policy from 0002 — the **fifth** table on the shape this schema
has replaced four times. Guarding only the two new columns would be theatre. The remedy is its
own migration (`can_write_customers()` + four policies) and needs the write set worked out first:
the Xero push writes `xero_contact_id` as the caller, `set_records_archived` is definer, the MYOB
import is service-role.

**Still to do on the live app:** set the first collection day on `ats.coreit.com.au` — **0**
customers carry one today.

## Previously: an item code is required, and Driver visits gets a picker
2026-09-08, on `claude/require-item-code-and-visits-picker`. The owner's two follow-ups after the
four fixes below. **No migration; no schema, RLS, capability or policy change.**

- **A laundry row must name an item code** — `validateItem({ itemCodeRequired })`, refused by
  **both** `createOrder` and `updateOrder`. The price list is keyed on item codes, so a row
  without one is unpriceable; five live rows were exactly that. **Conditional on the laundry
  having an item master** (the same test `priceJob` uses before saying `no_item_code`), and the
  head count **fails open** — refusing to take laundry in is worse than an unpriced row.
- The picker's empty state no longer says *"leave it blank and pick the kind of laundry"*: that
  was the route that created the problem. The required marker is decorative — the picker holds a
  search term, not the value — and the server is the boundary.
- **Driver visits has a customer picker**, drawn only for `customers.read`, so a board/driver
  (who hold the `routes.read` the screen is gated on) load no customer list.
- 1154 tests / 70 files. Three reverts proved each guard. Browser: 40 assertions at 390/1440 ×
  both themes, 0 failures. **The 16px section overflow at 390 is `FormActions`' own `-mx-4`
  bleed** — document overflow is 0; measure the document, as the 2026-08-27 entry did.

## Owner's decisions, 2026-09-08 — what is open
Asked and answered; do not re-guess these.

- **Bag pricing: the owner sets the rates themselves.** No build. `laundry_prices.bag_price` is
  0 rows today, so **every bagged job is currently unpriceable** — correct rather than silently
  billed at the piece rate, but it needs their numbers (LJ00023's hand-typed charge suggests
  $40/bag). Affected live: LJ00022 (4 bags), LJ00019 (2 bags).
- **Wanted next, in their words:** customer email go-live, Xero connection, contracts/rate cards.
  Two of the three are **configuration only they can do** (Resend DNS + Vercel env vars; Xero
  credentials); contracts are **built and unused** (0 service agreements). Assess before building.
- **Leaked-password protection is OFF and only the owner can turn it on.** It is an auth-config
  change on the Supabase project, not a database one: `api.supabase.com` and the project host
  are both refused by this environment's network policy (403 to CONNECT), so no session here can
  reach it. Dashboard → Authentication → Policies. It is the 28th advisory; the other 27 are the
  documented permission helpers.
- **Dev catch-up** was asked for and is outstanding.
- **Weekly collections: done** (see Latest). What is still open under it is the *money* half —
  turning a captured pickup into a priced laundry job — which is deliberately not built.

## Before that: four reports from the deployed app, fixed
2026-09-08, on `claude/driver-instructions-invoice-fixes-1q42fb`. **No migration; no schema, RLS,
capability, policy or route change** — `git diff` over `supabase/` is empty. §18 has the entry.

**Two of the four were named in words this codebase does not use, and were put to the owner:**
*Template Invoice* = the **"Create last month's invoices"** run; *Charge By Customer* = a
customer's own **laundry prices**. Do not re-guess these.

- **Driver instructions.** Three columns, two of which reached no round-facing screen:
  `special_instructions` on the job was selected and dropped, and `customers.special_instructions`
  (the standing "gate code 1234") was not in `DAY_JOB_COLUMNS` at all. `driverInstructions` +
  `DriverInstructions` is now one rule and one labelled block on My Runs, the driver job page and
  `/run` — which also renders `customer_locations.access_notes` for the first time ever.
- **Month-end run.** Reported *"no approved job was waiting"* when four jobs sat in
  `awaiting_review`; `describeWorkAwaitingApproval` names them and the next action. **Seven reads
  in it named no tenant and all seven feed writes**, including the jobs it bills — zero blast
  radius on one tenancy, total on two. `month-end-run.test.ts` guards it (different *shape* from
  `tenant-scoped-reads.test.ts`: keyed on a period, not a posted id).
- **Charging.** `LJ00022` is 4 bags of `T22` at $0.24 **a piece** → the pricer billed **$0.96 for
  four bags of towels**. `billableMeasure` carries `pieces` and `bags` separately; a bag measure
  is priceable only by a bag rate. Every unpriced row now carries a reason
  (`no_rate` / `no_bag_rate` / `not_measured` / `no_item_code`).
- **Customer view.** `/orders` picker capped at 200 of 511 → six of the nine customers with jobs
  unpickable, and a `<select>` with no matching option silently posted `customer=""`, dropping
  the filter. Raised to `CUSTOMER_LIMIT`, filtered customer always an option, `/jobs` gained a
  customer filter, both history cards now count.
- **1141 tests / 69 files** (was 1104/66); `verify` green. **Eight reverts proved each guard
  catches its defect.** Browser: 72 assertions at 320/390/768/1440 × both themes, 0 failures,
  harness proved non-vacuous.
  - The commit message and the first draft of §18 say **1131/68**: a count taken before the last
    two test files landed, and never re-read because the `verify` afterwards was checked only for
    `== PASSED ==`. CI printed the true figure. Read a gate's output, not its verdict.
- **Merged to `Prod` (`fc33624`) on 2026-09-08**, clean fast-forward, never force-pushed. CI run
  292 green on all three jobs, read off the logs. Nothing to apply — no migration. `Dev` is now
  one release behind and wants a catch-up merge.
- **Not verified behind the auth gate** — no Supabase credentials here and `*.supabase.co` is
  refused by the network policy. Live facts came from the Supabase MCP. The §18 entry ends with
  the five things to press on `ats.coreit.com.au`.
- **Trap re-learned:** `git checkout -- <file>` to undo a one-line revert took the whole file
  with it, and does nothing at all on an untracked one.

## Previously: the UI/UX review against `ui-ux-pro-max`, answered in the token layer
2026-09-06, on `claude/app-ui-ux-redesign-145aay`. No migration; no schema, RLS, capability,
policy or route change. `docs/UI-REVIEW-2026-09-06.md` is the record; §10b has the rules; §18 the
entry.

- **Palette and fonts kept**, against the skill's navy + Inter recommendation: the YSM Hub
  language is the point (§10b), and the Instrument Sans *latin* subset carries `tnum`, so
  `tabular-nums` aligns money columns. (First font check read the wrong subset — re-fetched.)
- **Tailwind v4 preflight sets no `cursor: pointer`** — every button/summary/checkbox label was
  inert to a mouse. One base rule in `globals.css`, plus `touch-action: manipulation`,
  `scroll-padding` on `html` (focus never under the sticky header/`FormActions`), shared motion
  tokens (`--default-transition-*`, `--ease-enter`), and the `select-chevron` utility replacing a
  `#6b7280` data URI (the last raw hex in a component).
- **Components**: `active:` on every `Button` variant, spinner + `aria-busy` on `SubmitButton`,
  new `PasswordInput` with a show/hide eye on all four password fields, `StatusBadge` dot,
  header controls 44px, `dvh` everywhere `vh` was.
- **Measured**: gallery at 320/375/768/1024/1440 and login at 375/1440, both themes — all clean;
  harness proved non-vacuous by removing rules. 1104 tests unchanged; `verify` green.
- **Deferred**: nine files with arbitrary `text-[…px]` sizes, an error-summary pattern,
  `viewport-fit=cover`. Toast auto-dismiss deliberately not adopted.
- **Not opened behind the auth gate** — no Supabase credentials here.
- **Second pass the same day — depth and motion**, after the owner said the pages looked flat.
  Same palette and fonts; shadows now read `--shadow-ink`/`--shadow-k` per theme (black at 2.5×
  in dark), `surface-card` on cards, `raised` on solid buttons, `lift` on linked stats and quick
  actions, `page-enter` stagger on `<main>`, `animate-float` on the sign-in panel. Measured with
  `depth.mjs` — all clean; first run was vacuous because the **old `next start` still held port
  3000** (`ss` is not installed here, so "port free" lied). Kill with `pkill -f 'next-serve[r]'`.
- **Third pass: the deferred off-scale sizes are done** (23 sites → `text-sm`/`text-lg`), and the
  MYOB import screen — hand-rolled square buttons, a Plantline callout — is on `Button`/`Notice`.
  Owner's call on the rest of the deferred list: parallax/tilt/shimmer stay out ("leave it").
- **Merged to `Prod` (`e373929`, PR #64) on 2026-09-07**, CI green on all three jobs (run 281).
  **`Dev` brought up to it (`7c749e4`) — but `Dev` is Prod *plus* PR #60/#61**, the route
  boundaries and the guarded Cancel run, which were merged into Dev on 2026-09-01 and have never
  reached Prod. Closed the same day by PR #66 (`b206ccf`): the boundaries are live and the trees
  are level again. Dev's own CI (run 282) is green on all three jobs.

## Previously: the last unguarded destructive action, and the route boundaries
2026-09-01, on `claude/ux-essentials-fixes-h2tq5i`. **No migration, no server action changed** —
`src/app` and one new shared component. Two findings from `docs/UX_ESSENTIALS_AUDIT.md` (the audit
itself is documentation-only on PR #60 and is deliberately not in this branch).

- **"Cancel run" (`/routes/daily/[id]`) was the only one-tap destructive control left.** Now
  `ConfirmSubmit`, like the other 40+. The copy names the run and says what happens to its stops —
  checked against `resolveRun` (which excludes `cancelled` from find-or-create) and against the
  page's own button-hiding, not assumed. **No reason field**: `setRouteStatus`'s schema strips what
  it does not name, so one typed here would be collected and dropped.
- **There were no route boundaries at all** — zero `error.tsx`/`not-found.tsx`/`global-error.tsx`,
  so all 18 `notFound()` calls landed on Next's bare page. Now a root trio and an `(app)` pair, the
  second so the rail and header survive a failure and there is somewhere to click. §6 has the
  reasoning.
- **Three rules to keep**: the error is never rendered (only `digest`, as a support reference);
  `not-found` says "does not exist" and never hedges toward permission; `global-error.tsx` is
  inline-styled and depends on no stylesheet, font or theme class.
- `verify` green. Baseline `verify` was run **before** any edit and also passed, so nothing here is
  standing on an already-red gate. `/_not-found`'s prerendered HTML was read back; the gallery
  section was screenshotted at 390 and 1280, light and dark, with no horizontal overflow.
- **`global-error.tsx` has not been seen rendering.** It needs the root layout to throw, which no
  local run produces. Compiled and typechecked only — say that, do not upgrade it.
- **Live on `Prod` since 2026-09-07** (`b206ccf`, PR #66, CI run 288 green). The first `Dev` → `Prod`
  merge since 2026-08-26; `Dev` and `Prod` hold identical trees again.

## Previously: the §23 sweep — 13 sites, not 345
2026-09-01. No migration. §23 had claimed ~345 unfiltered reads since August; the number that
matters is **13** — a read in a `"use server"` module keyed on an id **posted from a form**, with no
tenant filter. All now carry `.eq("tenant_id", session.tenantId)`.

- **~274 "unfiltered" counts display reads** — correct for 10 of 11 roles, and a platform admin is
  *allowed* to read across laundries. The hazard is **mixing** (a read feeding a write), not
  disclosure.
- **"12 unfiltered writes" was nearly all false positives**: ids derived from an already-filtered
  read are safe (`prices/actions.ts`), and `orders/actions.ts` is filtered and says so in a comment.
- **Two of the 13 were real data hazards**: `duplicateAgreement` and the route-template copy did
  `select("*")` by posted id and spread it into an `insert` — another laundry's row copied in.
- **Blast radius today is zero** because there is one tenancy. This is for the two-tenant case.
- `tenant-scoped-reads.test.ts` guards it, proved non-vacuous twice. 1104 tests / 66 files.
- **`tsc` caught the guard's typing where vitest did not** — `noUncheckedIndexedAccess` vs regex
  groups. Non-vacuity re-proved after the fix.

## Also: the credit note is NOT yet confirmed live — I got that wrong
I recorded "confirmed working by the owner" from a one-word reply. Wrong: the owner had confirmed
the **Vercel deploy**. `credit_notes` is 0 rows and `audit_logs` has no `credit_note` entry ever,
and `recordAudit` only runs after the RPC succeeds — so no credit note has ever been created here.
§18 carries the correction and the browser check is outstanding again.

## Previously: the credit note is on the invoice's GST model
2026-09-01, on `claude/repo-branch-prod-review-2dn2sc`. One migration (**`0046`**), one function;
no table, no column, no policy, no capability, no row changed. **Applied live already** as
`20260901084855` — before the code merges, which matters here rather than being convention: the
action calls the function, so code-first would make every credit note fail and then delete itself.

- **The bug:** `0043` made an invoice line GST-**inclusive**; `createCreditNote` went on computing
  `tax = amount × gst_rate` in app code. Offsetting a $72.70 line took **$66.09** typed, and
  crediting $72.70 produced a **$79.97** credit note.
- **The fix is the mechanism.** `recalculate_credit_note()` is the twin of `recalculate_invoice()`,
  so the GST model has one home for both documents. Copying the formula into the action would have
  fixed the numbers and kept the shape that caused it — 0043 changed the invoice function and
  *could not* reach a rule living elsewhere.
- The header now follows its own lines (it never did), `taxable` is asked rather than assumed, and
  a failed line or total deletes the credit note rather than leaving one reading $0.00.
- **0 credit notes existed on the project**, so nothing stored was re-interpreted.
- **532 pgTAP assertions across 28 files** (was 521); §7's count line updated with it — I missed
  it on the first pass, which is the drift the Stop hook exists to catch. 1101 unit tests
  unchanged. Reverting the function to the exclusive model fails **5 assertions by name**.
- **`run-db-tests.sh` caught my `plan(27)` against 28 run** — the check earning its place.
- Proved live as real sessions: a **board**'s call moved **nothing**; Owner and Office manager both
  got 72.70/6.61/72.70. Rolled back, counts unchanged, advisors 23.
- **Confirmed working on `ats.coreit.com.au` by the owner** (2026-09-01) — a person issuing a real
  credit note, which is the one check no session here could do. The database half was proved from
  the container; the screen half is the owner's pass.

## Also 2026-09-01: two stale figures corrected, and the dependency group decided
- **§7 read 521 assertions and §11 called `0045` the ledger's last entry.** Both stale from my own
  0046 commit an hour earlier: it is **532 across 28 files**, and `0046` (`20260901084855`) is the
  last entry. Found by checking the docs against the live project, not by the Stop hook.
- **PR #53 (the dev group) closed, its safe third taken.** TypeScript 7 and ESLint 10 **re-tested**
  and both still fail identically — TS 7 from the *nested* typescript-eslint in
  `eslint-config-next` (so no root override lifts it), ESLint 10 in `addDeclaredGlobals` before any
  rule runs. New and worth watching: TS 7's error now names typescript-eslint#10940, which tracks
  **TS >= 7.1**, so the blocker is upstream and versioned. `@types/react-dom` 19.2.5 taken — one
  package moved, none added or removed, gate green on a clean `npm ci`.
- **Lockfile caveat worth carrying:** that bump also dropped `libc` from Next's four optional Linux
  SWC binaries, because this container's **npm 10.9.7** is older than whatever wrote them. Not a
  correctness problem (`os`/`cpu` still gate them), it oscillates with whoever runs npm, and it was
  deliberately not hand-edited back. §10a has it. **Package sets are the right measure of a bump and
  are blind to field-level rewrites** — the sharper half of that lesson.

## Previously: the GST proof landed, and thirteen labels corrected — merged and live
2026-09-01, **merged to `Prod` (`6ce65e0`, PR #54) and `Dev` (`4be9be4`)**, identical trees with
`Dev` **0 behind**, CI green on all three jobs for both (runs 256 and 257, read off the log rather
than the status). **No migration** — `git diff` over `supabase/migrations/` is empty and the live
ledger's last entry is still `0045_supplier_contact_details`, so **nothing is outstanding for the
hosted project**. Came out of auditing all 49 branches against `Prod`.

- **All 49 branches reconciled.** 45 fully in `Prod`; 3 held back by decision
  (dependabot PR #53's blocked TS 7 / ESLint 10 pins, `feature/job-billing-workflow`,
  `claude/phase-6-build-0yybvq`); 1 partly unlanded. All 49 repo migrations are applied live.
- **`Prod` has six root commits.** 19 branches share **no merge base** with it, so
  `git diff Prod...branch` fails on those — and fails *silently* if stderr is dropped, reporting
  zero files and making a branch look absorbed when nothing was compared. Compare those file by
  file. This is the single most useful thing to know before auditing this repo again.
- **Landed `supabase/tests/gst_inclusive.test.sql`** from
  `claude/code-review-requirements-ns6bav` — the only proof anywhere that calls
  `recalculate_invoice`. **521** assertions across 28 files, from **504** across 27. Non-vacuous:
  reverting the function to 0006's exclusive shape fails 7 of its 17.
- **Fixed thirteen "before GST" labels**, not the two first reported. A charge amount reaches an
  invoice line unchanged and a line amount is GST-inclusive since 0043. `/reports` was printing
  the *same number* under "ex GST" and "inc GST" — live, that read $150,562.97 where the truth
  is $150,552.61. It is derived as `total − tax` now and `subtotal` is out of the query.
- **`gst-labels.test.ts`** sweeps `src/` for the claim, in the `one-door.test.ts` pattern, and
  was proved to catch a reinstated label.
- **Count pgTAP assertions with `ok <n> - `, never `grep -c '^\s*ok '`.** pgTAP's function is
  named `ok`, so psql prints an `ok` column *header* above every result and the line count reads
  53 too high (521→574, 504→557). I shipped the inflated figure once before catching it; §7 has
  the rule.
- ~~Still open: invoices GST-inclusive, credit notes adding GST on top.~~ **Closed by `0046`** —
  see the section above. The `Amount (ex GST)` label really was correct; the model under it was
  the thing to change.
- **Not opened behind the auth gate** — no Supabase credentials here. Check Reports on
  `ats.coreit.com.au`: the ex-GST and inc-GST stats should now differ by the GST between them.
- **The Vercel *production* deploy was never confirmed from a session — a tooling limit, not a
  configuration one.** A **PR's** statuses are readable (`pull_request_read` → `get_status` gave
  Vercel *Ready* on #54 and #55), but a PR head is the feature branch, so that is always the
  **preview**. Production deploys from `Prod`, whose commit is no PR's head, and for a plain ref
  `get_commit` carries no statuses and nothing lists check runs. **Do not "fix" `github.silent`
  for this** — it is already `false` and the status was observed on `cc7da9f`; two changelog
  entries mis-attribute the gap to §5, which records the opposite (two others state it right).
  Read the dashboard.

## Previously: the MYOB contact card is in — merged and live
2026-08-27, **merged to `Prod` (`15a4188`) and `Dev` (`9fb7968`) on 2026-08-28**, identical trees,
CI green on all three jobs for both. Nothing left to apply: `0045` went on the hosted project
before the merge and is still the ledger's last entry. Owner sent
`MYOB_Contacts_Full_Details.xlsx` — 640 active contacts, 37 columns — to go "into contacts", linked
to codes. One migration (**`0045`**), nine nullable columns on `suppliers` + one guard. §32 has the
field mapping.

- **The app held almost none of it.** Before: **0** customer ABNs, **0** addresses,
  `customer_contacts` empty, `customer_locations` 3 rows, **1,515 bills with 0 coded**.
  After: **397 / 443 / 471 / 446**, and **1,347 bills coded**.
- **The "codes" are the `Category` column and it is on suppliers only** (177/177, zero customers) —
  a supplier *expense* account, not a customer income account. All 52 codes resolved exactly.
  `suppliers.expense_account_id` + `guard_supplier_expense_account` (no heading, no other laundry's
  account, `on delete set null`).
- **448/449 customers and 189/191 suppliers matched by name.** Every live-only record is an
  inactive one the export deliberately omits. 2 new suppliers created; `Test Jay CT` deliberately
  not (the owner had that test data deleted on 26 Aug).
- **Not written, on purpose:** 3 ABNs that fail the ATO check digit (would make those records
  un-editable), 1 malformed email, and all balances / `AvgDaysToPay` (double-counts the 648
  invoices; observed behaviour is not agreed terms).
- **`/suppliers/[id]` is new** — read-only contact card + default account + that supplier's bills.
- **Watch out: `board1@`…`board4@ats.example.com` hold NO membership**, so probing as one reads 0
  of everything whatever the policies say. CLAUDE.md's 27 Aug entry says otherwise. The real
  `board` member is `marsy.forte69@gmail.com`.
- 1098 tests, 557 pgTAP assertions (unchanged — no new policy). `verify` green.
- **Not opened behind the auth gate.** Check Money › Suppliers › `Simba Global` shows Bayswater
  North, Jill La Pira, account `5-1000 Towel Purchases`.

## Previously: the prices are actually in the list
2026-08-27. Owner, three words: *"YOU HAVENT ADDED PRICE"*, with `MYOB_Items_Register.xlsx`
attached. Fair — the work below built the screen and left the list empty, so all 140 rows read
"No price set". **No migration.**

- **`laundry_prices` is 0 → 117 rows live.** Every active sellable item with a MYOB selling price.
- **Converted, not copied.** 111 of the 119 priced items state their price GST-**exclusive**; a
  list rate is GST-**inclusive**. Copying verbatim would have cut every rate by the GST.
  `seedPriceFromItem` grosses up through `lineRateFromItem` on `tenants.gst_rate`.
  **`T40` 0.40 exclusive → 0.44 — the exact charge frozen on `LJ00012`.**
- **`fillPricesFromItems` is the repeatable path**, offered on the screen in a notice that counts
  what it would fill. It writes only where there is no row: safe to press twice, never undoes a
  re-rate.
- Proved as real sessions (rolled back): Owner reads 117 / re-rates 1 row, Office manager 117,
  board **0**. First non-vacuous proof of `can_read_pricing()` — the table used to be empty.
- 23 sellable items stay unpriced: MYOB has no price for them either.

## Previously: the laundry price list is keyed on the item code
2026-08-27, branch `claude/laundry-price-item-codes-0dh46d`. Owner: *"under Laundry price add all
the Item Codes and remove existing data so when owner or manager update it should reflect live in
draft invoice, invoice everywhere itemcode are linked, also provide option to add new itemcodes."*
**No migration; `git diff` over `supabase/` is empty.** CLAUDE.md §31 holds the design, §31a the
propagation rules.

- **The tier already existed with no entry point.** `laundry_prices.item_id` since `0032`, read by
  `priceJob` through `itemPriceListFor` — and both price screens rendered the nine `ITEM_TYPES` and
  never wrote an item row. Live table: **0 rows on the whole project**.
- **The cost is in the data**: `T22`/`T38`/`T40` are three items all named "Towels - Black",
  differing only in price, because with no usable list the rate went into the code.
- **"Remove existing data" removed nothing** — the nine categories were a property of the screen and
  the table was already empty. Say so; do not let a later reader think a deletion failed.
- `liveItemRate` puts the list in front of `items.sell_price` in both places an item becomes money
  (job Charges card, invoice line composer). A **list** rate is taken verbatim, never grossed up.
- **A frozen charge does not move, draft invoice or not** — `guard_job_charge_snapshot` as `0044`
  left it. The screen says so; the remedies are re-price before approving, or take the job off the
  draft.
- 1080 unit tests (was 1050), 504 pgTAP assertions unchanged. `verify` green.

### Verified
- **Browser**: 78 assertions at 390/1440 and 320/390/768/1440 in both themes — 0 failures, 0 console
  errors, 0 overflow inside the section, nothing under 36px. Harness proved non-vacuous.
- **Live probe, rolled back**: board reads 0 prices and is refused both inserts (42501); Owner
  prices T22 (**1 row**), adds an item code, duplicate-for-one-item refused, two items in one
  category both accepted; Office manager reads 3 and re-rates 1 row; board still reads 0 prices and
  **1** of the new item (0040's open SELECT holding). Nothing survived.
- **Measuring found three defects reading did not**: a priced row saying "No price set"; duplicate
  DOM ids across two tables on one page; an 18px-wide GST hit area from `sm` up.
### Shipped
**Merged to `Prod` (`9c3abab`) on 2026-08-27**, clean fast-forward, never force-pushed. CI green on
all three jobs — Verify (1090 tests / 64 files), Security, and the DB job (504 pgTAP assertions
across 27 files, + seed). No migration, so nothing to apply. `Prod` moved twice mid-flight and was
merged in both times; only the two docs ever conflicted.

### Not done — needs a browser and the owner
1. **Open Money › Laundry prices on `ats.coreit.com.au`, price `T22`, take a job in for it and press
   Price this job.** The charge should carry the rate just set. Nothing here proves that end to end.
2. `T22`/`T38`/`T40` can now collapse to one code with three customer prices. Touches frozen
   charges — a decision, not a repair.

## Previously: the customer picker offers the customer database
2026-08-27, branch `claude/laundry-creation-customer-db-3tp9d1`. Reported from the deployed
app: *"Customer doesn't pick up when we create new laundry from customer database."*
**No migration; `git diff` over `supabase/` is empty**, no role gained or lost anything.
§6 holds the rule, §11 the live state.

- **One clause.** The job form's picker narrowed to
  `.in("status", ["active","prospect","on_hold"])` while the Customers screen listed all five
  statuses and `createOrder` checked none. The MYOB import had left **508 of 511** customers
  `inactive`, so the search box found **three** of five hundred — and said nothing.
- **The picker was the only refusal.** `createOrder` filters tenant + `deleted_at` only, and
  the top-up read fetches a customer it is *handed* whatever its status — which is why
  **New job** from a customer's own record always worked. That is why nobody spotted a filter.
- **The rule is now `lib/domain/customers.ts`**, pure and tested: `isPickableCustomer` (all but
  `archived`) and `customerStatusNeedsSaying` (badge anything not `active`). A rule inside a
  `.from()` chain is one no unit test can reach — `form-data.ts` imports `next/headers`.
- **Cap 500 → 1000.** Widened, the list is 511, so the old cap sat *inside* a real customer
  base — eleven at the end of the alphabet would have been unfindable. 157 kB, measured.
- **`Showing 12 of 14`** — the results list drew twelve and threw the total away. Harmless at
  three customers, not at 511.
- **Pre-existing defect found by measuring:** the "different delivery address" checkbox was
  hand-rolled — 16px box, 36px row, `border-strong` (1.42:1). Now `Checkbox`'s skin in a 44px
  label. It survived because **`JobForm` had never been in `/design-preview`**; it is now.
- **The data half was released by somebody else mid-investigation.**
  `reactivate_tenant_records()` ran at 05:31 UTC → **451 active / 60 inactive**. So the symptom
  went away by that, not by this commit; the code defect still hid the 60 and, past 500, eleven
  more. **Nothing in `src/` can release an import** — 0024's functions are service-role only.
- Proved as a real session (`cmignone219@gmail.com`, `operations_manager`): old clause **451**,
  new clause **511**, **60** badged. 1060 tests, 30 browser assertions, `verify` green.
- **Not opened behind the auth gate** (no Supabase creds here). Next: on `ats.coreit.com.au`,
  Take in laundry → search an inactive customer → expect an *Inactive* badge and a saved job.
- **Merged to `Prod` (`bc4fa45`)**, clean fast-forward from `1cbc31b`, never force-pushed. CI
  green on all three jobs; no migration, so nothing to apply. **`Dev` is level as of
  2026-08-27** — it carried no non-merge commit Prod lacked, so bringing it up was purely making
  its tree match, which it now does byte for byte. The standing drift the earlier note describes
  is closed rather than merely smaller.
- **Trap, the other way round:** Verify looked stale at `in_progress` for "thirteen minutes"; it
  actually ran 70s. This container's clock had barely moved. Check elapsed time against the
  runner's own timestamps, and remember the job log 404s while a job is genuinely running too.

## Also today: the import hold released, and the People list is real
2026-08-27, branch `claude/user-creation-by-role-bre21j`. All **live data**, no migration and
no code change — `git diff` over `src/` and `supabase/` against `Prod` is empty. The §18
entries hold the detail; this is the state to start from.

**Adelaide Towel Service now looks like a business rather than a sandbox:**
- **451 customers active** (was 2). The MYOB import of 2026-08-13 deliberately held every
  imported record `inactive` (0024) and nobody had flipped it back; the job form's picker
  correctly filters inactive customers out, so it offered 2 of 510. Replayed each row's
  *recorded previous status* — **60 customers and 4 suppliers stayed inactive** because they
  were already inactive in MYOB. **188 suppliers** released the same way.
  `import_activation_state` is now **empty**; that table has nothing left to say.
- **8 memberships, all real people.** Angelo Mignone (Owner), Christian Mignone (Manager),
  Mario Forte (Board 1), `board2@`–`board4@ats.example.com` placeholders, and darshan@/jay@
  (Owner + platform admins). **No `@roles.example.com` profile holds a membership.**
- **4 rounds, every one linked to a login that holds a membership.** Board 1 signs in as Mario
  Forte, whose `drivers` row is linked too — a board is the round, a driver is the person.
- **`TESTBOARD` and `board@roles.example.com` are deleted**, board row and login. Safe because
  the reference sweep was empty; the two other test profiles kept their logins because
  `audit_logs.actor_id` named them on 10 rows.

**Two things still open, both flagged to the owner:**
- ~~**The shared profile password is in `scripts/role-profiles.mjs`, a committed file in a public repo**~~ **Closed 2026-10-18: the constant is gone; the runner requires one supplied**, and
  11 test logins still exist under it. None can reach anything now (no memberships), so nothing
  is exposed — but the constant belongs in the environment. `owner@roles.example.com` held
  `super_admin` on the real laundry under that password until today.
- `scripts/role-profiles.mjs` still lists a `board` profile, so `npm run seed:roles` would
  recreate the deleted login. `role-profiles.test.ts` pins that list against `ROLES`, so
  removing it is a code change with a test behind it.

**Method that kept paying off:** every live change was rehearsed in a transaction ending in
`raise`, read back to prove the rollback, then applied behind assertions — and read back **as
real sessions**, because a policy refusing a caller writes zero rows in silence.

**Nothing today was verified in a browser.** This container's network policy refuses both
`ats.coreit.com.au` and `*.supabase.co` (403 to CONNECT — an org rule, not retryable). Worth
checking in the app: sign in as Mario and see Board 1's day; open a new job and see 451
customers in the picker.


## Previously: a login can be created with a password, not only invited
2026-08-27, branch `claude/user-creation-by-role-bre21j`. Owner: *"allow in settings to
create user with Password as well like ysm-hub has."* Adopted from `ysm-prog/ysm-hub`'s
`api/create-staff.js` (cloned to `/home/user/ysm-hub`). **No migration; `git diff` over
`supabase/` is empty**, no role gained or lost anything. §10c holds the design.

## Who to probe as, now the test profiles are gone
No `@roles.example.com` profile holds a membership, and neither does `board1@ats.example.com` —
deliberately, by the session whose entry is *"The rounds get their memberships back, and Board 1
becomes a person"*: `owner@roles.example.com` held `super_admin` on the real laundry under a
password committed to a public repo. So §3a's "sign in as each role" no longer works here.

Probe as these instead — all three confirmed to hold their memberships after that cleanup:
- `angelo@adelaidetowelservice.com.au` — `super_admin`, **not** a platform admin, so it tests
  `has_role()` rather than `is_platform_admin()`.
- `cmignone219@gmail.com` — `operations_manager`.
- `board2@ats.example.com` (or `board3`/`board4`, or `marsy.forte69@gmail.com`) — `board`, the
  role that should be refused.
