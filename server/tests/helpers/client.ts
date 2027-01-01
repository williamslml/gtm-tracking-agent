/** El servidor completo en memoria: llamar herramientas y contestar sus diálogos. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { createServer } from '../../src/mcp/server.js';

export const accept: ElicitResult = { action: 'accept', content: { confirmo: true } };
export const decline: ElicitResult = { action: 'decline' };

export async function connect(answer: ElicitResult = accept) {
  const { server } = createServer();
  const client = new Client({ name: 'prueba', version: '1' }, { capabilities: { elicitation: { form: {} } } });
  const questions: string[] = [];
  client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
    questions.push(params.message);
    return answer;
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    return { error: result.isError === true, text, data: result.isError ? null : JSON.parse(text) };
  };
  return { call, questions, client };
}
