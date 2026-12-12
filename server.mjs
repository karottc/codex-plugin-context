import {
  Server, StdioServerTransport,
  CallToolRequestSchema, ListResourcesRequestSchema, ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema, ReadResourceRequestSchema,
} from './vendor/mcp.mjs';
import { readFileSync } from 'node:fs';
import { serveShared } from './transport.mjs';
import { readMeter, summary } from './analyzer.mjs';
import { readGitBranch } from './reader.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const { version } = JSON.parse(read('./plugin.json'));

// The host accepts one self-contained HTML resource. Use the source files as-is
// and keep the whole panel in memory for the lifetime of this worker.
const scripts = [
  read('./vendor/mcp-apps.js'),
  `const version = ${JSON.stringify(version)};`,
  read('./panel/format.mjs'),
  read('./panel/view.js'),
  read('./panel/turns.js'),
  read('./panel/app.js'),
].join('\n').replace(/<\/script/gi, '<\\/script');
const panel = read('./panel/index.html')
  .replace('<!--STYLE-->', () => '<style>' + read('./panel/styles.css') + '</style>')
  .replace('<!--SCRIPT-->', () => '<script type="module">' + scripts + '</script>');

const uri = 'ui://context-meter/panel.html';
const resource = {
  uri,
  name: 'Context Meter',
  mimeType: 'text/html;profile=mcp-app',
  _meta: {
    ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } },
    'openai/ui': { availableDisplayModes: ['fullscreen', 'inline'], preferredDisplayMode: 'fullscreen' },
  },
};
const properties = {
  conversationId: {
    type: 'string',
    description: 'Omit to follow the current Codex thread. Set a UUID only to inspect a specific local thread.',
  },
  windowOverride: {
    type: 'integer',
    minimum: 0,
    maximum: 100000000,
    description: '0 for automatic window size.',
  },
};
const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
// MCP handshake, request IDs and cancellation belong to one client.
// Only the immutable panel and the analyzer's per-session caches are shared.
function createSession() {
  const server = new Server(
    { name: 'context-meter', title: 'Context Meter', version },
    { capabilities: { tools: {}, resources: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'show_context_card',
        title: 'Context Meter',
        annotations,
        description:
          'Open the local Codex context meter on request. Omit conversationId for the current thread. Returns usage statistics only.',
        inputSchema: { type: 'object', properties, additionalProperties: false },
        _meta: {
          ui: { resourceUri: uri },
          'openai/ui': { entrypoints: [{ type: 'thread' }, { type: 'global' }] },
          'openai/outputTemplate': uri,
        },
      },
      {
        name: 'refresh_context_card',
        title: '刷新用量',
        annotations,
        description: 'Update the selected session in Context Meter.',
        inputSchema: {
          type: 'object',
          properties: { ...properties, etag: { type: 'string' } },
          additionalProperties: false,
        },
        _meta: { ui: { visibility: ['app'] } },
      },
      {
        name: 'refresh_git_branch',
        title: '刷新工作区 Git 分支',
        annotations,
        description: 'Read the current branch of each repository in the selected conversation’s workspace.',
        inputSchema: {
          type: 'object',
          properties: { conversationId: properties.conversationId },
          additionalProperties: false,
        },
        _meta: { ui: { visibility: ['app'] } },
      },
    ],
  }));
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [resource] }));
  // Codex probes both resources/list and resources/templates/list at discovery time.
  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({ resourceTemplates: [] }));
  server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
    if (params.uri !== uri) throw new Error('Unknown resource');
    return {
      contents: [{ ...resource, text: panel }],
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const refresh = params.name === 'refresh_context_card';
    const args = params.arguments || {};
    // Codex app-server supplies this on each tools/call, including an empty entrypoint call.
    // Never share a "last active" ID between instances or fall back to another thread.
    const hostId = params._meta?.threadId || process.env.CODEX_THREAD_ID;
    if (params.name === 'refresh_git_branch') {
      const git = await readGitBranch(args.conversationId || hostId);
      return { content: [], _meta: { git } };
    }
    if (!refresh && params.name !== 'show_context_card') throw new Error('Unknown tool');
    const snap = await readMeter({
      conversationId: args.conversationId || hostId,
      windowOverride: args.windowOverride,
      etag: refresh ? args.etag : null,
      includeGit: !refresh,
    });
    if (typeof hostId === 'string' && /^[0-9a-f-]{36}$/i.test(hostId)) snap.hostId = hostId;
    // Only aggregate values go to the model. Keep previews in component-only metadata.
    const text = snap.unchanged ? '未变化' : summary(snap);
    return {
      content: [{ type: 'text', text }],
      structuredContent: { found: !!snap.found, summary: text },
      _meta: { snapshot: snap },
    };
  });
  return server;
}

if (process.argv[2] === '--shared') {
  serveShared(Number(process.argv[3]), process.argv[4], createSession);
} else {
  // Direct stdio entry for tests and protocol diagnostics.
  await createSession().connect(new StdioServerTransport());
}
