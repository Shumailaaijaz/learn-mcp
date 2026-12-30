/**
 * The order form. It never talks to our server itself. When the user presses Save, it asks
 * the host (Claude, ChatGPT) to call create_order:
 *
 *   this page --app.callServerTool()--> host --tools/call, with the user's sign-in--> /mcp
 *   this page <-------- result --------- host <------------- result ------------------ /mcp
 *
 * So the page holds no token, and create_order checks the company, the names and the prices
 * exactly as it does when the model calls it.
 */
import { useViewState } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";
import { amount } from "../format";
import { renderWidget, textOf, type WidgetProps } from "../shell";
import "./order-form.css";

/** open_order_form's result. */
interface FormData {
  customers: string[];
  products: { product: string; unit_price: number }[];
  more_customers: boolean;
  more_products: boolean;
  today: string;
  currency: string;
  draft: { customer: string | null; items: { product: string; quantity: number }[] };
}

/** The parts of create_order's result that the receipt shows. */
interface SavedOrder {
  order_id: number;
  order_date: string;
  customer: string;
  items: { product: string; quantity: number; line_total: number }[];
  total: number;
  currency: string;
}

type Line = { product: string; quantity: string }; // Text, because a half-typed number isn't one yet.
type Remembered = { version: 1; saved: SavedOrder | null };

const find = <T,>(list: T[], name: (item: T) => string, wanted: string) => list.find((item) => name(item).toLowerCase() === wanted.toLowerCase());
const isQuantity = (text: string) => /^\d{1,5}$/.test(text) && Number(text) >= 1 && Number(text) <= 10_000;

