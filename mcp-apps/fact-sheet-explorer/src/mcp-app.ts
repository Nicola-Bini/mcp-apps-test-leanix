/// <reference types="vite/client" />
import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import "./mcp-app.css";

// Imported directly, `McpUiHostContext`'s re-export chain trips up tsc (TS2460).
type HostContext = Parameters<NonNullable<App["onhostcontextchanged"]>>[0];

interface GraphNode {
  id: string;
  name: string;
  type: string;
  isCenter?: boolean;
  isAggregate?: boolean;
  count?: number;
}

interface GraphEdge {
  source: string;
  target: string;
  relation: string;
}

interface FactSheetGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

// Fixed colors for common Fact Sheet types; anything else falls back to a
// deterministic hash-based color so it's still consistent across renders.
const TYPE_COLORS: Record<string, string> = {
  Application: "#4C6EF5",
  ITComponent: "#12B886",
  BusinessCapability: "#F59F00",
  Provider: "#E64980",
  DataObject: "#7048E8",
  Process: "#15AABF",
  Project: "#FA5252",
  TechStack: "#82C91E",
  Interface: "#FD7E14",
  UserGroup: "#868E96",
};

function colorForType(type: string): string {
  const fixed = TYPE_COLORS[type];
  if (fixed) return fixed;
  let hash = 0;
  for (let i = 0; i < type.length; i++) hash = (hash * 31 + type.charCodeAt(i)) | 0;
  return `hsl(${Math.abs(hash) % 360}, 65%, 55%)`;
}

const container = document.getElementById("app")!;
const app = new App({ name: "Fact Sheet Graph", version: "0.1.0" });

function extractGraph(result: CallToolResult): FactSheetGraph | null {
  const structured = result.structuredContent as FactSheetGraph | undefined;
  if (!structured?.nodes) return null;
  return structured;
}

function renderEmpty(message: string) {
  container.innerHTML = `<div class="graph-empty">${message}</div>`;
}

function renderGraph(graph: FactSheetGraph) {
  if (graph.nodes.length === 0) {
    renderEmpty("No Fact Sheet data to display.");
    return;
  }

  container.innerHTML = "";

  const width = container.clientWidth || 640;
  const height = container.clientHeight || 480;
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) * 0.36;

  const center = graph.nodes.find((n) => n.isCenter);
  const others = graph.nodes.filter((n) => !n.isCenter);

  const positions = new Map<string, { x: number; y: number }>();
  if (center) positions.set(center.id, { x: cx, y: cy });
  others.forEach((node, i) => {
    const angle = (i / Math.max(others.length, 1)) * Math.PI * 2 - Math.PI / 2;
    positions.set(node.id, {
      x: cx + radius * Math.cos(angle),
      y: cy + radius * Math.sin(angle),
    });
  });

  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.style.display = "block";

  for (const edge of graph.edges) {
    const from = positions.get(edge.source);
    const to = positions.get(edge.target);
    if (!from || !to) continue;
    const line = document.createElementNS(svgNS, "line");
    line.setAttribute("x1", String(from.x));
    line.setAttribute("y1", String(from.y));
    line.setAttribute("x2", String(to.x));
    line.setAttribute("y2", String(to.y));
    line.setAttribute("stroke", "var(--border-color, #ccc)");
    line.setAttribute("stroke-width", "1.5");
    svg.appendChild(line);
  }

  for (const node of graph.nodes) {
    const pos = positions.get(node.id);
    if (!pos) continue;
    const r = node.isCenter ? 28 : node.isAggregate ? 20 : 16;

    const g = document.createElementNS(svgNS, "g");
    g.style.cursor = node.isAggregate || node.isCenter ? "default" : "pointer";

    const circle = document.createElementNS(svgNS, "circle");
    circle.setAttribute("cx", String(pos.x));
    circle.setAttribute("cy", String(pos.y));
    circle.setAttribute("r", String(r));
    circle.setAttribute("fill", colorForType(node.type));
    circle.setAttribute("stroke", node.isCenter ? "var(--text-color, #111)" : "var(--background, #fff)");
    circle.setAttribute("stroke-width", node.isCenter ? "3" : "2");
    g.appendChild(circle);

    const label = document.createElementNS(svgNS, "text");
    label.setAttribute("x", String(pos.x));
    label.setAttribute("y", String(pos.y + r + 14));
    label.setAttribute("text-anchor", "middle");
    label.setAttribute("font-size", "11");
    label.setAttribute("fill", "var(--text-color, #333)");
    label.textContent = node.name.length > 22 ? `${node.name.slice(0, 20)}…` : node.name;
    g.appendChild(label);

    if (!node.isCenter && !node.isAggregate) {
      g.addEventListener("click", () => recenterOn(node.id));
    }

    svg.appendChild(g);
  }

  container.appendChild(svg);
}

async function recenterOn(id: string) {
  try {
    const result = await app.callServerTool({ name: "view_fact_sheet_graph", arguments: { id } });
    const graph = extractGraph(result);
    if (graph) renderGraph(graph);
  } catch (e) {
    console.error("Failed to recenter graph:", e);
  }
}

function handleHostContextChanged(ctx: HostContext) {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

app.ontoolresult = (result) => {
  const graph = extractGraph(result);
  if (graph) {
    renderGraph(graph);
  } else {
    renderEmpty("Received an unexpected tool result.");
  }
};

app.onhostcontextchanged = handleHostContextChanged;

renderEmpty("Waiting for Fact Sheet data…");

app.connect()
  .then(() => {
    const ctx = app.getHostContext();
    if (ctx) handleHostContextChanged(ctx);
  })
  .catch((e: unknown) => console.error("Failed to connect app:", e));
