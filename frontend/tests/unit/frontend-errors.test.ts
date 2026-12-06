import { describe, expect, it, vi } from 'vitest'

import {
  BeaconFrontendErrorSink,
  FRONTEND_ERROR_COMPONENT_STACK_MAX_LENGTH,
  FRONTEND_ERROR_MESSAGE_MAX_LENGTH,
  FRONTEND_ERROR_STACK_MAX_LENGTH,
  createFrontendErrorReporter,
  getDroppedBrowserExtensionErrorCount,
  sanitizeFrontendErrorPath,
  serializeFrontendThrowable,
  topStackFrameUsesBrowserExtensionScheme,
} from '@/lib/frontend-errors'
import { FRONTEND_ERROR_REPORTS_PER_RATE_WINDOW } from '@/lib/frontend-error-report-limiter'

describe('frontend error reporting', () => {
  it('reports generic frontend errors to configured sinks', async () => {
    const sink = {
      record: vi.fn().mockResolvedValue(undefined),
    }
    const reporter = createFrontendErrorReporter({
      now: () => '2026-04-22T10:00:00.000Z',
      sinks: [sink],
    })

    const event = await reporter.report({
      errorType: 'frontend.react.unhandled',
      error: new TypeError('Dashboard render failed'),
      componentStack: '\n    at Dashboard',
      path: '/w/acme/chat?token=secret',
      source: 'frontend',
    })

    expect(event).toEqual(expect.objectContaining({
      errorType: 'frontend.react.unhandled',
      errorClass: 'TypeError',
      message: 'Dashboard render failed',
      path: '/w/[workspaceKey]/chat',
      source: 'frontend',
      timestamp: '2026-04-22T10:00:00.000Z',
    }))
    expect(sink.record).toHaveBeenCalledWith(event)
  })

  it('uses beacon transport without exposing components to vendor code', async () => {
    const send = vi.fn().mockResolvedValue(true)
    const sink = new BeaconFrontendErrorSink({
      endpoint: '/api/v1/observability/frontend-errors',
      send,
    })

    await sink.record({
      errorType: 'frontend.runtime.unhandled',
      message: 'boom',
      path: '/w/[workspaceKey]/chat',
      source: 'frontend',
      timestamp: '2026-04-22T10:00:00.000Z',
    })

    expect(send).toHaveBeenCalledWith(
      '/api/v1/observability/frontend-errors',
      expect.stringContaining('"errorType":"frontend.runtime.unhandled"'),
    )
  })

  it('sanitizes paths and serializes non-error throwables', () => {
    expect(sanitizeFrontendErrorPath('/invite/super-secret-token?token=secret')).toBe('/invite/[token]')
    expect(sanitizeFrontendErrorPath('https://app.example/embed-frame')).toBe('/embed-frame')
    expect(sanitizeFrontendErrorPath('https://app.example/embed/embed-token#secret')).toBe('/embed/[token]')
    expect(sanitizeFrontendErrorPath('https://app.example/pulse/abc_DEF-123?x=1')).toBe('/pulse/[token]')
    expect(serializeFrontendThrowable('plain failure')).toEqual({
      errorClass: 'string',
      message: 'plain failure',
    })
  })

  it('drops browser extension crashes and counts them instead of reporting them', async () => {
    const sink = {
      record: vi.fn().mockResolvedValue(undefined),
    }
    const reporter = createFrontendErrorReporter({ sinks: [sink] })
    const droppedBefore = getDroppedBrowserExtensionErrorCount()

    const event = await reporter.report({
      errorType: 'frontend.runtime.unhandled',
      message: 'Cannot redefine property: ethereum',
      errorClass: 'TypeError',
      stack: [
        'TypeError: Cannot redefine property: ethereum',
        '    at Object.defineProperty (<anonymous>)',
        '    at chrome-extension://bfnaelmomeimhlpmgjnjophhpkkoljpa/evmAsk.js:1:1234',
      ].join('\n'),
      source: 'frontend',
    })

    expect(event).toBeNull()
    expect(sink.record).not.toHaveBeenCalled()
    expect(getDroppedBrowserExtensionErrorCount()).toBe(droppedBefore + 1)
  })

  it('classifies the top source frame by scheme, ignoring extension frames deeper in the stack', () => {
    expect(topStackFrameUsesBrowserExtensionScheme(
      'someFn@moz-extension://uuid/inpage.js:1:1',
    )).toBe(true)
    expect(topStackFrameUsesBrowserExtensionScheme([
      'TypeError: x is undefined',
      '    at Dashboard (https://app.example/_next/static/chunk.js:1:1)',
      '    at listener (chrome-extension://abc/inject.js:1:1)',
    ].join('\n'))).toBe(false)
    expect(topStackFrameUsesBrowserExtensionScheme(undefined)).toBe(false)
  })

  it('sends a burst of identical string rejections from one page once', async () => {
    const sink = {
      record: vi.fn().mockResolvedValue(undefined),
    }
    const reporter = createFrontendErrorReporter({ sinks: [sink] })

    const events = await Promise.all(Array.from({ length: 74 }, () => reporter.report({
      errorType: 'frontend.promise.unhandled',
      error: 'rejected',
      path: '/embed-frame?copy=%7B%7D',
      source: 'embed',
    })))

    expect(sink.record).toHaveBeenCalledTimes(1)
    expect(sink.record).toHaveBeenCalledWith(expect.objectContaining({
      errorType: 'frontend.promise.unhandled',
      errorClass: 'string',
      path: '/embed-frame',
    }))
    expect(events.filter((event) => event !== null)).toHaveLength(1)
  })

  it('caps a burst of distinct rejections from one page', async () => {
    const sink = {
      record: vi.fn().mockResolvedValue(undefined),
    }
    const reporter = createFrontendErrorReporter({ sinks: [sink] })

    const events = await Promise.all(Array.from({ length: 300 }, (_, index) => reporter.report({
      errorType: 'frontend.promise.unhandled',
      error: `rejected ${index}`,
      path: '/embed-frame',
      source: 'embed',
    })))

    expect(sink.record).toHaveBeenCalledTimes(FRONTEND_ERROR_REPORTS_PER_RATE_WINDOW)
    expect(events.filter((event) => event !== null)).toHaveLength(FRONTEND_ERROR_REPORTS_PER_RATE_WINDOW)
  })

  it('does not spend the page cap on dropped browser extension crashes', async () => {
    const sink = {
      record: vi.fn().mockResolvedValue(undefined),
    }
    const reporter = createFrontendErrorReporter({ sinks: [sink] })

    for (let index = 0; index < FRONTEND_ERROR_REPORTS_PER_RATE_WINDOW + 5; index += 1) {
      await reporter.report({
        errorType: 'frontend.runtime.unhandled',
        message: `extension failure ${index}`,
        stack: `TypeError: x\n    at chrome-extension://abc/inject.js:1:${index}`,
        source: 'frontend',
      })
    }
    const event = await reporter.report({
      errorType: 'frontend.runtime.unhandled',
      error: new TypeError('Dashboard render failed'),
      source: 'frontend',
    })

    expect(event).not.toBeNull()
    expect(sink.record).toHaveBeenCalledTimes(1)
  })

  it('truncates the client envelope before delivery', async () => {
    const sink = {
      record: vi.fn().mockResolvedValue(undefined),
    }
    const reporter = createFrontendErrorReporter({ sinks: [sink] })

    await reporter.report({
      errorType: 'frontend.react.unhandled',
      message: 'm'.repeat(FRONTEND_ERROR_MESSAGE_MAX_LENGTH + 10),
      stack: 's'.repeat(FRONTEND_ERROR_STACK_MAX_LENGTH + 10),
      componentStack: 'c'.repeat(FRONTEND_ERROR_COMPONENT_STACK_MAX_LENGTH + 10),
      source: 'frontend',
    })

    expect(sink.record).toHaveBeenCalledWith(expect.objectContaining({
      message: 'm'.repeat(FRONTEND_ERROR_MESSAGE_MAX_LENGTH),
      stack: 's'.repeat(FRONTEND_ERROR_STACK_MAX_LENGTH),
      componentStack: 'c'.repeat(FRONTEND_ERROR_COMPONENT_STACK_MAX_LENGTH),
    }))
  })
})
