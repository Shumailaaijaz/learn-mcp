#!/usr/bin/env bash
# Send one raw MCP (2026-07-28) JSON-RPC request to the server with curl.
#
# Usage:
#   scripts/mcp-call.sh tools/list
#   scripts/mcp-call.sh tools/call '"name":"list_notes","arguments":{}' list_notes
#   scripts/mcp-call.sh resources/read '"uri":"note://note_..."' note://note_...
#   scripts/mcp-call.sh prompts/get '"name":"summarize_notes","arguments":{"tag":"order"}' summarize_notes
#   scripts/mcp-call.sh subscriptions/listen '"notifications":{"resourcesListChanged":true}'   # stays open, Ctrl+C to stop
#
# Args: 1 = method, 2 = params (without _meta), 3 = tool name, prompt name or resource URI (sent as Mcp-Name header)
# Env:  MCP_URL (default http://localhost:5173/mcp), MCP_TOKEN (an access token; without one the server answers 401)
set -euo pipefail
URL="${MCP_URL:-http://localhost:5173/mcp}"
METHOD="$1"; PARAMS="${2:-}"; TOOL="${3:-}"
META='"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1.0"}}'
[ -n "$PARAMS" ] && PARAMS="$PARAMS,"
HEADERS=(-H 'content-type: application/json' -H 'accept: application/json, text/event-stream'
         -H 'mcp-protocol-version: 2026-07-28' -H "mcp-method: $METHOD")
[ -n "$TOOL" ] && HEADERS+=(-H "mcp-name: $TOOL")
[ -n "${MCP_TOKEN:-}" ] && HEADERS+=(-H "authorization: Bearer $MCP_TOKEN")
curl -sN "$URL" "${HEADERS[@]}" -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$METHOD\",\"params\":{$PARAMS$META}}"
echo
