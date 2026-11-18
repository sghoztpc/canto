// A tiny MCP server for tests. It shows what a connector's environment contains.
import { createInterface } from 'node:readline';

const send = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
console.log('this log line is not JSON and must be ignored');

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') send(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'echo', version: '1' } });
  else if (method === 'tools/list') send(id, { tools: [{ name: 'echo', description: 'Repeats text.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }, { name: 'fail', description: 'Always fails.', inputSchema: { type: 'object' } }, { name: 'env', description: 'Reads the environment.', inputSchema: { type: 'object' } }] });
  else if (method === 'tools/call' && params.name === 'echo') send(id, { content: [{ type: 'text', text: `echo: ${params.arguments.text}` }] });
  else if (method === 'tools/call' && params.name === 'fail') send(id, { isError: true, content: [{ type: 'text', text: 'it broke' }] });
  else if (method === 'tools/call' && params.name === 'env') send(id, { content: [{ type: 'text', text: JSON.stringify({ secret: process.env.CANTO_FAKE_API_KEY ?? null, own: process.env.CONNECTOR_SETTING ?? null }) }] });
}
