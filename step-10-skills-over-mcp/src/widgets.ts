/**
 * The screens (MCP Apps) this server can show, as ui:// resources. `npm run build:widgets`
 * makes the files.
 *
 * A widget's page is the same for every company and holds no data. The rows reach it only in
 * a tool's result, and that tool has already checked the caller's company.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import orderForm from "../dist/widgets/order-form.html?raw";
import ordersTable from "../dist/widgets/orders-table.html?raw";
import salesChart from "../dist/widgets/sales-chart.html?raw";

export const ORDERS_TABLE = "ui://stockroom/orders-table.html";
export const SALES_CHART = "ui://stockroom/sales-chart.html";
export const ORDER_FORM = "ui://stockroom/order-form.html";

const WIDGETS = [
  { uri: ORDERS_TABLE, title: "Orders table", description: "A table of single orders, newest first, with buttons for more pages. Shown by list_orders", html: ordersTable },
  { uri: SALES_CHART, title: "Sales chart", description: "A chart of sales totals: columns for months, bars for products or customers. Shown by get_sales_summary", html: salesChart },
  { uri: ORDER_FORM, title: "Order form", description: "A form to fill in and save one new order. Shown by open_order_form", html: orderForm },
];

export function registerWidgets(server: McpServer): void {
  for (const { uri, title, description, html } of WIDGETS) {
    // No outside address is listed, so the host lets the page load and call nothing by itself.
    const _meta = { ui: { csp: { connectDomains: [], resourceDomains: [] } } };
    registerAppResource(server, title, uri, { description, _meta }, () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html, _meta }],
    }));
  }
}
