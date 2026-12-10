import { afterEach, describe, expect, it, vi } from 'vitest'

import { GET } from '@/app/runtime-config/route'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('runtime configuration route', () => {
  it('exposes the MCP URLs, canonical API origin, and sign-in regions at request time', async () => {
    vi.stubEnv('RADIOSO_MCP_PUBLIC_URL', 'https://radioso-mcp.example.com/mcp')
    vi.stubEnv('RADIOSO_OPERATOR_MCP_PUBLIC_URL', 'https://radioso-mcp.example.com/operator/mcp')
    vi.stubEnv('RADIOSO_PUBLIC_API_URL', 'https://api.example.com')
    vi.stubEnv('RADIOSO_CLOUD_REGIONS', JSON.stringify([
      { label: 'EU', appUrl: 'https://app.example.com' },
      { label: 'US', appUrl: 'https://app-us.example.com' },
    ]))

    const response = GET()

    expect(response.headers.get('cache-control')).toBe('no-store')
    await expect(response.json()).resolves.toEqual({
      mcpUrl: 'https://radioso-mcp.example.com/mcp',
      operatorMcpUrl: 'https://radioso-mcp.example.com/operator/mcp',
      publicApiUrl: 'https://api.example.com',
      regions: [
        { label: 'EU', appUrl: 'https://app.example.com' },
        { label: 'US', appUrl: 'https://app-us.example.com' },
      ],
    })
  })

  it('reports empty values when neither surface is configured', async () => {
    vi.stubEnv('RADIOSO_MCP_PUBLIC_URL', '')
    vi.stubEnv('RADIOSO_OPERATOR_MCP_PUBLIC_URL', '')
    vi.stubEnv('RADIOSO_PUBLIC_API_URL', '')
    vi.stubEnv('RADIOSO_CLOUD_REGIONS', '')

    const response = GET()

    await expect(response.json()).resolves.toEqual({ mcpUrl: '', operatorMcpUrl: '', publicApiUrl: '', regions: [] })
  })
})
