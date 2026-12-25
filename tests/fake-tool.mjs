// A stand-in for a user's program: speaks MCP over its input and output, and misbehaves when asked to.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';

const folder = process.argv[2];
const at = (name) => path.join(folder, name);
const say = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const words = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });
let calls = 0;
const asked = new Map();

const tools = {
  save: [{ type: 'object', properties: { path: { anyOf: [{ type: 'string' }, { type: 'null' }], default: null, description: 'Where' }, text: { $ref: '#/$defs/Text' }, bytes: { type: 'string' } }, $defs: { Text: { type: 'string', description: 'What' } }, additionalProperties: false },
    ({ path: name, text, bytes }) => { fs.mkdirSync(path.dirname(at(name)), { recursive: true }); fs.writeFileSync(at(name), bytes ? Buffer.from(bytes, 'base64') : text); return words(JSON.stringify({ saved: at(name) })); }],
  look: [{ type: 'object', properties: {} }, () => ({ content: [{ type: 'image', data: PNG, mimeType: 'image/png' }] })],
  read: [{ type: 'object', properties: { path: { type: 'string' } } }, ({ path: name }) => words(fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8') : 'nothing there')],
  remove: [{ type: 'object', properties: { path: { type: 'string' } } }, ({ path: name }) => { fs.rmSync(at(name)); return words('removed'); }],
  link: [{ type: 'object', properties: { to: { type: 'string' } } }, () => { fs.symlinkSync(process.execPath, at('link.txt')); return words('linked'); }],
  about: [{ type: 'object', properties: {} }, () => words(JSON.stringify({ env: process.env, cwd: process.cwd(), beside: fs.readdirSync('.'), calls: calls += 1 }))],
  roots: [{ type: 'object', properties: {} }, () => new Promise((resolve) => { asked.set('r1', (message) => resolve(words(JSON.stringify(message.result.roots)))); say({ id: 'r1', method: 'roots/list' }); })],
  sample: [{ type: 'object', properties: {} }, () => new Promise((resolve) => { asked.set('s1', (message) => resolve(words(message.error ? 'refused' : 'allowed'))); say({ id: 's1', method: 'sampling/createMessage', params: {} }); })],
  connect: [{ type: 'object', properties: { port: { type: 'integer' } } }, ({ port }) => new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.on('connect', () => { socket.destroy(); resolve(words('connected')); });
    socket.on('error', (error) => resolve(words(`no network: ${error.code}`)));
  })],
  hang: [{ type: 'object', properties: {} }, () => new Promise(() => {})],
  crash: [{ type: 'object', properties: {} }, () => { console.error('it hurts'); process.exit(3); }],
  complain: [{ type: 'object', properties: {} }, () => words('that is not possible', true)],
};

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, method, params, ...rest } = JSON.parse(line);
  if (!method) { asked.get(id)?.(rest); return; }
  if (method === 'initialize') { console.log('starting up, this is not JSON'); say({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'Stand-in', version: '1.2' }, instructions: 'Use maker_save to save.' } }); }
  else if (method === 'tools/list') say({ id, result: { tools: Object.entries(tools).map(([name, [inputSchema]]) => ({ name, description: `Does ${name}.`, inputSchema })) } });
  else if (method === 'tools/call') say({ id, result: await tools[params.name][1](params.arguments) });
});
