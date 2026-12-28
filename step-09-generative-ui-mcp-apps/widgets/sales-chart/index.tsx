/** The sales chart: columns for months, and bars for products or customers. */
import { useState } from "react";
import { amount, counted, monthName, short } from "../format";
import { renderWidget, type WidgetProps } from "../shell";
import "./sales-chart.css";

/** The parts of get_sales_summary's result that the chart shows. */
interface Summary {
  group_by: "month" | "product" | "customer";
  rows: { month?: string; product?: string; customer?: string; city?: string | null; revenue: number; orders?: number; units?: number }[];
  more_rows: boolean;
  total_revenue: number;
  total_orders: number;
  currency: string;
}

interface Month {
  month: string;
  revenue: number;
  orders: number;
}

function SalesChart({ data }: WidgetProps<Summary>) {
  const { group_by, rows, more_rows, total_revenue, total_orders, currency } = data;
  if (rows.length === 0) return <p>No sales in this period.</p>;
  return (
    <figure>
      <figcaption>
        <strong>Sales by {group_by}</strong>
        <span className="soft">
          {amount(total_revenue)} {currency} from {counted(total_orders, "order")}
        </span>
      </figcaption>
      {group_by === "month" ? <Columns months={everyMonth(rows)} currency={currency} /> : <Bars data={data} />}
      {more_rows && (
        <p className="soft">
          Only the {group_by === "month" ? "latest" : "first"} {rows.length} {group_by}s are shown. The total above counts all of them.
        </p>
      )}
    </figure>
  );
}

/** The tool leaves out a month with no sales. In a chart, that would hide the gap, so put it back as 0. */
function everyMonth(rows: Summary["rows"]): Month[] {
  const known = new Map(rows.map((row) => [row.month!, row]));
  const last = rows.at(-1)!.month!;
  const months: Month[] = [];
  for (const day = new Date(`${rows[0]!.month}-01T00:00:00Z`); ; day.setUTCMonth(day.getUTCMonth() + 1)) {
    const month = day.toISOString().slice(0, 7);
    if (month > last) return months;
    months.push({ month, revenue: known.get(month)?.revenue ?? 0, orders: known.get(month)?.orders ?? 0 });
  }
}

/** A round number at or above the highest value, so the lines behind the columns are easy to read. */
function roundUp(value: number): number {
  const size = 10 ** Math.floor(Math.log10(value || 1));
  return [1, 2, 4, 5, 6, 8, 10].map((step) => step * size).find((top) => top >= value)!;
}

function Columns({ months, currency }: { months: Month[]; currency: string }) {
  const best = months.reduce((a, b) => (b.revenue > a.revenue ? b : a));
  const [picked, setPicked] = useState<Month>();
  const shown = picked ?? best;
  const top = roundUp(best.revenue);
  return (
    <>
      <p role="status">
        {!picked && "Best month: "}
        {monthName(shown.month)}, <strong>{amount(shown.revenue)} {currency}</strong> from {counted(shown.orders, "order")}
      </p>
      <div className="columns" onMouseLeave={() => setPicked(undefined)}>
        {[top, top / 2, 0].map((value) => (
          <div key={value} className="line soft" style={{ bottom: `calc(24px + (100% - 32px) * ${value / top})` }} aria-hidden="true">
            {short(value)}
          </div>
        ))}
        {/* Buttons, so that a finger or the Tab key can pick a month as well as a mouse. */}
        {months.map((month, at) => (
          <button
            key={month.month}
            type="button"
            aria-label={`${monthName(month.month)}: ${amount(month.revenue)} ${currency} from ${counted(month.orders, "order")}`}
            data-picked={month.month === picked?.month}
            onMouseEnter={() => setPicked(month)}
            onFocus={() => setPicked(month)}
            onClick={() => setPicked(month)}
          >
            <span className="track">
              <span className="column" style={{ height: `${(month.revenue / top) * 100}%` }} />
            </span>
            {/* The year only where it starts, and every other name when there are many. */}
            <span className="soft name">{months.length <= 14 || at % 3 === 0 ? monthName(month.month, false) : ""}</span>
          </button>
        ))}
      </div>
      <p className="soft">
        {monthName(months[0]!.month)} to {monthName(months.at(-1)!.month)}, in {currency}
      </p>
    </>
  );
}

function Bars({ data: { group_by, rows, currency } }: { data: Summary }) {
  const top = Math.max(...rows.map((row) => row.revenue)) || 1;
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">{group_by === "product" ? "Product" : "Customer"}</th>
          <th scope="col" colSpan={2}>
            Revenue ({currency})
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, at) => (
          <tr key={at}>
            <th scope="row">
              {row.product ?? row.customer}
              <span className="soft">{row.units !== undefined ? counted(row.units, "unit") : [row.city, counted(row.orders ?? 0, "order")].filter(Boolean).join(", ")}</span>
            </th>
            <td className="track">
              <span className="bar" style={{ width: `${(row.revenue / top) * 100}%` }} />
            </td>
            <td className="number">{amount(row.revenue)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

renderWidget("Stockroom sales chart", SalesChart);
