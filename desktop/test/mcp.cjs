// Minimal standalone stdio server for testing packaged MCP discovery.
const lines = require('node:readline').createInterface({ input: process.stdin })
lines.on('line', line => {
  const { method, params, id } = JSON.parse(line)
  if (id === undefined) return
  const result = method === 'initialize' ? {
    protocolVersion: params.protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: 'fixture', version: '1.0.0' }
  } : method === 'tools/list' ? {
    tools: [{ name: 'echo', description: 'Return text', inputSchema: { type: 'object' } }]
  } : {}
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
})
