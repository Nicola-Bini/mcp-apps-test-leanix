import fs from "node:fs/promises";
import path from "node:path";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { LeanixUtils } from "../../leanix_utils/leanix_utils.js";

const leanix = new LeanixUtils({
  host: process.env.LEANIX_HOST!,
  apiToken: process.env.LEANIX_API_TOKEN!,
});

const DIST_DIR = path.join(import.meta.dirname, "dist");
const graphResourceUri = "ui://fact-sheet-explorer/mcp-app.html";

export function createServer(): McpServer {
  const server = new McpServer({
    name: "leanix-fact-sheet-explorer",
    version: "0.1.0",
  });

  server.registerTool(
    "search_fact_sheets",
    {
      description: "Search LeanIX Fact Sheets by name and/or type",
      inputSchema: {
        name: z.string().optional().describe("Full-text search term"),
        factSheetType: z.string().optional().describe("Fact Sheet type, e.g. Application"),
      },
    },
    async ({ name, factSheetType }) => {
      const results = await leanix.searchFactSheets({ name, factSheetType });
      return {
        content: [{ type: "text", text: JSON.stringify(results, null, 2) }],
      };
    },
  );

  server.registerTool(
    "get_fact_sheet",
    {
      description: "Get a single LeanIX Fact Sheet by ID",
      inputSchema: {
        id: z.string().describe("Fact Sheet ID"),
      },
    },
    async ({ id }) => {
      const factSheet = await leanix.getFactSheet(id);
      return {
        content: [{ type: "text", text: JSON.stringify(factSheet, null, 2) }],
      };
    },
  );

  server.registerTool(
    "update_fact_sheet",
    {
      description: "Update a LeanIX Fact Sheet using JSON patch operations",
      inputSchema: {
        id: z.string().describe("Fact Sheet ID"),
        patches: z
          .array(
            z.object({
              op: z.enum(["add", "replace", "remove"]),
              path: z.string(),
              value: z.string().optional(),
            }),
          )
          .describe("JSON patch operations to apply"),
        comment: z.string().optional(),
      },
    },
    async ({ id, patches, comment }) => {
      const updated = await leanix.updateFactSheet(id, patches, comment);
      return {
        content: [{ type: "text", text: JSON.stringify(updated, null, 2) }],
      };
    },
  );

  // Two-part registration: tool + resource, tied together by resourceUri.
  registerAppTool(
    server,
    "view_fact_sheet_graph",
    {
      title: "View Fact Sheet Graph",
      description:
        "Show an interactive relationship graph for a LeanIX Fact Sheet: the given Fact " +
        "Sheet in the center, related Fact Sheets linked around it, color-coded by type. " +
        "Relation groups with many members are shown as a single aggregate node.",
      inputSchema: {
        id: z.string().describe("Fact Sheet ID to center the graph on"),
      },
      outputSchema: {
        nodes: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            type: z.string(),
            isCenter: z.boolean().optional(),
            isAggregate: z.boolean().optional(),
            count: z.number().optional(),
          }),
        ),
        edges: z.array(
          z.object({
            source: z.string(),
            target: z.string(),
            relation: z.string(),
          }),
        ),
      },
      _meta: { ui: { resourceUri: graphResourceUri } },
    },
    async ({ id }) => {
      const graph = await leanix.getFactSheetGraph(id);
      return {
        content: [
          { type: "text", text: `Graph centered on ${id}: ${graph.nodes.length} nodes, ${graph.edges.length} edges` },
        ],
        structuredContent: { nodes: graph.nodes, edges: graph.edges },
      };
    },
  );

  registerAppResource(
    server,
    "Fact Sheet Graph",
    graphResourceUri,
    { description: "Interactive relationship graph for a Fact Sheet" },
    async () => {
      const html = await fs.readFile(path.join(DIST_DIR, "mcp-app.html"), "utf-8");
      return {
        contents: [{ uri: graphResourceUri, mimeType: RESOURCE_MIME_TYPE, text: html }],
      };
    },
  );

  return server;
}
