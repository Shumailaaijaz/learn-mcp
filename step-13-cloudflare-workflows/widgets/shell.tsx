/**
 * What every widget shares: the connection to the app that shows it (Claude, ChatGPT or any
 * other MCP Apps host), the host's colours and fonts, and the waiting and error states.
 * It uses only the standard MCP Apps API, so nothing here knows which host it is in.
 */
import type { App, McpUiToolResultNotification } from "@modelcontextprotocol/ext-apps";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useState, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

export type ToolResult = McpUiToolResultNotification["params"];

/** What a widget gets. */
export interface WidgetProps<Data> {
  /** The tool's structured result. */
  data: Data;
  /** What the model called the tool with. */
  input: Record<string, unknown>;
  /** The connection to the host, to call tools through. */
  app: App;
}

/** The text of a result, which is where a tool explains an error. */
export const textOf = (result: ToolResult) => result.content?.find((part) => part.type === "text")?.text;

function Shell<Data>({ name, Widget }: { name: string; Widget: ComponentType<WidgetProps<Data>> }) {
  const [input, setInput] = useState<Record<string, unknown>>({});
  const [latest, setLatest] = useState<{ result: ToolResult; count: number }>();
  const { app, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    // Before the connection opens, or a quick result could arrive with nobody listening.
    onAppCreated: (created) => {
      created.addEventListener("toolinput", (params) => setInput(params.arguments ?? {}));
      created.addEventListener("toolresult", (result) => setLatest((before) => ({ result, count: (before?.count ?? 0) + 1 })));
    },
  });
  useHostStyles(app, app?.getHostContext());

  if (error) return <p role="alert">This screen could not connect to the chat. The answer is in the text of the reply.</p>;
  if (!app || !latest) return <p role="status">Loading…</p>;
  const { result, count } = latest;
  if (result.isError || !result.structuredContent) return <p role="alert">{textOf(result) ?? "The tool returned nothing to show."}</p>;

  // On a phone, the host says how much room its own buttons and the notch need.
  const inset = app.getHostContext()?.safeAreaInsets;
  const padding = inset && `${inset.top}px ${inset.right}px ${inset.bottom}px ${inset.left}px`;
  return (
    <div style={{ padding }}>
      {/* The server checked the data against the tool's output schema. The key starts the widget afresh for a new result. */}
      <Widget key={count} data={result.structuredContent as Data} input={input} app={app} />
    </div>
  );
}

export function renderWidget<Data>(name: string, Widget: ComponentType<WidgetProps<Data>>): void {
  createRoot(document.getElementById("root")!).render(<Shell name={name} Widget={Widget} />);
}
