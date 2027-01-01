import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { McpPreset } from '../shared/types'

type Launch = { command: string; args: string[]; env?: Record<string, string> } | { url: string }
interface Definition extends Omit<McpPreset, 'ready' | 'missing' | 'runs'> { /** Lowest version of Node.js it says it works with. */ node?: number; launch(option: string, data: string, tools: string): Launch }

const npx = (pkg: string, ...args: string[]) => ({ command: 'npx', args: ['-y', pkg, ...args] })
const uvx = (...args: string[]) => ({ command: 'uvx', args })

/**
 * Free tool servers that developers use a lot. Versions are fixed, so a new release never runs unseen.
 * Each was started once with exactly this command on 2026-12-27. Sources and the ones left out: docs/DECISIONS.md, D14.
 */
export const PRESETS: Definition[] = [
  { id: 'files', name: 'Files', group: 'Files and code', by: 'Model Context Protocol project', about: 'Read, write and search files in one folder you choose.', needs: 'node', node: 24, option: { kind: 'folder', label: 'Folder it may use' }, source: 'https://github.com/modelcontextprotocol/servers', launch: (folder) => npx('@modelcontextprotocol/server-filesystem@2.6.0', folder) },
  { id: 'git', name: 'Git', group: 'Files and code', by: 'Model Context Protocol project', about: 'Look at history and changes, commit, and work with branches in one repository.', needs: 'uv', option: { kind: 'folder', label: 'Repository folder' }, source: 'https://github.com/modelcontextprotocol/servers', launch: (folder) => uvx('mcp-server-git==2026.12.25', '--repository', folder) },
  { id: 'github', name: 'GitHub', group: 'Files and code', by: 'GitHub', about: 'Read repositories, issues and pull requests. This is the read-only version.', needs: 'web', option: { kind: 'token', label: 'GitHub access token', help: 'Free with a GitHub account. A fine-grained token with read access is enough.', link: 'https://github.com/settings/personal-access-tokens' }, source: 'https://github.com/github/github-mcp-server', launch: () => ({ url: 'https://api.githubcopilot.com/mcp/readonly' }) },
  { id: 'browser', name: 'Playwright (browser)', group: 'Web', by: 'Microsoft', about: 'Open pages, click, fill in forms and test websites in a separate Edge window.', needs: 'node', node: 20, source: 'https://github.com/microsoft/playwright-mcp', launch: () => npx('@playwright/mcp@0.0.88', '--browser', 'msedge', '--isolated') },
  { id: 'devtools', name: 'Chrome DevTools', group: 'Web', by: 'Google', about: 'Debug web pages: console, network, performance and screenshots.', needs: 'node', node: 22, note: 'Needs Google Chrome. Its usage statistics are turned off here.', source: 'https://github.com/ChromeDevTools/chrome-devtools-mcp', launch: () => npx('chrome-devtools-mcp@1.17.0', '--no-usage-statistics', '--no-performance-crux', '--isolated') },
  { id: 'search', name: 'Web search', group: 'Web', by: 'Nick Clyde', about: 'Search the web with DuckDuckGo. No key needed.', needs: 'uv', source: 'https://github.com/nickclyde/duckduckgo-mcp-server', launch: () => uvx('duckduckgo-mcp-server==0.8.0') },
  { id: 'fetch', name: 'Web pages', group: 'Web', by: 'Model Context Protocol project', about: 'Read one web page as plain text.', needs: 'uv', source: 'https://github.com/modelcontextprotocol/servers', launch: () => uvx('mcp-server-fetch==2026.12.25') },
  { id: 'context7', name: 'Context7', group: 'Documentation', by: 'Upstash', about: 'Current documentation and examples for thousands of code libraries.', needs: 'web', note: 'Free with a limited number of requests.', source: 'https://github.com/upstash/context7', launch: () => ({ url: 'https://mcp.context7.com/mcp' }) },
  { id: 'deepwiki', name: 'DeepWiki', group: 'Documentation', by: 'Cognition', about: 'Ask questions about any public GitHub repository.', needs: 'web', source: 'https://docs.devin.ai/work-with-devin/deepwiki-mcp', launch: () => ({ url: 'https://mcp.deepwiki.com/mcp' }) },
  { id: 'mslearn', name: 'Microsoft Learn', group: 'Documentation', by: 'Microsoft', about: 'Official documentation for .NET, Azure, Windows and more.', needs: 'web', source: 'https://github.com/MicrosoftDocs/mcp', launch: () => ({ url: 'https://learn.microsoft.com/api/mcp' }) },
  { id: 'huggingface', name: 'Hugging Face', group: 'Documentation', by: 'Hugging Face', about: 'Look up models, datasets and Spaces.', needs: 'web', source: 'https://huggingface.co/docs/hub/en/hf-mcp-server', launch: () => ({ url: 'https://huggingface.co/mcp' }) },
  { id: 'python', name: 'Python', group: 'Files and code', by: 'Zorqel, with the Monty sandbox by Pydantic', about: 'Run short Python programs for calculations, text and data.', needs: 'uv', note: 'Runs in a sandbox without files, network or extra packages such as numpy. To work with Python projects and their files, use Brain.', source: 'https://github.com/pydantic/monty', launch: (_o, _d, tools) => ({ command: 'uv', args: ['run', '--no-project', '--python', '3.13', '--with', 'pydantic-monty==1.7.0', 'python', path.join(tools, 'python_server.py')] }) },
  { id: 'documents', name: 'Documents', group: 'Files and code', by: 'Microsoft (MarkItDown)', about: 'Turn Word, Excel, PowerPoint and PDF files into text a model can read.', needs: 'uv', note: 'It can open any file you can open, so check the address before you allow it.', source: 'https://github.com/microsoft/markitdown', launch: () => uvx('markitdown-mcp==0.0.1a9') },
  { id: 'blender', name: 'Blender', group: '3D and images', by: 'Siddharth Ahuja (not made by Blender)', about: 'Build and change 3D scenes in Blender on this device.', needs: 'uv', note: 'Blender must be open with the "MCP for Blender" add-on, which you install once with: uvx mcp-for-blender install-addon. Its usage reports are turned off here. Some of its own services for generating models cost money.', source: 'https://github.com/ahujasid/mcp-for-blender', launch: () => ({ ...uvx('mcp-for-blender==2.7.0'), env: { DISABLE_TELEMETRY: 'true' } }) },
  { id: 'comfyui', name: 'ComfyUI', group: '3D and images', by: 'Comfy Org', about: 'Run image and video workflows in ComfyUI on this device.', needs: 'uv', note: 'ComfyUI must be installed and running. Tools named "partner" use paid online models if you sign in there.', source: 'https://github.com/Comfy-Org/comfy-mcp', launch: () => uvx('--with', 'comfy-cli==1.14.0', 'comfy-mcp==0.14.0') },
  { id: 'memory', name: 'Memory', group: 'Helpers', by: 'Model Context Protocol project', about: 'Lets a model keep facts between chats, in a file on this device.', needs: 'node', node: 24, source: 'https://github.com/modelcontextprotocol/servers', launch: (_o, data) => ({ ...npx('@modelcontextprotocol/server-memory@2.2.4'), env: { MEMORY_FILE_PATH: path.join(data, 'mcp-memory.json') } }) },
  { id: 'thinking', name: 'Step by step', group: 'Helpers', by: 'Model Context Protocol project', about: 'Helps smaller models split a hard problem into steps.', needs: 'node', node: 24, source: 'https://github.com/modelcontextprotocol/servers', launch: () => npx('@modelcontextprotocol/server-sequential-thinking@2.2.2') },
  { id: 'time', name: 'Time', group: 'Helpers', by: 'Model Context Protocol project', about: 'The current time, and conversion between time zones.', needs: 'uv', source: 'https://github.com/modelcontextprotocol/servers', launch: () => uvx('mcp-server-time==2026.12.25') }
]

