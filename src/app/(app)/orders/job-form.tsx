"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Field, FormActions, Input, Select, SubmitButton, Switch, Textarea, useFieldControl,
} from "@/components/form";
import {
  Badge, ButtonLink, CONTROL, Eyebrow, FormSection, Notice, SELECT_CHEVRON, StatusBadge, cx, humanise,
} from "@/components/ui";
import {
  Building2, CalendarClock, Check, Minus, Plus, Search, Shirt, Truck,
} from "lucide-react";
import { ItemPicker } from "@/components/coding-pickers";
import { CustomerEssentials, FormDisclosure } from "@/app/(app)/customers/customer-form";
import {
  DELIVERY_WINDOWS, DELIVERY_WINDOW_LABELS, ITEM_TYPES, ITEM_TYPE_LABELS,
  ORDER_PRIORITIES, PRIORITY_LABELS, QUANTITY_TYPES, QUANTITY_TYPE_LABELS,
  ITEM_OWNERSHIP, ITEM_OWNERSHIP_LABELS, RECEIVED_VIA_LABELS, defaultOwnership, summariseItems,
  initialDeliveryRequired, initialReceivedVia, isBlankItem, kindForPickedItem, receivedViaOptions,
  type ItemOwnership, type OrderItemInput, type ReceivedVia,
} from "@/lib/domain/laundry-orders";
import { carriedDate, stepQuantity } from "@/lib/domain/intake";
import {
  carriedBooking, carriedDelivery, carriedItems, carriedLots, carriedUuid, carriedVia, carryAnswers,
  TAKE_ANOTHER_FIELD, TAKE_ANOTHER_VALUE,
} from "./carry";
import { MAX_LOTS, describeLots, lotPricing, readLotCount, stepLots } from "@/lib/domain/lot-booking";
import { customerAnswerUse, dateAnswerApplies, type IntakeTickets } from "./intake-tickets";
import { money } from "@/lib/format";
import type { IntakeQuote } from "./intake-actions";
import type { IntakeDefaults } from "@/lib/orders/intake";
import { customerStatusNeedsSaying } from "@/lib/domain/customers";
import { businessToday, toZonedDate } from "@/lib/domain/timezone";
import type { LaundryOrder } from "@/lib/db/types";

/**
 * Taking laundry in, on one screen.
 *
 * A dedicated page rather than a modal, matching the Customers module and the
 * flat design system, which has no overlays. The target is thirty to sixty
 * seconds for the common job, so the order of the page is the order of the
 * conversation at the counter: who is this, what did they bring, when do they
 * want it, anything unusual.
 *
 * Everything that can be a default is one: today's date, a driver pickup,
 * delivery back to the customer, normal priority, one empty laundry row ready to
 * fill. Neither the time of receipt nor a pickup time is asked for at all — the
 * first is the moment the job is being taken in, so the server stamps it, and
 * the second was a field nobody ever read. The two branching questions — how it
 * arrived, and whether we deliver it back — *render* their extra fields rather
 * than hiding them, so nothing that is out of play is still in the post.
 *
 * The laundry rows post as JSON in one hidden field: the compose-locally,
 * commit-once shape the dispatch planner and the contract wizard already use,
 * which keeps a repeating group out of FormData index games and lets the server
 * validate one well-formed list.
 */

export type JobCustomer = {
  id: string;
  customer_number: string;
  business_name: string;
  trading_name: string | null;
  phone: string | null;
  billing_email: string | null;
  /**
   * `active`, `prospect`, `on_hold` or `inactive`. Shown wherever it is not
   * plainly `active`: the picker offers every one of them — which is what the
   * database has always accepted — so the counter has to be able to see that
   * the business they are about to take laundry in for is on hold.
   */
  status: string;
  billing_address: string | null;
  delivery_address: string | null;
};

export type JobDriver = { id: string; full_name: string };
export type JobStaff = { id: string; label: string; role: string };

/**
 * A job the form is being *started* from rather than editing.
 *
 * Today that is a collection a driver captured on `/run` (0050): the customer,
 * how the laundry arrived, who collected it and what was counted at the door,
 * carried onto the ordinary form so the counter confirms it and presses Save.
 *
 * Deliberately **not** an `order`. Passing a half-built `LaundryOrder` would put
 * the form into editing mode — it would post an `id` and call `updateOrder` — so
 * the two are separate props and only one of them is ever set.
 */
export type JobSeed = {
  received_via: string;
  pickup_date: string | null;
  pickup_driver_id: string | null;
  /** The collection this job is taken in from, posted back as the link. */
  source_pickup_id: string;
};

type ItemRow = {
  key: number;
  /** The item master row, or "" for a row entered as a bare kind of laundry. */
  itemId: string;
  itemType: string;
  customDescription: string;
  quantityType: "exact" | "bulk_lot";
  exactQuantity: string;
  bagCount: string;
  estimatedQuantity: string;
  notes: string;
  /** Rental or Own (0051). "" only on an edited row that never had an answer. */
  ownership: ItemOwnership | "";
};

const QUICK_CREATE_FORM = "job-customer-quick-create";

/** How many search results are drawn at once. The rest are counted, not hidden. */
const RESULT_LIMIT = 12;

function blankItem(key: number): ItemRow {
  return {
    key,
    itemId: "",
    itemType: "towels",
    customDescription: "",
    quantityType: "exact",
    exactQuantity: "",
    bagCount: "",
    estimatedQuantity: "",
    notes: "",
    // A row naming no item is the customer's own laundry until an item says
    // otherwise — `defaultOwnership` re-answers the moment one is picked.
    ownership: defaultOwnership(null),
  };
}

/** Stored or prefilled rows, as the form's own. */
function rowsFrom(items: readonly OrderItemInput[]): ItemRow[] {
  return items.map((item, index) => ({
    key: index,
    itemId: item.item_id ?? "",
    itemType: item.item_type,
    customDescription: item.custom_description ?? "",
    quantityType: item.quantity_type === "bulk_lot" ? "bulk_lot" : "exact",
    exactQuantity: item.exact_quantity == null ? "" : String(item.exact_quantity),
    bagCount: item.bag_count == null ? "" : String(item.bag_count),
    estimatedQuantity: item.estimated_quantity == null ? "" : String(item.estimated_quantity),
    notes: item.notes ?? "",
    // A stored answer wins; a row from before 0051 is left unanswered rather
    // than guessed at, so saving an old job does not invent a fact about it.
    ownership: item.ownership === "rental" || item.ownership === "own" ? item.ownership : "",
  }));
}

/** One blank row nobody has touched — the only list a prefill may replace. */
function untouched(rows: readonly ItemRow[]): boolean {
  return rows.length === 1 && !rows[0]!.itemId && !rows[0]!.exactQuantity.trim()
    && !rows[0]!.bagCount.trim() && !rows[0]!.notes.trim();
}

