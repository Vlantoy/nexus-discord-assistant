#!/usr/bin/env node
/**
 * Local stdio MCP proxy for NEXUS.
 * Lets any local MCP host (Claude Desktop, Cursor, Antigravity) talk over stdio
 * to the live running NEXUS Discord Voice Bot HTTP MCP server (default http://127.0.0.1:3737/mcp).
 */
import 'dotenv/config';
import readline from 'node:readline';

const MCP_URL = process.env.NEXUS_MCP_URL || `http://${process.env.MCP_HOST || '127.0.0.1'}:${process.env.MCP_PORT || 3737}/mcp`;
const MCP_TOKEN = (process.env.MCP_AUTH_TOKEN || '').trim();

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (MCP_TOKEN) {
    headers.Authorization = `Bearer ${MCP_TOKEN}`;
  }

  try {
    const res = await fetch(MCP_URL, {
      method: 'POST',
      headers,
      body: trimmed,
    });

    const text = await res.text();
    // Notifications return 202 with empty body
    if (!text || !text.trim()) return;

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('text/event-stream')) {
      for (const sseLine of text.split(/\r?\n/)) {
        if (sseLine.startsWith('data:')) {
          const payload = sseLine.slice(5).trim();
          if (payload) process.stdout.write(`${payload}\n`);
        }
      }
    } else {
      process.stdout.write(`${text.trim()}\n`);
    }
  } catch (err) {
    if (msg.id !== undefined && msg.id !== null) {
      const errorResp = {
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: -32002,
          message: `Cannot reach NEXUS Voice Bot at ${MCP_URL}. Is "npm start" running? (${err.message})`,
        },
      };
      process.stdout.write(`${JSON.stringify(errorResp)}\n`);
    }
  }
});
