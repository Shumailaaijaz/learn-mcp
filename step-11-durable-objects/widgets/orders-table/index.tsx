/** The orders table: one page of list_orders, with buttons for the pages around it. */
import { useState } from "react";
import { amount, counted } from "../format";
import { renderWidget, textOf, type WidgetProps } from "../shell";
import "./orders-table.css";

/** The parts of list_orders' result that the table shows. */
interface OrdersPage {
  orders: { order_id: number; order_date: string; customer: string; items: string; total: number }[];
  next_cursor: string | null;
  matching_orders: number;
  matching_revenue: number;
  currency: string;
}

function OrdersTable({ data, input, app }: WidgetProps<OrdersPage>) {
  const [pages, setPages] = useState([data]); // Every page opened so far, so going back needs no call.
  const [at, setAt] = useState(0);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string>();

  const page = pages[at]!;
  const { currency } = page;
  const first = pages.slice(0, at).reduce((count, { orders }) => count + orders.length, 1);
  // A page the model opened with a cursor starts somewhere in the middle, and we can't tell where.
  const range = input.cursor ? `${page.orders.length}` : `${first} to ${first + page.orders.length - 1}`;
  // Not every host lets a widget call tools. Then the user can still ask for more in the chat.
  const canCallTools = Boolean(app.getHostCapabilities()?.serverTools);
  const hasNext = at < pages.length - 1 || page.next_cursor !== null;

  async function next() {
    setProblem(undefined);
    if (at < pages.length - 1) return setAt(at + 1);
    setLoading(true);
    try {
      // The same filters as the model used. The server takes the company from the sign-in, as always.
      const result = await app.callServerTool({ name: "list_orders", arguments: { ...input, cursor: page.next_cursor } });
      if (result.isError || !result.structuredContent) return setProblem(textOf(result) ?? "The next page did not load. Try again.");
      setPages([...pages, result.structuredContent as unknown as OrdersPage]);
      setAt(at + 1);
    } catch {
      setProblem("The next page did not load. Try again.");
    } finally {
      setLoading(false);
    }
  }

  if (page.orders.length === 0) return <p>No orders match.</p>;
  return (
    <>
      <div className="scroll" tabIndex={0} role="region" aria-label="Orders">
        <table>
          <caption>
            <strong>{counted(page.matching_orders, "order")}</strong>, worth {amount(page.matching_revenue)} {currency}
          </caption>
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Date</th>
              <th scope="col">Customer</th>
              <th scope="col">Products</th>
              <th scope="col" className="number">
                Total ({currency})
              </th>
            </tr>
          </thead>
          <tbody>
            {page.orders.map((order) => (
              <tr key={order.order_id}>
                <th scope="row">#{order.order_id}</th>
                <td className="date">{order.order_date}</td>
                <td>{order.customer}</td>
                <td className="items">{order.items}</td>
                <td className="number">{amount(order.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {problem && <p role="alert">{problem}</p>}
      <div className="pager">
        <span role="status">{loading ? "Loading…" : `Showing ${range} of ${amount(page.matching_orders)}`}</span>
        {canCallTools && (at > 0 || hasNext) && (
          <>
            <button type="button" disabled={at === 0 || loading} onClick={() => (setProblem(undefined), setAt(at - 1))}>
              Previous
            </button>
            <button type="button" disabled={!hasNext || loading} onClick={next}>
              Next
            </button>
          </>
        )}
      </div>
    </>
  );
}

renderWidget("Stockroom orders table", OrdersTable);
