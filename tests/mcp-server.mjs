import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { appendFileSync } from 'node:fs'
import { z } from 'zod'

const server = new McpServer({ name: 'test', version: '1.0.0' })
server.registerTool('echo', { description: 'Repeats text.', inputSchema: { text: z.string() } }, async ({ text }) => {
  if (process.env.CALL_LOG) appendFileSync(process.env.CALL_LOG, 'called\n')
  return { content: [{ type: 'text', text: `echo ${text} secret=${process.env.TEST_SECRET ?? 'none'} leaked=${process.env.SHOULD_NOT_LEAK ?? 'none'}` }] }
})
server.registerTool('shout', { description: 'Repeats text loudly.', inputSchema: { text: z.string() } }, async ({ text }) => (text === 'fail' ? { isError: true, content: [{ type: 'text', text: 'it broke' }] } : { content: [{ type: 'text', text: text.toUpperCase() }] }))
await server.connect(new StdioServerTransport())