/** "" → absent, so an untouched number field is not posted as zero. */
function numberOrNull(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function JobForm({
  action, customerAction, customers, drivers, staff,
  order, items, seed, catalogue = [], defaultCustomerId, defaultReceivedDate,
  defaultDueDate, defaultCollectDate, defaultDelivery, defaultReceivedVia,
  defaultPickupDate, defaultPickupDriverId, defaultRows, returnPath,
  entryReceivedVia, intake, lotPrice, defaultBooking, defaultLots, defaultLotNotes,
  madeThisSession,
}: {
  action: (formData: FormData) => Promise<void>;
  /** The existing `createCustomer` action — this module adds no customer flow. */
  customerAction: (formData: FormData) => Promise<void>;
  customers: JobCustomer[];
  drivers: JobDriver[];
  staff: JobStaff[];
  order?: LaundryOrder;
  /**
   * The laundry rows to start from: the ones stored on the job being edited, or
   * the ones a collection seeded. `LaundryOrderItem` is assignable to this, so
   * the edit page is unchanged — what the shape drops is `id` and `order_id`,
   * which a row that does not exist yet has neither of.
   */
  items?: OrderItemInput[];
  /** Set only when starting a job from a collection; never alongside `order`. */
  seed?: JobSeed;
  /**
   * The laundry's item master, code-first. Empty for a laundry that has not set
   * one up, which is why the kind-of-laundry select stays.
   */
  catalogue?: Array<{
    id: string; item_code: string | null; name: string;
    description?: string | null; laundry_category: string | null;
    /** Only to default the Rental / Own toggle — never read as a price. */
    rental_price?: number | string | null;
    /** The usual price, shown in the picker to a role that may read prices (brief 3.5). */
    list_price?: { unitPrice: number; bagPrice: number | null; taxable: boolean } | null;
  }>;
  defaultCustomerId?: string;
  /**
   * The received date a refused save came back with (`?received=`), so a job
   * entered for an earlier day does not come back reading today.
   */
  defaultReceivedDate?: string;
  /**
   * The return dates a refused save came back with (`?due=`, `?collect=`), so a
   * promise the counter chose is not replaced by the computed default.
   */
  defaultDueDate?: string;
  defaultCollectDate?: string;
  /**
   * Whether a refused save was a delivery or a customer pickup (`?delivery=`),
   * so a pickup does not come back as a delivery with its collection date hidden.
   */
  defaultDelivery?: string;
  /**
   * How a refused save said the laundry arrived (`?via=`), and for a driver
   * pickup its day and driver (`?picked=`, `?collector=`), so the retry does not
   * come back as a counter drop-off.
   */
  defaultReceivedVia?: string;
  defaultPickupDate?: string;
  defaultPickupDriverId?: string;
  /**
   * The laundry rows a refused save or the quick-create came back with
   * (`?rows=`), so the counter does not type the list again. They win over the
   * job's stored rows, the collection's and the customer's last job.
   */
  defaultRows?: string;
  /** Where the quick-create returns to, so the job form is not restarted. */
  returnPath: string;
  /**
   * The lot price to show beside Number of Lots (0066): the standard price for
   * a new job, the price stored on the booking for an edit. Passed only to a
   * role that may read prices; null for everyone else, who sees that the job is
   * priced at the standard lot rate without seeing the figure.
   */
  lotPrice?: { unitPriceExGst: number; gstRate: number } | null;
  /**
   * The ids of the jobs already created this session with "Create Job & Add
   * Another" (`?made=`), posted back so the running summary grows by one each
   * time (requirement 1).
   */
  madeThisSession?: string;
  /** A refused save's Laundry by Lot answers (`?booking=`, `?lots=`, `?lotnotes=`). */
  defaultBooking?: string;
  defaultLots?: string;
  defaultLotNotes?: string;
  /**
   * How a new job arrived, decided by where it was started (brief 3.4): the
   * counter's own screen is a drop-off, a collection is a driver pickup.
   */
  entryReceivedVia?: ReceivedVia;
  /**
   * Taking a job in quickly (brief 3.4): the defaults for a chosen customer —
   * their last job's laundry and the date it goes back — and, for a role that
   * may read prices, a running quote. New jobs only; an edit is never prefilled.
   */
  intake?: {
    /** `receivedDate` is the day the laundry arrived; the return date counts from it. */
    load: (customerId: string, receivedDate?: string) => Promise<IntakeDefaults | null>;
    quote?: ((customerId: string, itemsJson: string) => Promise<IntakeQuote | null>) | null;
    /** Worked out on the server for a customer the page opened with. */
    initial?: IntakeDefaults | null;
  };
}) {
  const editing = order !== undefined;

  // `defaultCustomerId` wins over the saved one: it is set when the customer
  // quick-create has just come back with a brand new customer, and when a
  // rejected save is coming back with the customer already chosen. Either way
  // it is the one the user meant.
  const [customerId, setCustomerId] = useState(defaultCustomerId ?? order?.customer_id ?? "");

  // Both of those arrive as a *navigation*, not a fresh page load, so React may
  // keep this component mounted and `useState`'s initial value would never be
  // read again. Adjusting during render on a changed prop is what keeps the
  // selection in step — and it is the one pattern that does not need an effect,
  // which the react-hooks rules here rightly refuse.
  const [lastDefault, setLastDefault] = useState(defaultCustomerId);
  if (defaultCustomerId !== lastDefault) {
    setLastDefault(defaultCustomerId);
    if (defaultCustomerId) setCustomerId(defaultCustomerId);
  }
  const [query, setQuery] = useState("");
  const [quickCreate, setQuickCreate] = useState(false);
  // A seeded job answers with what the collection said — it was collected by a
  // driver, on a day, by a named one — while an edit still answers with what the
  // job stores. `order` wins where both are somehow set, because a stored answer
  // is a fact and a seed is a suggestion.
  const arrival = order ?? seed;
  // A refused save's answer wins over the stored one, adopted the same way as
  // the customer above.
  const carriedViaChoice = carriedVia(defaultReceivedVia);
  const [receivedVia, setReceivedVia] = useState<string>(
    () => carriedViaChoice ?? initialReceivedVia(arrival, entryReceivedVia),
  );
  const [lastViaDefault, setLastViaDefault] = useState(carriedViaChoice);
  if (carriedViaChoice !== lastViaDefault) {
    setLastViaDefault(carriedViaChoice);
    if (carriedViaChoice) setReceivedVia(carriedViaChoice);
  }
  // The pickup's day and driver are controlled, so the quick-create can carry
  // them too, and a carried value is adopted like the others.
  const carriedPicked = carriedDate(defaultPickupDate);
  const carriedDriver = carriedUuid(defaultPickupDriverId);
  const [pickupDate, setPickupDate] = useState(() => carriedPicked ?? arrival?.pickup_date ?? "");
  const [pickupDriver, setPickupDriver] = useState(() => carriedDriver ?? arrival?.pickup_driver_id ?? "");
  const [lastPickedDefault, setLastPickedDefault] = useState(carriedPicked);
  if (carriedPicked !== lastPickedDefault) {
    setLastPickedDefault(carriedPicked);
    if (carriedPicked) setPickupDate(carriedPicked);
  }
  const [lastDriverDefault, setLastDriverDefault] = useState(carriedDriver);
  if (carriedDriver !== lastDriverDefault) {
    setLastDriverDefault(carriedDriver);
    if (carriedDriver) setPickupDriver(carriedDriver);
  }
  // A refused save's answer wins over the stored one, adopted the same way as
  // the customer above.
  const carriedDeliveryChoice = carriedDelivery(defaultDelivery);
  const [deliveryRequired, setDeliveryRequired] = useState(
    () => carriedDeliveryChoice ?? initialDeliveryRequired(order),
  );
  const [lastDeliveryDefault, setLastDeliveryDefault] = useState(carriedDeliveryChoice);
  if (carriedDeliveryChoice !== lastDeliveryDefault) {
    setLastDeliveryDefault(carriedDeliveryChoice);
    if (carriedDeliveryChoice !== undefined) setDeliveryRequired(carriedDeliveryChoice);
  }
  const [deliveryWindow, setDeliveryWindow] = useState<string>(
    order?.delivery_window ?? "no_specific_time",
  );
  const [customAddress, setCustomAddress] = useState(order?.delivery_address_source === "custom");
  // Rows carried back by a refused save or the quick-create win over every
  // other source: they are what the counter last typed.
  const carriedRows = carriedItems(defaultRows);
  // Past every key `rowsFrom` hands out, so an added row never shares one.
  const [nextKey, setNextKey] = useState(() => Math.max(
    1, carriedRows?.length ?? 0, items?.length ?? 0, editing ? 0 : intake?.initial?.items.length ?? 0,
  ));
  const [rows, setRows] = useState<ItemRow[]>(() => {
    if (carriedRows) return rowsFrom(carriedRows);
    if (items?.length) return rowsFrom(items);
    // The customer's last job (brief 3.4), for a customer the page opened with.
    if (!editing && intake?.initial?.items.length) return rowsFrom(intake.initial.items);
    return [blankItem(0)];
  });
  const [lastRowsDefault, setLastRowsDefault] = useState(defaultRows);
  if (defaultRows !== lastRowsDefault) {
    setLastRowsDefault(defaultRows);
    if (carriedRows) {
      setRows(rowsFrom(carriedRows));
      setNextKey((key) => Math.max(key, carriedRows.length));
    }
  }

  // **Laundry by Lot** (0066). Off for a new job; on for a job already booked
  // that way; a refused save's answer wins over both, adopted the way the
  // customer is. The itemised rows above stay in state while it is on, so
  // switching it off again brings back exactly what was there.
  const carriedBookingChoice = carriedBooking(defaultBooking);
  const [byLot, setByLot] = useState(
    () => (carriedBookingChoice ?? order?.booking_type ?? "standard") === "lot",
  );
  const [lastBookingDefault, setLastBookingDefault] = useState(carriedBookingChoice);
  if (carriedBookingChoice !== lastBookingDefault) {
    setLastBookingDefault(carriedBookingChoice);
    if (carriedBookingChoice) setByLot(carriedBookingChoice === "lot");
  }
  const carriedLotCount = carriedLots(defaultLots);
  const [lots, setLots] = useState(
    () => carriedLotCount ?? (order?.lot_count ? String(order.lot_count) : ""),
  );
  const [lastLotsDefault, setLastLotsDefault] = useState(carriedLotCount);
  if (carriedLotCount !== lastLotsDefault) {
    setLastLotsDefault(carriedLotCount);
    if (carriedLotCount) setLots(carriedLotCount);
  }
  const [lotNotes, setLotNotes] = useState(() => defaultLotNotes ?? order?.lot_notes ?? "");
  const [lastLotNotesDefault, setLastLotNotesDefault] = useState(defaultLotNotes);
  if (defaultLotNotes !== lastLotNotesDefault) {
    setLastLotNotesDefault(defaultLotNotes);
    if (defaultLotNotes !== undefined) setLotNotes(defaultLotNotes);
  }
  const lotCount = readLotCount(lots);
  // When the job is due back. Controlled, so choosing a customer can fill it
  // with their round's next day — until the counter changes it themselves.
  // A date carried back from a refused save counts as one the counter chose.
  const carriedDue = carriedDate(defaultDueDate);
  const [due, setDue] = useState(() => ({
    value: carriedDue ?? order?.expected_delivery_date ?? intake?.initial?.returnDate ?? "",
    touched: Boolean(carriedDue ?? order?.expected_delivery_date),
  }));
  const [lastDueDefault, setLastDueDefault] = useState(carriedDue);
  if (carriedDue !== lastDueDefault) {
    setLastDueDefault(carriedDue);
    if (carriedDue) setDue({ value: carriedDue, touched: true });
  }
  // Controlled for the same reason as the return date: the form can stay
  // mounted across the redirect, and an uncontrolled input would keep its old
  // value rather than the one carried back.
  const carriedCollect = carriedDate(defaultCollectDate);
  const [collect, setCollect] = useState(
    () => carriedCollect ?? order?.expected_collection_date ?? "",
  );
  const [lastCollectDefault, setLastCollectDefault] = useState(carriedCollect);
  if (carriedCollect !== lastCollectDefault) {
    setLastCollectDefault(carriedCollect);
    if (carriedCollect) setCollect(carriedCollect);
  }
  const [defaults, setDefaults] = useState<IntakeDefaults | null>(
    editing ? null : intake?.initial ?? null,
  );
  // The customer's card's lot price where it sets one (0068), else the laundry's
  // own — the price the booking trigger will fix. Only ever for a role that was
  // handed `lotPrice` at all, since the card's lot price rides on the same rule.
  const customerDefaults = defaults && defaults.customerId === customerId ? defaults : null;
  const cardLotPrice = customerDefaults?.rateCard?.lotPriceExGst ?? null;
  const effectiveLotPrice = lotPrice && cardLotPrice !== null
    ? { ...lotPrice, unitPriceExGst: cardLotPrice } : lotPrice;
  const lotTotals = lotCount.ok && effectiveLotPrice
    ? lotPricing(lotCount.lots, effectiveLotPrice.unitPriceExGst, effectiveLotPrice.gstRate) : null;
  // The received date is controlled only so the return dates below can take it
  // as their floor. Any earlier day may be chosen (2026-11-23): jobs are entered
  // after the fact, several days at a time, so the floor is the day the laundry
  // arrived — never today, which would refuse every job typed in retrospectively.
  //
  // A refused save comes back carrying the date that was posted
  // (`defaultReceivedDate`), adopted the same way as the customer above, so the
  // retry does not quietly record the job as received today.
  //
  // Read back through the business timezone, not the device's: the counter in
  // Adelaide and a laptop set to UTC must see the same received date on the
  // same job. Only the date is asked for — the time of day is the moment the
  // job is taken in, which the server stamps (see `receivedInstant`).
  const receivedCeiling = (() => {
    const stored = order ? toZonedDate(order.received_at) : businessToday();
    return stored > businessToday() ? stored : businessToday();
  })();
  const carriedReceived = carriedDate(defaultReceivedDate, receivedCeiling);
  const [received, setReceived] = useState(
    () => carriedReceived ?? (order ? toZonedDate(order.received_at) : businessToday()),
  );
  const [lastReceivedDefault, setLastReceivedDefault] = useState(carriedReceived);
  if (carriedReceived !== lastReceivedDefault) {
    setLastReceivedDefault(carriedReceived);
    if (carriedReceived) setReceived(carriedReceived);
  }

  /**
   * Choosing a customer (brief 3.4). For a new job, their defaults arrive
   * afterwards: the last job's laundry replaces the one blank row — never rows
   * the counter has started — and their round's next day fills the date unless
   * somebody has already set one. Both are offers; every field stays editable.
   */
  // Tickets, so a slow answer never lands on top of a newer one without a date
  // change throwing away a customer's laundry. `customerAnswerUse` and
  // `dateAnswerApplies` (intake-tickets.ts) decide what still applies.
  const customerRequest = useRef(0);
  const dateRequest = useRef(0);
  const dateLanded = useRef(0);
  const receivedEdits = useRef(0);
  function tickets(): IntakeTickets {
    return {
      customer: customerRequest.current, date: dateRequest.current,
      dateLanded: dateLanded.current, receivedEdits: receivedEdits.current,
    };
  }
  function chooseCustomer(id: string) {
    setCustomerId(id);
    ++customerRequest.current;
    const sent = tickets();
    if (editing || !intake || items?.length) return;
    // A failed load is an empty answer: the form stays as the counter left it.
    void intake.load(id, received).catch(() => null).then((loaded) => {
      if (!loaded) return;
      const use = customerAnswerUse(sent, tickets());
      if (use === "drop") return;
      if (loaded.items.length) {
        setRows((current) => (untouched(current) ? rowsFrom(loaded.items) : current));
        setNextKey((key) => Math.max(key, loaded.items.length));
      }
      if (use === "items") return;
      setDefaults(loaded);
      if (use === "items+defaults") return;
      setDue((current) => (current.touched ? current : { value: loaded.returnDate, touched: false }));
    });
  }

  /**
   * A new received date moves the suggested return date with it, while the
   * counter has not set one themselves: a job that arrived last Tuesday is due
   * back counted from last Tuesday, not from today (2026-11-23). Only the date
   * is refreshed — the laundry rows the counter may already be editing are left
   * alone — and an answer for a date since changed again is dropped.
   */
  function changeReceived(value: string) {
    setReceived(value);
    // Every change moves this, sent or not, so an answer for a date the counter
    // has since left never lands (see `dateAnswerApplies`).
    ++receivedEdits.current;
    if (editing || !intake || !customerId || due.touched) return;
    // Counted only once a request is really sent: a change that sends nothing
    // must not stop an in-flight customer answer setting its defaults.
    ++dateRequest.current;
    const sent = tickets();
    void intake.load(customerId, value).catch(() => null).then((loaded) => {
      if (!loaded || !dateAnswerApplies(sent, tickets())) return;
      dateLanded.current = sent.date;
      setDefaults(loaded);
      setDue((current) => (current.touched ? current : { value: loaded.returnDate, touched: false }));
    });
  }

  const selected = customers.find((customer) => customer.id === customerId);

  /**
   * Search across the four things a counter hand would have to hand: the name
   * over the door, the trading name, the phone number they are reading off a
   * docket, and the email. Filtered in the browser over a list already loaded —
   * no round trip, so it narrows as fast as they type.
   *
   * The total is kept alongside the twelve that are drawn, because those two
   * numbers used to be the same one. A laundry with a real customer base
   * searching "hair" matches dozens; showing twelve of them and saying nothing
   * is the same failure as showing none — a customer who is on file, and is not
   * on screen, with no way to tell which.
   */
  const found = useMemo(() => {
    const term = query.trim().toLowerCase();
    const all = !term ? customers : customers.filter((customer) => [
      customer.business_name, customer.trading_name, customer.customer_number,
      customer.phone, customer.billing_email,
    ].some((field) => field?.toLowerCase().includes(term)));
    return { shown: all.slice(0, RESULT_LIMIT), total: all.length };
  }, [customers, query]);

  /**
   * The item list as the picker needs it, labelled code-first and ordered by
   * code — the order it is scanned in, since staff look for TOW001 and read down.
   */
  const itemById = useMemo(() => new Map(catalogue.map((entry) => [entry.id, entry])), [catalogue]);

  const itemsPayload = useMemo(() => JSON.stringify(
    rows.map((row) => ({
      item_id: row.itemId || null,
      item_type: row.itemType,
      custom_description: row.customDescription.trim() || null,
      quantity_type: row.quantityType,
      exact_quantity: row.quantityType === "exact" ? numberOrNull(row.exactQuantity) : null,
      bag_count: row.quantityType === "bulk_lot" ? numberOrNull(row.bagCount) : null,
      estimated_quantity: row.quantityType === "bulk_lot" ? numberOrNull(row.estimatedQuantity) : null,
      notes: row.notes.trim() || null,
      ownership: row.ownership || null,
    })),
  ), [rows]);

  // The running price (brief 3.4), from the pricer that prices the finished
  // job. Debounced, and keyed on what it was asked about, so a slow answer to
  // an older list is never drawn against a newer one.
  const quoteKey = `${customerId}|${itemsPayload}`;
  const [quote, setQuote] = useState<{ key: string; value: IntakeQuote | null } | null>(null);
  useEffect(() => {
    const ask = intake?.quote;
    if (!ask || !customerId || byLot) return;
    const timer = setTimeout(() => {
      void ask(customerId, itemsPayload).then((value) => setQuote({ key: quoteKey, value }));
    }, 400);
    return () => clearTimeout(timer);
  }, [intake?.quote, customerId, itemsPayload, quoteKey, byLot]);
  // A lot booking has its own price, below; the item quote says nothing about it.
  const liveQuote = !byLot && quote && quote.key === quoteKey ? quote.value : null;

  // The quote answers per non-blank row, in order — the server reads the rows
  // with the same parser `createOrder` uses, which drops blank ones.
  const quoteByKey = useMemo(() => {
    const map = new Map<number, { unitPrice: number; amount: number } | null>();
    if (!liveQuote) return map;
    let index = 0;
    for (const row of rows) {
      const blank = isBlankItem({
        item_type: row.itemType, custom_description: row.customDescription,
        quantity_type: row.quantityType,
        exact_quantity: numberOrNull(row.exactQuantity), bag_count: numberOrNull(row.bagCount),
        estimated_quantity: numberOrNull(row.estimatedQuantity), notes: row.notes,
      });
      if (blank) continue;
      map.set(row.key, liveQuote.rows[index] ?? null);
      index += 1;
    }
    return map;
  }, [liveQuote, rows]);

  function patch(key: number, next: Partial<ItemRow>) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...next } : row)));
  }

  function addRow() {
    setRows((current) => [...current, blankItem(nextKey)]);
    setNextKey((key) => key + 1);
  }

  // The two real answers, plus whatever an older job already holds, so editing
  // one taken in under a retired option cannot rewrite how it arrived.
  const receivedViaChoices = receivedViaOptions(arrival?.received_via ?? carriedViaChoice);

  return (
    <>
      {/*
        The existing customer quick-create, reused rather than reimplemented: its
        own <form> element sits here as a stub and its visible fields live inside
        the customer card below, associated back by the `form` attribute. It
        posts `return_to`, so `createCustomer` comes back to this page with
        `?customer=<id>` and the new customer already chosen — the job form is
        never restarted.
      */}
      <form id={QUICK_CREATE_FORM} action={customerAction}>
        <input type="hidden" name="status" value="active" />
        <input type="hidden" name="payment_terms_days" value="14" />
        {/* The answers already given ride the return address too, so adding a
            customer does not reset the received date, the return date or
            whether the customer collects. */}
        <input type="hidden" name="return_to"
               value={carryAnswers(returnPath, {
                 received,
                 delivery: deliveryRequired,
                 due: deliveryRequired && due.touched ? due.value : null,
                 collect: deliveryRequired ? null : collect,
                 via: receivedVia,
                 picked: pickupDate,
                 collector: pickupDriver,
                 rows: byLot ? null : itemsPayload,
                 booking: byLot ? "lot" : "standard",
                 lots,
                 lotNotes,
               })} />
      </form>

      <form action={action} className="space-y-4">
        {editing ? <input type="hidden" name="id" value={order.id} /> : null}
        {/* A lot booking posts no laundry rows (0066): the rows the counter may
            have typed before switching it on stay in the browser, untouched, in
            case they switch it off again — but they are not part of this job. */}
        <input type="hidden" name="items" value={byLot ? "[]" : itemsPayload} />
        <input type="hidden" name="booking_type" value={byLot ? "lot" : "standard"} />
        <input type="hidden" name="return_to" value={returnPath} />
        <input type="hidden" name="customer_id" value={customerId} />
        {/* The collection this job is taken in from (0050). Posted rather than
            re-derived, so `createOrder` writes the link in the same statement
            that writes the job — and refused by the guard if it ever names
            another customer's collection or one already taken in. */}
        {seed ? <input type="hidden" name="source_pickup_id" value={seed.source_pickup_id} /> : null}
        {deliveryRequired ? <input type="hidden" name="delivery_required" value="on" /> : null}
        {customAddress ? <input type="hidden" name="use_custom_address" value="on" /> : null}
        {madeThisSession ? <input type="hidden" name="made" value={madeThisSession} /> : null}

        {/* ------------------------------------------------------ customer --- */}
        <FormSection
          title="Customer"
          description="Every job belongs to a customer already on file."
          icon={<Building2 className="size-[1.15rem]" />}
        >
          <div className="space-y-4">
            {selected ? (
              /*
                Chosen: the search box is gone and what remains is a card that
                answers "is this the right business?" at a glance. Nothing else
                on this screen needs the customer list any more.
              */
              <div className="rounded-xl border border-primary/30 bg-primary/5 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <span aria-hidden
                          className="flex size-10 shrink-0 items-center justify-center rounded-lg
                                     bg-primary/12 text-primary">
                      <Building2 className="size-5" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold">{selected.business_name}</p>
                        {customerStatusNeedsSaying(selected.status)
                          ? <StatusBadge status={selected.status} /> : null}
                      </div>
                      <p className="mt-0.5 text-sm text-muted-foreground">
                        {[selected.customer_number, selected.trading_name]
                          .filter(Boolean).join(" · ")}
                      </p>
                    </div>
                  </div>
                  <button type="button" onClick={() => { setCustomerId(""); setQuery(""); }}
                          className="inline-flex min-h-10 items-center rounded-lg border
                                     border-strong bg-surface px-3 text-sm font-medium shadow-xs
                                     transition hover:bg-surface-muted">
                    Change customer
                  </button>
                </div>
                <dl className="mt-4 grid gap-x-8 gap-y-2 border-t border-primary/20 pt-3 text-sm
                               sm:grid-cols-2">
                  <Detail label="Phone" value={selected.phone} />
                  <Detail label="Email" value={selected.billing_email} />
                  <Detail label="Billing address" value={selected.billing_address} />
                  <Detail label="Delivery address" value={selected.delivery_address} />
                  {/* Requirement 2.4: the card that prices this job, for reference.
                      Only once this customer's own defaults have landed — never a
                      previous customer's answer. */}
                  {!editing && customerDefaults ? (
                    <Detail label="Rate card"
                            value={customerDefaults.rateCard
                              ? `${customerDefaults.rateCard.name} (${customerDefaults.rateCard.code})`
                                + (customerDefaults.rateCard.isActive ? "" : " — inactive")
                              : "Standard prices (no rate card assigned)"} />
                  ) : null}
                </dl>
              </div>
            ) : (
              /*
                Not yet chosen: one search box, and *nothing else* until they
                type. This screen used to open with a scrolling list of the first
                twelve customers, which made the first thing on the page the
                largest and least useful thing on it. Results now float over the
                form as a short list, the way a picker should behave.

                Reached with a `customerId` still set, this is a customer the
                server could not resolve — a record since deleted. Said out loud
                above the box, because the alternative is a picker that looks
                untouched while the form still carries that id, and a save that
                then fails on it for no visible reason. The warning sits outside
                the `relative` wrapper: that wrapper is the floating results
                list's containing block, and anything added inside it pushes the
                list down the page.
              */
              <>
                {customerId ? (
                  <Notice tone="warning" title="That customer is no longer on file">
                    The customer this job was pointed at cannot be opened any more.
                    Please search for the right one and save again.
                  </Notice>
                ) : null}

                <div className="relative">
                  <Field label="Customer" name="customer_search">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 size-4
                                         -translate-y-1/2 text-muted-foreground" aria-hidden />
                      <input
                        id="customer_search" type="search" autoComplete="off"
                        className={cx(CONTROL, "pl-9")}
                        placeholder="Search customer by name, phone or email"
                        role="combobox" aria-expanded={query.trim().length > 0}
                        aria-controls="customer-results"
                        value={query} onChange={(event) => setQuery(event.target.value)}
                      />
                    </div>
                  </Field>

                  {query.trim() ? (
                    <ul id="customer-results"
                        className="absolute inset-x-0 top-full z-20 mt-1 max-h-72 overflow-y-auto
                                   rounded-xl border bg-surface py-1 shadow-lg">
                      {found.shown.map((customer) => (
                        <li key={customer.id}>
                          <button type="button" onClick={() => chooseCustomer(customer.id)}
                                  className="flex min-h-12 w-full flex-col items-start justify-center
                                             px-4 py-2 text-left transition hover:bg-surface-muted">
                            <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                              {customer.business_name}
                              {customerStatusNeedsSaying(customer.status)
                                ? <StatusBadge status={customer.status} /> : null}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {[customer.customer_number, customer.phone, customer.billing_email]
                                .filter(Boolean).join(" · ")}
                            </span>
                          </button>
                        </li>
                      ))}
                      {found.total === 0 ? (
                        <li className="px-4 py-3 text-sm text-muted-foreground">
                          No customer found. Try another search, or add a new customer below.
                        </li>
                      ) : null}
                      {found.total > found.shown.length ? (
                        <li className="border-t px-4 py-2 text-xs text-muted-foreground">
                          {/* "Showing 12 of 47" rather than "35 more", which needs a
                              plural rule to read right at one. */}
                          Showing {found.shown.length} of {found.total} — keep typing
                          to narrow it down.
                        </li>
                      ) : null}
                    </ul>
                  ) : (
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      Start typing to find them — business name, customer number, phone or email.
                    </p>
                  )}
                </div>
              </>
            )}

            <button type="button" onClick={() => setQuickCreate((open) => !open)}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-sm
                               font-medium text-primary transition hover:bg-primary/8">
              {quickCreate
                ? "Never mind — pick an existing customer"
                : <><Plus className="size-4" aria-hidden /> Add new customer</>}
            </button>

            {quickCreate ? (
              <div className="space-y-4 rounded-xl border bg-surface-muted/50 p-4">
                <p className="text-sm font-semibold">New customer — four fields is all it takes.</p>
                <CustomerEssentials formId={QUICK_CREATE_FORM} />
                <button type="submit" form={QUICK_CREATE_FORM}
                        className="inline-flex min-h-11 items-center rounded-lg bg-action px-5
                                   text-sm font-medium text-action-foreground shadow-xs transition
                                   hover:brightness-110">
                  Create customer and come back
                </button>
                <p className="text-xs text-muted-foreground">
                  You will land back on this form with them already selected. Anything
                  else you have typed here is not kept, so add the customer first.
                </p>
              </div>
            ) : null}
          </div>
        </FormSection>

        {/* ------------------------------------------------------ received --- */}
        <FormSection title="Order received" description="When the laundry actually arrived."
                     icon={<CalendarClock className="size-[1.15rem]" />}>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Received date" name="received_date" required
                   hint="Any earlier day is fine — for laundry entered after it arrived.">
              {/* Never a day in the future (brief 1.5) — for a manager as well,
                  which is how LJ00031 was recorded as received two days ahead.
                  A job already carrying a future date keeps it as the ceiling,
                  so an edit that leaves the date alone can still be saved; the
                  server refuses any *change* to a future day. */}
              <DateControl name="received_date" required value={received} onChange={changeReceived}
                           max={receivedCeiling} />
            </Field>
            <Field label="Received via" name="received_via">
              <select id="received_via" name="received_via" className={CONTROL}
                      value={receivedVia} onChange={(event) => setReceivedVia(event.target.value)}>
                {receivedViaChoices.map((value) => (
                  <option key={value} value={value}>
                    {RECEIVED_VIA_LABELS[value as ReceivedVia] ?? humanise(value)}
                  </option>
                ))}
              </select>
            </Field>

            {/* Only a driver pickup has pickup details, and the fields are
                *rendered* conditionally rather than hidden — nothing out of play
                is still in the post. Pickup date is optional and carries no
                asterisk: the counter often does not know it yet, and a job that
                cannot be saved for want of it is a job that does not get taken
                in. There is no Pickup time field: it was asked for on every
                collection, used by nothing, and is gone from the workflow. */}
            {receivedVia === "driver_pickup" ? (
              <>
                <Field label="Pickup date" name="pickup_date" hint="Optional.">
                  {/* Collected on or before the day it was received, which the
                      server refuses otherwise — so the browser says so first. */}
                  <DateControl name="pickup_date" value={pickupDate} onChange={setPickupDate}
                               max={received || undefined} />
                </Field>
                <Field label="Collected by" name="pickup_driver_id" className="sm:col-span-2"
                       hint="Your existing drivers.">
                  <select id="pickup_driver_id" name="pickup_driver_id"
                          className={cx(CONTROL, SELECT_CHEVRON)}
                          value={pickupDriver} onChange={(event) => setPickupDriver(event.target.value)}>
                    <option value="">Not recorded</option>
                    {drivers.map((driver) => (
                      <option key={driver.id} value={driver.id}>{driver.full_name}</option>
                    ))}
                  </select>
                </Field>
              </>
            ) : null}
          </div>
        </FormSection>

        {/* -------------------------------------------------------- laundry --- */}
        <FormSection
          title="Laundry details"
          description={byLot
            ? "Booked by the lot: how many lots, and anything worth noting."
            : "What is in the bag. Count it, or take it as a bulk lot."}
          icon={<Shirt className="size-[1.15rem]" />}
          actions={byLot ? undefined :
            <button type="button" onClick={addRow}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border
                               border-strong bg-surface px-3.5 text-sm font-medium shadow-xs
                               transition hover:bg-surface-muted">
              <Plus className="size-4" aria-hidden /> Add item
            </button>
          }
        >
          <div className="mb-3 rounded-lg border bg-surface-muted/40 px-3 py-1">
            <Switch id="laundry-by-lot" label="Laundry by Lot"
                    hint="Book a number of lots at the standard lot price, instead of listing each item."
                    checked={byLot} onChange={setByLot} />
          </div>

          {byLot ? (
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-[auto_1fr]">
                <div className="space-y-1">
                  <label htmlFor="lot_count" className="block text-sm font-medium text-foreground">
                    Number of Lots <span className="text-danger" aria-hidden>*</span>
                  </label>
                  <div className="flex items-center gap-1">
                    <button type="button" aria-label="Half a lot fewer"
                            onClick={() => setLots((current) => stepLots(current, -1))}
                            className="flex size-11 items-center justify-center rounded-lg border
                                       border-control-border bg-surface transition hover:bg-surface-muted">
                      <Minus className="size-4" aria-hidden />
                    </button>
                    <input id="lot_count" name="lot_count" required
                           className={cx(CONTROL, "w-24 text-center sm:w-28")}
                           type="number" min={0.01} max={MAX_LOTS} step="any" inputMode="decimal"
                           aria-describedby="lot_count-hint lot_count-price"
                           aria-invalid={lots.trim() !== "" && !lotCount.ok ? true : undefined}
                           value={lots} onChange={(event) => setLots(event.target.value)} />
                    <button type="button" aria-label="Half a lot more"
                            onClick={() => setLots((current) => stepLots(current, 1))}
                            className="flex size-11 items-center justify-center rounded-lg border
                                       border-control-border bg-surface transition hover:bg-surface-muted">
                      <Plus className="size-4" aria-hidden />
                    </button>
                  </div>
                  <p id="lot_count-hint" className="text-xs text-muted-foreground">
                    Part lots are fine, like 0.5 or 1.5.
                  </p>
                </div>
                <div id="lot_count-price" className="self-end text-sm" aria-live="polite">
                  {lots.trim() !== "" && !lotCount.ok ? (
                    <p className="font-medium text-danger">{lotCount.error}</p>
                  ) : lotTotals ? (
                    <dl className="grid max-w-sm grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 tabular-nums">
                      <dt className="text-muted-foreground">
                        {describeLots(lotTotals.lots)} × {money(lotTotals.unitPriceExGst)} excl. GST
                      </dt>
                      <dd className="text-right">{money(lotTotals.totalExGst)}</dd>
                      <dt className="text-muted-foreground">GST</dt>
                      <dd className="text-right">{money(lotTotals.gstAmount)}</dd>
                      <dt className="font-semibold">Total incl. GST</dt>
                      <dd className="text-right font-semibold">{money(lotTotals.totalIncGst)}</dd>
                    </dl>
                  ) : (
                    <p className="text-muted-foreground">
                      {lotPrice
                        ? "Enter the number of lots to see the price."
                        : "Priced at the standard lot rate when the job is saved."}
                    </p>
                  )}
                </div>
              </div>
              <label className="block space-y-1">
                <span className="block text-sm font-medium text-foreground">Item Notes</span>
                <textarea name="lot_notes" className={cx(CONTROL, "min-h-[5.5rem] resize-y py-2.5")}
                          maxLength={1000} placeholder="Optional — anything worth knowing about these lots"
                          value={lotNotes} onChange={(event) => setLotNotes(event.target.value)} />
              </label>
            </div>
          ) : (
          <>
          {defaults?.lastOrderNumber && defaults.items.length ? (
            <p className="mb-3 text-sm text-muted-foreground">
              Filled in from {defaults.lastOrderNumber}, their last job. Change anything that is different.
            </p>
          ) : null}
          <ul className="space-y-3">
            {rows.map((row, index) => (
              <li key={row.key} className="rounded-lg border p-3">
                <div className="mb-2 flex items-baseline justify-between gap-2">
                  <Eyebrow>Item {index + 1}</Eyebrow>
                  {rows.length > 1 ? (
                    <button type="button"
                            onClick={() => setRows((current) => current.filter((entry) => entry.key !== row.key))}
                            className="min-h-9 text-xs font-medium text-danger hover:underline">
                      Remove
                    </button>
                  ) : null}
                </div>

                {/* The item and how many of it sit side by side on every width —
                    Jay's ask, 2026-10-12. They are one answer ("40 × TW"), and on a
                    phone the old grid put the count three fields further down. */}
                <div className="flex items-start gap-3">
                  {/* **The item, by code — the same picker the invoice composer
                      and the job's charges use.** Staff know TOW001 and type it;
                      the nine kinds of laundry are the fallback beneath, for a
                      laundry that has not set an item list up yet and for
                      anything the list does not cover. Picking an item fills the
                      kind in from the item master, which is also what the
                      database trigger does — so the two cannot disagree however
                      the row is written.

                      This was a plain `<select>` until 2026-08-26, which was
                      fine against the six demo items and unusable the moment a
                      real master list arrived: Adelaide's is **254 rows**, and
                      the counter would have been scrolling a dropdown to find
                      `TW`. It is also the answer to "one reference everywhere" —
                      an item is now chosen the same way on every screen that
                      names one, rather than by a dropdown here and a type-ahead
                      there. */}
                  <div className="min-w-0 flex-1">
                    {catalogue.length > 0 ? (
                      <ItemPicker
                        idPrefix={`laundry-${row.key}`}
                        purpose="laundry"
                        /*
                         * Required wherever there is an item master to choose
                         * from — the owner's decision of 2026-09-08. The price
                         * list is keyed on item codes, so a row without one can
                         * never be priced automatically, and five of this
                         * laundry's nineteen recorded rows were in that state.
                         *
                         * Decorative here and enforced in `createOrder` /
                         * `updateOrder`, which is the boundary: this control
                         * holds a search term rather than the chosen value, so
                         * there is nothing for native validation to check.
                         */
                        required
                        items={catalogue}
                        chosen={itemById.get(row.itemId) ?? null}
                        onChoose={(picked) => patch(row.key, {
                          itemId: picked.id,
                          // The item's own kind of laundry, or Other where it
                          // has none (a fuel levy, a delivery).
                          ...kindForPickedItem(picked, {
                            customDescription: row.customDescription,
                            pickedName: itemById.get(row.itemId)?.name,
                          }),
                          // Rental linen defaults to Rental, anything else to
                          // Own. Re-answered on every pick, because the default
                          // is about the item and the item just changed.
                          ownership: defaultOwnership(itemById.get(picked.id) ?? null),
                        })}
                        onClear={() => patch(row.key, { itemId: "" })}
                      />
                    ) : (
                      <label className="space-y-1">
                        <span className="block text-sm font-medium text-foreground">
                          Item
                        </span>
                        <p className="text-sm text-muted-foreground">
                          No items set up yet — choose a kind of laundry beside this.
                        </p>
                      </label>
                    )}
                  </div>


                  {row.quantityType === "exact" ? (
                    <div className="shrink-0 space-y-1">
                      <label htmlFor={`qty-${row.key}`} className="block text-sm font-medium text-foreground">
                        How many
                      </label>
                      {/* −/+ steppers (brief 3.4): a prefilled count is usually
                          adjusted by a few, not retyped. 44px each. */}
                      <div className="flex items-center gap-1">
                        <button type="button" aria-label={`One fewer, item ${index + 1}`}
                                onClick={() => patch(row.key, { exactQuantity: stepQuantity(row.exactQuantity, -1) })}
                                className="flex size-11 items-center justify-center rounded-lg border
                                           border-control-border bg-surface transition hover:bg-surface-muted">
                          <Minus className="size-4" aria-hidden />
                        </button>
                        <input id={`qty-${row.key}`} className={cx(CONTROL, "w-20 text-center sm:w-24")}
                               type="number" min={1} step={1} inputMode="numeric"
                               value={row.exactQuantity}
                               onChange={(event) => patch(row.key, { exactQuantity: event.target.value })} />
                        <button type="button" aria-label={`One more, item ${index + 1}`}
                                onClick={() => patch(row.key, { exactQuantity: stepQuantity(row.exactQuantity, 1) })}
                                className="flex size-11 items-center justify-center rounded-lg border
                                           border-control-border bg-surface transition hover:bg-surface-muted">
                          <Plus className="size-4" aria-hidden />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <label className="w-24 shrink-0 space-y-1 sm:w-32">
                      <span className="block text-sm font-medium text-foreground">
                        Bags / lots
                      </span>
                      <input className={CONTROL} type="number" min={1} step={1} inputMode="numeric"
                             value={row.bagCount}
                             onChange={(event) => patch(row.key, { bagCount: event.target.value })} />
                    </label>
                  )}
                </div>

                <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="space-y-1">
                    <span className="block text-sm font-medium text-foreground">
                      Kind of laundry
                    </span>
                    <select className={CONTROL} value={row.itemType}
                            disabled={Boolean(itemById.get(row.itemId)?.laundry_category)}
                            onChange={(event) => patch(row.key, { itemType: event.target.value })}>
                      {ITEM_TYPES.map((value) => (
                        <option key={value} value={value}>{ITEM_TYPE_LABELS[value]}</option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="block text-sm font-medium text-foreground">
                      Quantity type
                    </span>
                    <select className={CONTROL} value={row.quantityType}
                            onChange={(event) => patch(row.key, {
                              quantityType: event.target.value as ItemRow["quantityType"],
                            })}>
                      {QUANTITY_TYPES.map((value) => (
                        <option key={value} value={value}>{QUANTITY_TYPE_LABELS[value]}</option>
                      ))}
                    </select>
                  </label>

                  {row.itemType === "other" ? (
                    <label className="space-y-1 sm:col-span-2">
                      <span className="block text-sm font-medium text-foreground">
                        What is it
                      </span>
                      <input className={CONTROL} value={row.customDescription}
                             placeholder="Chef whites, curtains…"
                             onChange={(event) => patch(row.key, { customDescription: event.target.value })} />
                    </label>
                  ) : null}


                  {/* Rental or Own (0051). A pair of radios rather than a select:
                      two answers, both always visible, one tap. Never priced. */}
                  <fieldset className="space-y-1">
                    <legend className="block text-sm font-medium text-foreground">
                      Rental or own
                    </legend>
                    <div className="flex gap-2">
                      {ITEM_OWNERSHIP.map((value) => (
                        <label key={value}
                               className={cx(
                                 "flex min-h-11 flex-1 cursor-pointer items-center justify-center rounded-lg border px-3 text-sm",
                                 row.ownership === value
                                   ? "border-foreground bg-foreground text-background"
                                   : "border-control-border hover:bg-surface-muted",
                               )}>
                          <input type="radio" className="sr-only"
                                 name={`ownership-${row.key}`} value={value}
                                 checked={row.ownership === value}
                                 onChange={() => patch(row.key, { ownership: value as ItemOwnership })} />
                          {ITEM_OWNERSHIP_LABELS[value]}
                        </label>
                      ))}
                    </div>
                  </fieldset>

                  {row.quantityType === "bulk_lot" ? (
                    <label className="space-y-1">
                      <span className="block text-sm font-medium text-foreground">
                        Rough count
                      </span>
                      <input className={CONTROL} type="number" min={1} step={1} inputMode="numeric"
                             placeholder="Optional" value={row.estimatedQuantity}
                             onChange={(event) => patch(row.key, { estimatedQuantity: event.target.value })} />
                    </label>
                  ) : null}

                  {liveQuote ? (
                    <p className="text-sm sm:col-span-2 lg:col-span-4" aria-live="polite">
                      {quoteByKey.get(row.key)
                        ? <>{money(quoteByKey.get(row.key)!.unitPrice)} each · <span className="font-semibold">{money(quoteByKey.get(row.key)!.amount)}</span></>
                        : <span className="text-warning">No price for this yet — it will wait under Needs a price.</span>}
                    </p>
                  ) : null}

                  <label className="space-y-1 sm:col-span-2 lg:col-span-4">
                    <span className="block text-sm font-medium text-foreground">
                      Item notes
                    </span>
                    <input className={CONTROL} value={row.notes}
                           placeholder="Red wine on two of the cloths"
                           onChange={(event) => patch(row.key, { notes: event.target.value })} />
                  </label>
                </div>
              </li>
            ))}
          </ul>
          </>
          )}

        </FormSection>

        {/* --------------------------------------------------- instructions --- */}
        {/* The plant's field, kept distinct from each item's own notes: one is
            how to wash it, the other is what came in the bag. Same
            `special_instructions` column it has always written to, and its own
            section now because it is the one free-text answer on the form. */}
        {/* Folded away rather than removed. Every field in here and in "Job
            management" below is optional, and the ordinary counter job needs
            none of them — but they were on screen for every job, which made the
            form twice as long as the work it was recording. Neither disclosure
            contains a `required` field, which is the thing that would make this
            unsafe: a required control inside a closed <details> fails native
            validation with nothing for the browser to focus. */}
        <FormDisclosure summary="Washing instructions"
                        hint="Only if the plant needs to know something special">
          <Field label="Machine instructions" name="special_instructions"
                 hint="Directions to the door go under Delivery instructions instead.">
            <Textarea name="special_instructions" rows={3}
                      defaultValue={order?.special_instructions}
                      placeholder="Separate the whites; no fabric softener." />
          </Field>
        </FormDisclosure>

        {/* ------------------------------------------------------- delivery --- */}
        <FormSection title="Delivery"
                     description="Are we taking it back to them, or are they coming for it?"
                     icon={<Truck className="size-[1.15rem]" />}>
          <div className="space-y-3">
            {/* Deliver leads and is the default: it is the normal job, and
                selecting it every time was a step that was almost always the
                same. Customer pickup is one tap away and unchanged. The word is
                "Deliver", not "Re-deliver" — re-delivery is a courier's second
                attempt, which is a different event this system does not model. */}
            <div className="flex flex-wrap gap-2">
              <ChoiceButton selected={deliveryRequired} onClick={() => setDeliveryRequired(true)}
                            label="Deliver to customer" detail="We take it back out to them." />
              <ChoiceButton selected={!deliveryRequired} onClick={() => setDeliveryRequired(false)}
                            label="Customer pickup" detail="They collect it from the counter." />
            </div>

            {deliveryRequired ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Expected delivery date" name="expected_delivery_date" required
                       // Only while the box holds the date those defaults worked
                       // out: a hint naming a day the box does not show is wrong.
                       hint={defaults && !due.touched && due.value === defaults.returnDate
                         ? defaults.roundLabel
                           ? `Their round's next visit — ${defaults.roundLabel}.`
                           : "Your usual turnaround. Change it in Settings › How you work."
                         : undefined}>
                  <DateControl name="expected_delivery_date" required min={received || undefined}
                               value={due.value}
                               onChange={(value) => setDue({ value, touched: true })} />
                </Field>
                <Field label="Delivery window" name="delivery_window">
                  <select id="delivery_window" name="delivery_window" className={CONTROL}
                          value={deliveryWindow}
                          onChange={(event) => setDeliveryWindow(event.target.value)}>
                    {DELIVERY_WINDOWS.map((value) => (
                      <option key={value} value={value}>{DELIVERY_WINDOW_LABELS[value]}</option>
                    ))}
                  </select>
                </Field>
                {deliveryWindow === "specific_time" ? (
                  <Field label="Delivery time" name="expected_delivery_time" required>
                    <Input name="expected_delivery_time" type="time" required
                           defaultValue={order?.expected_delivery_time?.slice(0, 5) ?? undefined} />
                  </Field>
                ) : null}

                <div className="sm:col-span-2">
                  <Eyebrow>Delivery address</Eyebrow>
                  <p className="mt-1 text-sm">
                    {customAddress
                      ? "A one-off address for this job only."
                      : selected?.delivery_address
                        ?? selected?.billing_address
                        ?? "Select a customer to see their address."}
                  </p>
                  {/*
                    `Checkbox`'s skin and its padded hit area, not the component:
                    that one is uncontrolled and this box drives React state.
                    Hand-rolled it missed both halves of the 2026-08-24
                    accessibility pass — a 16px box in a 36px row, and
                    `border-strong`, which measures 1.42:1 against the surface
                    where 1.4.11 asks 3:1 of anything identifying a control.
                    Found by measuring this form in the gallery, which is the
                    first time it has been in there.
                  */}
                  <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-3
                                    rounded-lg py-1.5 text-sm transition hover:bg-surface-muted/60">
                    <input type="checkbox" checked={customAddress}
                           onChange={(event) => setCustomAddress(event.target.checked)}
                           className="size-[1.15rem] shrink-0 rounded border-control-border
                                      accent-primary" />
                    Use a different delivery address for this job
                  </label>
                  <p className="text-xs text-muted-foreground">
                    The address is copied onto the job as it stands today. Changing the
                    customer&apos;s address later will not rewrite this one.
                  </p>
                </div>

                {customAddress ? (
                  <Field label="One-off delivery address" name="delivery_address" required
                         className="sm:col-span-2">
                    <Input name="delivery_address" required
                           defaultValue={order?.delivery_address_source === "custom"
                             ? order.delivery_address ?? undefined
                             : undefined}
                           placeholder="12 King William St, Adelaide SA 5000" />
                  </Field>
                ) : null}

                <Field label="Delivery instructions" name="delivery_instructions"
                       className="sm:col-span-2">
                  <Input name="delivery_instructions"
                         defaultValue={order?.delivery_instructions ?? undefined}
                         placeholder="Rear door, ask for the duty manager" />
                </Field>
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <Notice tone="info" title="Customer pickup">
                  The customer collects this job. It is completed when they walk out with it.
                </Notice>
                <Field label="Expected collection date" name="expected_collection_date"
                       hint="Optional — leave blank if they did not say.">
                  <DateControl name="expected_collection_date" min={received || undefined}
                               value={collect} onChange={setCollect} />
                </Field>
              </div>
            )}
          </div>
        </FormSection>

        {/* ------------------------------------------ priority + assignment --- */}
        <FormDisclosure summary="Priority, and who is looking after it"
                        hint="Leave both alone unless this one is urgent">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Priority" name="priority">
              <Select name="priority" defaultValue={order?.priority ?? "normal"}
                      options={ORDER_PRIORITIES.map((value) => ({
                        value, label: PRIORITY_LABELS[value],
                      }))} />
            </Field>
            <Field label="Assign to" name="assigned_to" hint="Optional. Anyone who can sign in.">
              <Select name="assigned_to" placeholder="Nobody yet" defaultValue={order?.assigned_to}
                      options={staff.map((member) => ({
                        value: member.id, label: `${member.label} · ${member.role}`,
                      }))} />
            </Field>
          </div>
          {editing ? null : (
            <p className="mt-3 text-sm text-muted-foreground">
              New jobs always start as <Badge>New</Badge> and are given their job number
              automatically. There is nothing else to set.
            </p>
          )}
        </FormDisclosure>

        <FormActions>
          <SubmitButton pendingLabel={editing ? "Saving…" : "Creating…"}>
            {editing ? "Save changes" : "Create job"}
          </SubmitButton>
          {/* The same save, landing on an empty form for the same customer,
              received the same day the same way — for a customer handing over
              several lots at once. Not on an edit, and not on a take-in from a
              collection, which is one job by definition (0050). */}
          {editing || seed ? null : (
            <SubmitButton variant="secondary" pendingLabel="Creating…"
                          name={TAKE_ANOTHER_FIELD} value={TAKE_ANOTHER_VALUE}>
              Create Job &amp; Add Another
            </SubmitButton>
          )}
          {editing
            ? <ButtonLink href={`/orders/${order.id}`}>Cancel</ButtonLink>
            : <ButtonLink href="/orders">Cancel</ButtonLink>}
          {liveQuote ? (
            <span className="text-sm font-semibold" aria-live="polite">
              {money(liveQuote.total)} incl. GST
              {liveQuote.unpricedCount > 0 ? <span className="font-normal text-warning"> · {liveQuote.unpricedCount} not priced</span> : null}
            </span>
          ) : null}
          {byLot && lotTotals ? (
            <span className="text-sm font-semibold" aria-live="polite">
              {money(lotTotals.totalIncGst)} incl. GST
            </span>
          ) : null}
          <span className="ml-auto hidden text-sm text-muted-foreground sm:inline">
            {byLot ? (lotCount.ok ? `Laundry by lot · ${describeLots(lotCount.lots)}` : "Laundry by lot") : null}
            {byLot ? null : <>
            {rows.length === 1 ? "1 laundry item" : `${rows.length} laundry items`}
            {/* Every row, not the first one: "2 laundry items · 100 × Towels"
                hid the 40 hand towels (2026-10-12). */}
            {rows.length > 0 ? ` · ${summariseItems(rows.map((row) => ({
              item_type: row.itemType,
              custom_description: row.customDescription,
              quantity_type: row.quantityType,
              exact_quantity: numberOrNull(row.exactQuantity),
              bag_count: numberOrNull(row.bagCount),
              estimated_quantity: numberOrNull(row.estimatedQuantity),
            })), 3)}` : ""}
            </>}
          </span>
        </FormActions>
      </form>

    </>
  );
}

/** A date box that the form controls, still wired to its `Field`'s hint and error. */
function DateControl({
  name, value, onChange, required, min, max,
}: {
  name: string; value: string; onChange: (value: string) => void;
  required?: boolean; min?: string; max?: string;
}) {
  const field = useFieldControl();
  return (
    <input id={name} name={name} type="date" required={required} min={min} max={max}
           value={value} onChange={(event) => onChange(event.target.value)}
           aria-describedby={field.describedBy} aria-invalid={field.invalid || undefined}
           className={CONTROL} />
  );
}

function Detail({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right">{value || "—"}</dd>
    </div>
  );
}

/** A two-option choice big enough to hit on a tablet, in place of a radio pair. */
function ChoiceButton({
  selected, onClick, label, detail,
}: { selected: boolean; onClick: () => void; label: string; detail: string }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={selected}
            className={cx(
              "flex min-h-16 flex-1 items-start gap-2.5 rounded-xl border px-4 py-3 text-left",
              "shadow-xs transition",
              selected
                ? "border-primary bg-primary/8 ring-1 ring-primary/30"
                : "border-strong bg-surface hover:bg-surface-muted",
            )}>
      {/* A tick, not just a fill: the chosen option must survive being read in
          greyscale or by someone who cannot separate the two tints. */}
      <span aria-hidden
            className={cx(
              "mt-0.5 flex size-[1.15rem] shrink-0 items-center justify-center rounded-full border",
              selected ? "border-primary bg-primary text-primary-foreground" : "border-strong",
            )}>
        {selected ? <Check className="size-3" strokeWidth={3} /> : null}
      </span>
      <span className="min-w-0">
        <span className={cx("block text-sm font-semibold", selected && "text-primary")}>{label}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{detail}</span>
      </span>
    </button>
  );
}
