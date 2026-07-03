export interface LeanixConfig {
  host: string;
  apiToken: string;
}

export interface FactSheetPatch {
  op: "add" | "replace" | "remove";
  path: string;
  value?: string;
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
}

interface GraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message: string }>;
}

export interface FactSheetGraphNode {
  id: string;
  name: string;
  type: string;
  isCenter?: boolean;
  isAggregate?: boolean;
  count?: number;
}

export interface FactSheetGraphEdge {
  source: string;
  target: string;
  relation: string;
}

export interface FactSheetGraph {
  nodes: FactSheetGraphNode[];
  edges: FactSheetGraphEdge[];
}

export class LeanixUtils {
  private host: string;
  private apiToken: string;
  private cachedToken: string | null = null;
  private cachedTokenExpiresAt = 0;
  private relationFieldsCache = new Map<string, string[]>();

  constructor(config: LeanixConfig) {
    this.host = config.host;
    this.apiToken = config.apiToken;
  }

  private async getAccessToken(): Promise<string> {
    if (this.cachedToken && Date.now() < this.cachedTokenExpiresAt) {
      return this.cachedToken;
    }

    const basicAuth = Buffer.from(`apitoken:${this.apiToken}`).toString("base64");
    const res = await fetch(`https://${this.host}/services/mtm/v1/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basicAuth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });

    if (!res.ok) {
      throw new Error(`LeanIX auth failed: ${res.status} ${res.statusText}`);
    }

    const token = (await res.json()) as TokenResponse;
    this.cachedToken = token.access_token;
    // refresh 30s before actual expiry to avoid edge-of-window failures
    this.cachedTokenExpiresAt = Date.now() + (token.expires_in - 30) * 1000;
    return this.cachedToken;
  }

  async executeGraphQL<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
    const accessToken = await this.getAccessToken();
    const res = await fetch(`https://${this.host}/services/pathfinder/v1/graphql`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });

    if (!res.ok) {
      throw new Error(`LeanIX GraphQL request failed: ${res.status} ${res.statusText}`);
    }

    const json = (await res.json()) as GraphQLResponse<T>;
    if (json.errors?.length) {
      throw new Error(`LeanIX GraphQL error: ${json.errors.map((e) => e.message).join("; ")}`);
    }
    return json.data as T;
  }

  async searchFactSheets(params: { name?: string; factSheetType?: string } = {}) {
    const query = `
      query SearchFactSheets($filter: FilterInput) {
        allFactSheets(filter: $filter) {
          edges {
            node {
              id
              name
              type
              description
            }
          }
        }
      }
    `;

    const facetFilters = params.factSheetType
      ? [{ facetKey: "FactSheetTypes", keys: [params.factSheetType] }]
      : undefined;

    const filter = {
      fullTextSearch: params.name,
      facetFilters,
    };

    const data = await this.executeGraphQL<{
      allFactSheets: { edges: Array<{ node: Record<string, unknown> }> };
    }>(query, { filter });

    return data.allFactSheets.edges.map((edge) => edge.node);
  }

  async getFactSheet(id: string) {
    const query = `
      query GetFactSheet($id: ID!) {
        factSheet(id: $id) {
          id
          name
          type
          description
          rev
        }
      }
    `;

    const data = await this.executeGraphQL<{ factSheet: Record<string, unknown> }>(query, { id });
    return data.factSheet;
  }

  async updateFactSheet(id: string, patches: FactSheetPatch[], comment = "Updated via MCP") {
    const query = `
      mutation UpdateFactSheet($id: ID!, $patches: [Patch]!, $comment: String) {
        updateFactSheet(id: $id, patches: $patches, comment: $comment) {
          factSheet {
            id
            name
            rev
          }
        }
      }
    `;

    const data = await this.executeGraphQL<{
      updateFactSheet: { factSheet: Record<string, unknown> };
    }>(query, { id, patches, comment });

    return data.updateFactSheet.factSheet;
  }

  // Relation field names (e.g. relApplicationToITComponent) differ per FactSheet
  // type, so they're discovered via introspection rather than hardcoded.
  private async getRelationFieldNames(factSheetType: string): Promise<string[]> {
    const cached = this.relationFieldsCache.get(factSheetType);
    if (cached) return cached;

    const query = `
      query IntrospectRelationFields($name: String!) {
        __type(name: $name) {
          fields { name type { name kind } }
        }
      }
    `;

    const data = await this.executeGraphQL<{
      __type: { fields: Array<{ name: string; type: { name: string | null; kind: string } }> } | null;
    }>(query, { name: factSheetType });

    // Relation fields are Connection objects (e.g. RelApplicationToITComponentConnection),
    // not just anything whose name happens to start with "rel" (e.g. "release" is a plain String).
    const fieldNames = (data.__type?.fields ?? [])
      .filter((f) => f.name.startsWith("rel") && f.type.kind === "OBJECT" && f.type.name?.endsWith("Connection"))
      .map((f) => f.name);

    this.relationFieldsCache.set(factSheetType, fieldNames);
    return fieldNames;
  }

  async getFactSheetGraph(id: string, aggregateThreshold = 8): Promise<FactSheetGraph> {
    const center = await this.getFactSheet(id);
    if (!center) {
      throw new Error(`Fact Sheet not found: ${id}`);
    }
    const factSheetType = center.type as string;

    const relationFields = await this.getRelationFieldNames(factSheetType);
    const relationFragment = relationFields
      .map(
        (field) => `
        ${field} {
          totalCount
          edges { node { factSheet { id name type } } }
        }`,
      )
      .join("\n");

    const query = `
      query GetFactSheetGraph($id: ID!) {
        factSheet(id: $id) {
          ... on ${factSheetType} {
            ${relationFragment}
          }
        }
      }
    `;

    type RelationConnection = {
      totalCount: number;
      edges: Array<{ node: { factSheet: { id: string; name: string; type: string } | null } }>;
    };

    const data = await this.executeGraphQL<{
      factSheet: Record<string, RelationConnection | null>;
    }>(query, { id });

    const nodesById = new Map<string, FactSheetGraphNode>();
    nodesById.set(center.id as string, {
      id: center.id as string,
      name: center.name as string,
      type: factSheetType,
      isCenter: true,
    });

    const edges: FactSheetGraphEdge[] = [];

    for (const field of relationFields) {
      const connection = data.factSheet[field];
      if (!connection || connection.totalCount === 0) continue;

      if (connection.totalCount > aggregateThreshold) {
        const sampleType = connection.edges[0]?.node?.factSheet?.type ?? field;
        const aggregateId = `aggregate:${field}`;
        nodesById.set(aggregateId, {
          id: aggregateId,
          name: `${connection.totalCount} × ${sampleType}`,
          type: sampleType,
          isAggregate: true,
          count: connection.totalCount,
        });
        edges.push({ source: center.id as string, target: aggregateId, relation: field });
        continue;
      }

      for (const edge of connection.edges) {
        const target = edge.node.factSheet;
        if (!target) continue;
        nodesById.set(target.id, { id: target.id, name: target.name, type: target.type });
        edges.push({ source: center.id as string, target: target.id, relation: field });
      }
    }

    return { nodes: [...nodesById.values()], edges };
  }
}