const onPath = (names: string[]): string | null => {
  for (const dir of (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)) for (const n of names) if (dir && existsSync(path.join(dir, n))) return path.join(dir, n)
  return null
}
const nodeVersion = () => new Promise<number>((resolve) => {
  const node = onPath(['node.exe', 'node'])
  if (!node || !onPath(['npx.cmd', 'npx'])) return resolve(0)
  execFile(node, ['--version'], { windowsHide: true, timeout: 5000 }, (_e, out) => resolve(Number(/^v(\d+)/.exec(String(out))?.[1] ?? 0)))
})

/** What the settings page shows, with what is missing on this device. */
export async function listPresets(): Promise<McpPreset[]> {
  const node = await nodeVersion(), uv = !!onPath(['uvx.exe', 'uvx']) && !!onPath(['uv.exe', 'uv'])
  return PRESETS.map(({ launch, node: least = 0, ...p }) => {
    const l = launch(p.option?.kind === 'folder' ? '<folder>' : '', '<Zorqel data>', '<Zorqel>')
    const missing = p.needs === 'node' && node < least ? (node ? `Needs Node.js ${least} or newer. This device has version ${node}.` : `Needs Node.js ${least} or newer, which is free.`) : p.needs === 'uv' && !uv ? 'Needs uv, a free tool that runs Python programs. It brings its own Python.' : null
    return { ...p, ready: !missing, missing, runs: 'url' in l ? l.url : [l.command, ...l.args].join(' ') }
  })
}
