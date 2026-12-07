import http from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { config } from '../config.js';
import { createNexusMcpServer } from './tools.js';

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    const maxBytes = 2 * 1024 * 1024; // 2 MB cap

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) return resolve(undefined);
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve(undefined);
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err.message}`));
      }
    });

    req.on('error', reject);
  });
}

function isAuthorized(req, url) {
  if (!config.mcpAuthToken) return true;

  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token === config.mcpAuthToken) return true;
  }

  const apiKey = req.headers['x-api-key'];
  if (typeof apiKey === 'string' && apiKey.trim() === config.mcpAuthToken) {
    return true;
  }

  const queryToken = url?.searchParams?.get('token');
  if (queryToken && queryToken.trim() === config.mcpAuthToken) {
    return true;
  }

  return false;
}

/**
 * Start the Streamable HTTP MCP Server so Muse AI (via Custom Connector + tunnel)
 * or local MCP clients can connect directly to NEXUS without any LLM API key.
 */
export function startMcpHttpServer(hub, options = {}) {
  const host = options.host ?? config.mcpHost;
  const port = options.port ?? config.mcpPort;

  const httpServer = http.createServer(async (req, res) => {
    // CORS headers for cloud MCP connectors & web inspectors
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, Mcp-Session-Id');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    // Public health check
    if (url.pathname === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          service: 'nexus-discord-voice-mcp',
          status: hub.bridge.getStatus(),
          unreadVoiceCommands: hub.getVoiceCommands({ unacknowledgedOnly: true }).length,
          activeAlerts: hub.listAlerts().length,
        })
      );
      return;
    }

    // Lightweight polling endpoint for Muse AI 5-second background hooks (true 2-way auto-wake!)
    // Returns 204 No Content when idle, or 200 JSON with unread "Bé ơi..." commands when triggered.
    if (url.pathname === '/api/poll' && req.method === 'GET') {
      if (!isAuthorized(req, url)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      const peek = url.searchParams.get('peek') === '1' || url.searchParams.get('peek') === 'true';
      const waitSec = Number.parseInt(url.searchParams.get('wait') || '0', 10);

      let commands = hub.getVoiceCommands({
        unacknowledgedOnly: true,
        markAcknowledged: !peek,
        limit: 10,
      });

      // Optional long-poll (?wait=4 or ?wait=25) returns the exact millisecond a "Bé ơi..." arrives!
      if (commands.length === 0 && Number.isFinite(waitSec) && waitSec > 0 && !peek) {
        const waited = await hub.waitForVoiceCommand(Math.min(25, waitSec));
        if (!waited.timedOut && waited.command) {
          commands = [waited.command];
        }
      }

      if (commands.length === 0) {
        res.writeHead(204);
        res.end();
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          count: commands.length,
          commands,
        })
      );
      return;
    }

    // MCP Streamable HTTP endpoint
    if (url.pathname === '/mcp') {
      if (!isAuthorized(req, url)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32001, message: 'Unauthorized: provide Authorization: Bearer <MCP_AUTH_TOKEN>' },
            id: null,
          })
        );
        return;
      }

      if (req.method === 'POST') {
        let parsedBody;
        try {
          parsedBody = await readJsonBody(req);
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              error: { code: -32700, message: err.message },
              id: null,
            })
          );
          return;
        }

        const mcpServer = createNexusMcpServer(hub);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined, // Stateless mode: ideal for cloud MCP connectors like Muse AI
          enableJsonResponse: true,
        });

        res.on('close', () => {
          void transport.close();
          void mcpServer.close();
        });

        try {
          await mcpServer.connect(transport);
          await transport.handleRequest(req, res, parsedBody);
        } catch (err) {
          console.error('[MCP-HTTP] Request error:', err);
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                error: { code: -32603, message: 'Internal MCP server error' },
                id: null,
              })
            );
          }
        }
        return;
      }

      if (req.method === 'GET' || req.method === 'DELETE') {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32000, message: 'Stateless MCP server accepts POST /mcp requests.' },
            id: null,
          })
        );
        return;
      }
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not Found. Use POST /mcp or GET /health.' }));
  });

  return new Promise((resolve, reject) => {
    httpServer.on('error', reject);
    httpServer.listen(port, host, () => {
      const addr = httpServer.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      console.log(`[MCP-HTTP] Listening on http://${host}:${boundPort}/mcp (health: /health)`);
      resolve({ server: httpServer, host, port: boundPort });
    });
  });
}