function OrderForm({ data, app }: WidgetProps<FormData>) {
  const { customers, products, draft, today, currency } = data;
  const [customer, setCustomer] = useState(() => find(customers, (name) => name, draft.customer ?? "") ?? "");
  const [date, setDate] = useState(today);
  const [lines, setLines] = useState<Line[]>(() => {
    const known = draft.items.map((item) => ({ product: find(products, (p) => p.product, item.product)?.product ?? "", quantity: String(item.quantity) }));
    return known.length > 0 ? known : [{ product: "", quantity: "1" }];
  });
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [unsure, setUnsure] = useState(false);
  // A host that can, keeps this with the chat. Opened again tomorrow, the form then shows
  // the receipt and not an empty form that invites a second order.
  const [remembered, setRemembered] = useViewState<Remembered>(app, { version: 1, saved: null }, { debounceMs: 0 });

  if (remembered.version === 1 && remembered.saved) return <Receipt order={remembered.saved} />;
  if (customers.length === 0 || products.length === 0) return <p>Your company has no {customers.length === 0 ? "customers" : "products"} yet, so there is nothing to order.</p>;
  if (!app.getHostCapabilities()?.serverTools) return <p>This app can't save from a form. Tell the chat the customer, the products and the quantities instead.</p>;

  const notFound = [
    ...(draft.customer && !find(customers, (name) => name, draft.customer) ? [draft.customer] : []),
    ...draft.items.map((item) => item.product).filter((name) => !find(products, (p) => p.product, name)),
  ];
  const priceOf = (line: Line) => products.find((p) => p.product === line.product)?.unit_price ?? 0;
  const total = lines.reduce((sum, line) => sum + (isQuantity(line.quantity) ? priceOf(line) * Number(line.quantity) : 0), 0);
  const change = (at: number, part: Partial<Line>) => setLines(lines.map((line, i) => (i === at ? { ...line, ...part } : line)));

  // Only to help the user. The server checks everything again.
  const missing = [
    !customer && "Choose a customer.",
    lines.some((line) => !line.product) && "Choose a product on every line.",
    new Set(lines.map((line) => line.product)).size < lines.length && "Put each product on one line, with its full quantity.",
    !lines.every((line) => isQuantity(line.quantity)) && "Quantities are whole numbers from 1 to 10,000.",
    (!date || date > today) && "The date must be today or earlier.",
  ].find((message) => message !== false);

  async function save() {
    setSaving(true); // Also switches the button off, so a double click can't make two orders.
    setProblem(undefined);
    try {
      const items = lines.map((line) => ({ product: line.product, quantity: Number(line.quantity) }));
      const result = await app.callServerTool({ name: "create_order", arguments: { customer, items, order_date: date } });
      if (result.isError || !result.structuredContent) {
        const text = textOf(result) ?? "";
        // Any other answer means the order may be there. Trying again could save it twice.
        if (!text.startsWith("Nothing was saved.")) setUnsure(true);
        return setProblem(text || "The server did not confirm the order.");
      }
      const saved = result.structuredContent as unknown as SavedOrder;
      setRemembered({ version: 1, saved });
      await tellModel(saved);
    } catch {
      setUnsure(true);
      setProblem("The chat did not confirm the order.");
    } finally {
      setSaving(false);
    }
  }

  /** The model doesn't see calls from a widget. Without this, it might offer to save the order again. */
  async function tellModel(order: SavedOrder) {
    if (!app.getHostCapabilities()?.updateModelContext) return;
    const text = `The user saved order #${order.order_id} with the form: ${order.customer}, ${order.order_date}, total ${order.total} ${order.currency}. Don't record it again.`;
    // The order is saved either way, so a failure here must not look like a failed order.
    await app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => undefined);
  }

  const locked = saving || unsure;
  // Not a <form>: a host's sandbox may block submitting one. A button's click always works.
  return (
    <div role="group" aria-label="New order">
      <strong>New order</strong>
      {notFound.length > 0 && <p className="soft">Not in the list, so please choose: {notFound.join(", ")}.</p>}
      <div className="fields">
        <label>
          Customer
          <select value={customer} disabled={locked} onChange={(e) => setCustomer(e.target.value)}>
            <option value="">Choose…</option>
            {customers.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        <label>
          Date
          <input type="date" value={date} max={today} disabled={locked} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>
      {lines.map((line, at) => (
        <div className="fields" key={at}>
          <label>
            Product
            <select value={line.product} disabled={locked} onChange={(e) => change(at, { product: e.target.value })}>
              <option value="">Choose…</option>
              {products.map(({ product, unit_price }) => (
                // create_order takes each product once, so one already on another line is off.
                <option key={product} value={product} disabled={lines.some((other, i) => i !== at && other.product === product)}>
                  {product} ({amount(unit_price)})
                </option>
              ))}
            </select>
          </label>
          <label className="quantity">
            Quantity
            <input inputMode="numeric" value={line.quantity} disabled={locked} onChange={(e) => change(at, { quantity: e.target.value.trim() })} />
          </label>
          <button type="button" aria-label={`Remove line ${at + 1}`} disabled={locked || lines.length === 1} onClick={() => setLines(lines.filter((_, i) => i !== at))}>
            ×
          </button>
        </div>
      ))}
      <button type="button" disabled={locked || lines.length >= Math.min(50, products.length)} onClick={() => setLines([...lines, { product: "", quantity: "1" }])}>
        Add a product
      </button>
      {(data.more_customers || data.more_products) && <p className="soft">These lists show only the first 200. For any other, give the order in the chat.</p>}
      {problem && <p role="alert">{problem}</p>}
      {unsure && <p>It may have been saved. Ask the chat to list the latest orders before you make it again.</p>}
      <div className="pager">
        <span role="status">
          <strong>
            Total: {amount(total)} {currency}
          </strong>
          {missing && <span className="soft"> {missing}</span>}
        </span>
        <button type="button" className="main" disabled={locked || missing !== undefined} onClick={save}>
          {saving ? "Saving…" : "Save order"}
        </button>
      </div>
    </div>
  );
}

function Receipt({ order }: { order: SavedOrder }) {
  return (
    <div role="status">
      <strong>Order #{order.order_id} is saved</strong>
      <p className="soft">
        {order.customer}, {order.order_date}
      </p>
      <ul>
        {order.items.map((item) => (
          <li key={item.product}>
            {amount(item.quantity)} x {item.product}: {amount(item.line_total)} {order.currency}
          </li>
        ))}
      </ul>
      <strong>
        Total: {amount(order.total)} {order.currency}
      </strong>
    </div>
  );
}

renderWidget("Stockroom order form", OrderForm);
