import vm from 'node:vm'

import { describe, expect, it, vi } from 'vitest'

import { readEmbedLauncherScript } from '@/lib/embed-launcher-script'

class FakeElement {
  readonly tagName: string
  readonly dataset: Record<string, string> = {}
  readonly style: Record<string, string | ((name: string, value: string) => void)>
  readonly children: FakeElement[] = []
  readonly eventListeners = new Map<string, Array<(event: unknown) => void>>()
  attributes = new Map<string, string>()
  contentWindow: object
  parentNode: FakeElement | null = null
  textContent = ''
  innerHTML = ''
  src = ''
  title = ''
  type = ''
  className = ''
  loading = ''
  referrerPolicy = ''
  allow = ''
  draggable = true

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase()
    // A real frame's window always takes messages; the launcher tells it when the panel opens or closes.
    this.contentWindow = { postMessage: () => undefined }
    this.style = {
      setProperty: (name: string, value: string) => {
        this.style[name] = value
      },
    }
  }

  appendChild(child: FakeElement) {
    child.parentNode = this
    this.children.push(child)
    return child
  }

  insertBefore(child: FakeElement, before: FakeElement | null) {
    child.parentNode = this
    const index = before ? this.children.indexOf(before) : -1
    if (index >= 0) {
      this.children.splice(index, 0, child)
    } else {
      this.children.push(child)
    }
    return child
  }

  removeChild(child: FakeElement) {
    const index = this.children.indexOf(child)
    if (index >= 0) {
      this.children.splice(index, 1)
      child.parentNode = null
    }
    return child
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }

  getAttribute(name: string) {
    return this.attributes.get(name) ?? null
  }

  addEventListener(eventName: string, handler: (event: unknown) => void) {
    const handlers = this.eventListeners.get(eventName) ?? []
    handlers.push(handler)
    this.eventListeners.set(eventName, handlers)
  }

  dispatchEvent(eventName: string, event: Record<string, unknown> = {}) {
    for (const handler of this.eventListeners.get(eventName) ?? []) {
      handler({
        target: this,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        ...event,
      })
    }
  }

  contains(other: unknown): boolean {
    return other === this || this.children.some((child) => child.contains(other))
  }

  setPointerCapture() {
    // Pointer capture is not relevant to the fake DOM, but the launcher checks for it.
  }

  releasePointerCapture() {
    // Pointer capture is not relevant to the fake DOM, but the launcher checks for it.
  }

  querySelector(selector: string): FakeElement | null {
    if (selector === 'svg' && this.innerHTML.includes('<svg')) {
      return new FakeElement('svg')
    }

    const matches = (element: FakeElement) => {
      if (selector.startsWith('.')) {
        return element.className.split(/\s+/).includes(selector.slice(1))
      }

      const dataAttribute = selector.match(/^\[data-([a-z0-9-]+)="([^"]+)"\]$/i)
      if (dataAttribute) {
        const key = dataAttribute[1].replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())
        return element.dataset[key] === dataAttribute[2]
      }

      return element.tagName.toLowerCase() === selector.toLowerCase()
    }

    const visit = (element: FakeElement): FakeElement | null => {
      if (matches(element)) {
        return element
      }

      for (const child of element.children) {
        const found = visit(child)
        if (found) {
          return found
        }
      }

      return null
    }

    return visit(this)
  }
}

const collectElements = (element: FakeElement, predicate: (element: FakeElement) => boolean): FakeElement[] => [
  ...(predicate(element) ? [element] : []),
  ...element.children.flatMap((child) => collectElements(child, predicate)),
]

describe('radioso embed launcher', () => {
  it('honors documented data attributes when mounting the iframe', async () => {
    const launcherSource = await readEmbedLauncherScript()
    const script = new FakeElement('script')
    script.src = 'https://app.example.com/radioso-embed.js'
    script.dataset.radiosoToken = 'embed-token'
    script.dataset.radiosoLauncherLabel = 'Ask us'
    script.dataset.radiosoLauncherIcon = 'message'
    script.dataset.radiosoLauncherPosition = 'bottom-left'
    script.dataset.radiosoDisplayMode = 'panel'
    script.dataset.radiosoInitialState = 'open'
    script.dataset.radiosoCopy = JSON.stringify({ publicChatEmptyTitle: 'Bonjour' })
    script.dataset.radiosoTheme = JSON.stringify({ accent: '#123456' })

    const head = new FakeElement('head')
    const body = new FakeElement('body')
    const document = {
      readyState: 'complete',
      currentScript: script,
      scripts: [script],
      head,
      body,
      documentElement: { clientWidth: 1024, clientHeight: 768, lang: 'en' },
      title: 'Host page',
      createElement: (tagName: string) => new FakeElement(tagName),
      getElementById: () => null,
      addEventListener: vi.fn(),
    }
    const sessionStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
    }
    const fetch = vi.fn<(input: unknown, init?: RequestInit) => Promise<unknown>>(async () => ({
      ok: true,
      json: async () => ({
        launcherLabel: 'Server label',
        launcherPosition: 'bottom-right',
        theme: {
          brand: '#0f172a',
          brandText: '#f8fafc',
          surface: '#ffffff',
          text: '#0f172a',
        },
        copy: {},
        expertOverrides: {
          displayMode: 'bubble',
          initialState: 'collapsed',
        },
        proactiveGreetingEnabled: false,
      }),
    }))
    const window = {
      location: { href: 'https://host.example.com/page', origin: 'https://host.example.com' },
      navigator: { languages: ['en-US'], language: 'en-US' },
      sessionStorage,
      matchMedia: vi.fn(() => ({ matches: false })),
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener: vi.fn(),
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        callback(0)
        return 1
      },
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      visualViewport: null,
    }

    vm.runInNewContext(launcherSource, {
      document,
      window,
      fetch,
      URL,
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      requestAnimationFrame: window.requestAnimationFrame,
    })
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve()
    }

    const iframes = collectElements(body, (element) => element.tagName === 'IFRAME')
    expect(iframes).toHaveLength(1)
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: 'GET', mode: 'cors' })
    expect(fetch.mock.calls[0]?.[1]).not.toHaveProperty('cache')

    const iframeUrl = new URL(iframes[0].src)
    expect(iframeUrl.origin).toBe('https://app.example.com')
    expect(iframeUrl.pathname).toBe('/embed-frame')
    expect(iframeUrl.searchParams.get('displayMode')).toBe('panel')
    expect(JSON.parse(iframeUrl.searchParams.get('copy') ?? '{}')).toMatchObject({
      publicChatEmptyTitle: 'Bonjour',
    })
    expect(JSON.parse(iframeUrl.searchParams.get('theme') ?? '{}')).toMatchObject({
      accent: '#123456',
    })

    const button = collectElements(body, (element) => element.tagName === 'BUTTON')[0]
    expect(button.getAttribute('aria-label')).toBe('Ask us')
    expect(button.style.right).toBe('0')
    expect(button.style.left).toBeUndefined()
  })

  it('resolves built-in locale copy client-side from the visitor language', async () => {
    const launcherSource = await readEmbedLauncherScript()
    const script = new FakeElement('script')
    script.src = 'https://app.example.com/radioso-embed.js'
    script.dataset.radiosoToken = 'embed-token'
    script.dataset.radiosoInitialState = 'open' // mount the iframe eagerly so we can read its copy param

    const head = new FakeElement('head')
    const body = new FakeElement('body')
    const document = {
      readyState: 'complete',
      currentScript: script,
      scripts: [script],
      head,
      body,
      documentElement: { clientWidth: 1024, clientHeight: 768, lang: 'fr' },
      title: 'Host page',
      createElement: (tagName: string) => new FakeElement(tagName),
      getElementById: () => null,
      addEventListener: vi.fn(),
    }
    const sessionStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
    }
    // Config carries no operator copy packs and is Accept-Language-independent;
    // the launcher must still localize from its bundled built-in packs.
    const fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        launcherLabel: 'Server label',
        launcherPosition: 'bottom-right',
        theme: { brand: '#0f172a', brandText: '#f8fafc', surface: '#ffffff', text: '#0f172a' },
        copy: {},
        expertOverrides: {},
        proactiveGreetingEnabled: false,
      }),
    }))
    const window = {
      location: { href: 'https://host.example.com/page', origin: 'https://host.example.com' },
      navigator: { languages: ['fr-FR'], language: 'fr-FR' },
      sessionStorage,
      matchMedia: vi.fn(() => ({ matches: false })),
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener: vi.fn(),
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        callback(0)
        return 1
      },
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      visualViewport: null,
    }

    vm.runInNewContext(launcherSource, {
      document,
      window,
      fetch,
      URL,
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      requestAnimationFrame: window.requestAnimationFrame,
    })
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve()
    }

    const iframe = collectElements(body, (element) => element.tagName === 'IFRAME')[0]
    expect(iframe).toBeDefined()
    // The frame localizes the fixed AI chip and disclaimer from this, not from the copy parameter.
    expect(new URL(iframe.src).searchParams.get('locale')).toBe('fr-FR')
    expect(JSON.parse(new URL(iframe.src).searchParams.get('copy') ?? '{}')).toMatchObject({
      publicChatEmptyTitle: 'Commencer une conversation',
      // Keys the launcher whitelist used to strip before forwarding to the iframe.
      publicChatContactHumanLabel: 'Parler à une personne',
      skillReceiptSubmittedLabel: 'Envoyé',
    })
  })

  it('keeps English-preferring visitors on the English baseline', async () => {
    const launcherSource = await readEmbedLauncherScript()
    const script = new FakeElement('script')
    script.src = 'https://app.example.com/radioso-embed.js'
    script.dataset.radiosoToken = 'embed-token'
    script.dataset.radiosoInitialState = 'open'

    const head = new FakeElement('head')
    const body = new FakeElement('body')
    const document = {
      readyState: 'complete',
      currentScript: script,
      scripts: [script],
      head,
      body,
      documentElement: { clientWidth: 1024, clientHeight: 768, lang: 'en' },
      title: 'Host page',
      createElement: (tagName: string) => new FakeElement(tagName),
      getElementById: () => null,
      addEventListener: vi.fn(),
    }
    const sessionStorage = { getItem: vi.fn(() => null), setItem: vi.fn() }
    const fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        launcherLabel: 'Server label',
        launcherPosition: 'bottom-right',
        theme: { brand: '#0f172a', brandText: '#f8fafc', surface: '#ffffff', text: '#0f172a' },
        copy: {},
        expertOverrides: {},
        proactiveGreetingEnabled: false,
      }),
    }))
    const window = {
      location: { href: 'https://host.example.com/page', origin: 'https://host.example.com' },
      // English is preferred over French: the launcher must not localize into French.
      navigator: { languages: ['en-US', 'fr-FR'], language: 'en-US' },
      sessionStorage,
      matchMedia: vi.fn(() => ({ matches: false })),
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener: vi.fn(),
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        callback(0)
        return 1
      },
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      visualViewport: null,
    }

    vm.runInNewContext(launcherSource, {
      document,
      window,
      fetch,
      URL,
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      requestAnimationFrame: window.requestAnimationFrame,
    })
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve()
    }

    const iframe = collectElements(body, (element) => element.tagName === 'IFRAME')[0]
    expect(iframe).toBeDefined()
    // No built-in pack is forwarded, so the iframe falls back to English defaults
    // rather than the lower-priority French pack.
    expect(new URL(iframe.src).searchParams.get('copy')).toBeNull()
    expect(new URL(iframe.src).searchParams.get('locale')).toBe('en-US')
  })

  it('keeps an explicitly empty server launcher label icon-only', async () => {
    const launcherSource = await readEmbedLauncherScript()
    const script = new FakeElement('script')
    script.src = 'https://app.example.com/radioso-embed.js'
    script.dataset.radiosoToken = 'embed-token'

    const head = new FakeElement('head')
    const body = new FakeElement('body')
    const document = {
      readyState: 'complete',
      currentScript: script,
      scripts: [script],
      head,
      body,
      documentElement: { clientWidth: 1024, clientHeight: 768, lang: 'en' },
      title: 'Host page',
      createElement: (tagName: string) => new FakeElement(tagName),
      getElementById: () => null,
      addEventListener: vi.fn(),
    }
    const sessionStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
    }
    const fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        launcherLabel: '',
        launcherPosition: 'bottom-right',
        theme: {
          brand: '#0f172a',
          brandText: '#f8fafc',
          surface: '#ffffff',
          text: '#0f172a',
        },
        copy: {
          default: {
            launcherDefaultLabel: 'Nico',
          },
        },
        expertOverrides: {},
        proactiveGreetingEnabled: false,
      }),
    }))
    const window = {
      location: { href: 'https://host.example.com/page', origin: 'https://host.example.com' },
      navigator: { languages: ['en-US'], language: 'en-US' },
      sessionStorage,
      matchMedia: vi.fn(() => ({ matches: false })),
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener: vi.fn(),
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        callback(0)
        return 1
      },
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      visualViewport: null,
    }

    vm.runInNewContext(launcherSource, {
      document,
      window,
      fetch,
      URL,
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      requestAnimationFrame: window.requestAnimationFrame,
    })
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve()
    }

    const button = collectElements(body, (element) => element.tagName === 'BUTTON')[0]
    expect(button.children.some((child) => child.className === 'radioso-launcher-label')).toBe(false)
    expect(button.children.some((child) => child.textContent === 'Nico')).toBe(false)
    expect(button.querySelector('[data-radioso-launcher-avatar="true"]')?.style.width).toBe('3rem')
  })

  it('lets the collapsed bubble drag with a comet trail without opening chat', async () => {
    const launcherSource = await readEmbedLauncherScript()
    const script = new FakeElement('script')
    script.src = 'https://app.example.com/radioso-embed.js'
    script.dataset.radiosoToken = 'embed-token'

    const head = new FakeElement('head')
    const body = new FakeElement('body')
    const document = {
      readyState: 'complete',
      currentScript: script,
      scripts: [script],
      head,
      body,
      documentElement: { clientWidth: 1024, clientHeight: 768, lang: 'en' },
      title: 'Host page',
      createElement: (tagName: string) => new FakeElement(tagName),
      getElementById: () => null,
      addEventListener: vi.fn(),
    }
    const sessionStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
    }
    const fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        launcherLabel: 'Chat with us',
        launcherPosition: 'bottom-right',
        theme: {
          brand: '#0f172a',
          brandText: '#f8fafc',
          surface: '#ffffff',
          text: '#0f172a',
        },
        copy: {},
        expertOverrides: {},
        proactiveGreetingEnabled: false,
      }),
    }))
    const scheduledTimers: Array<() => void> = []
    const clearedTimers = new Set<number>()
    const setTimeout = vi.fn((callback: () => void) => {
      const timerId = scheduledTimers.length
      scheduledTimers.push(callback)
      return timerId
    })
    const clearTimeout = vi.fn((timerId: number) => {
      clearedTimers.add(timerId)
    })
    const window = {
      location: { href: 'https://host.example.com/page', origin: 'https://host.example.com' },
      navigator: { languages: ['en-US'], language: 'en-US' },
      sessionStorage,
      matchMedia: vi.fn(() => ({ matches: false })),
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        callback(0)
        return 1
      },
      setTimeout,
      clearTimeout,
      visualViewport: null,
    }

    vm.runInNewContext(launcherSource, {
      document,
      window,
      fetch,
      URL,
      setTimeout,
      clearTimeout,
      requestAnimationFrame: window.requestAnimationFrame,
    })
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve()
    }

    const button = collectElements(body, (element) => element.tagName === 'BUTTON')[0]
    const avatar = button.querySelector('[data-radioso-launcher-avatar="true"]')
    const avatarImage = collectElements(button, (element) => element.tagName === 'IMG')[0]
    expect(avatar?.style.pointerEvents).toBe('none')
    expect(avatarImage.draggable).toBe(false)

    button.dispatchEvent('pointerdown', { pointerId: 1, button: 0, isPrimary: true, clientX: 960, clientY: 710 })
    button.dispatchEvent('pointermove', { pointerId: 1, clientX: 820, clientY: 610 })
    expect(button.style.transform).toBe('translate3d(-140px, -100px, 0) rotate(-4.9deg)')

    button.dispatchEvent('pointerup', { pointerId: 1, clientX: 820, clientY: 610 })

    expect(button.style.transform).toBe('translate3d(0px, 0px, 0) rotate(0deg)')
    expect(collectElements(body, (element) => element.className === 'radioso-comet-square').length).toBeGreaterThan(10)

    button.dispatchEvent('pointerdown', { pointerId: 2, button: 0, isPrimary: true, clientX: 960, clientY: 710 })
    expect(clearTimeout.mock.calls.length).toBeGreaterThanOrEqual(9)

    for (const [timerId, callback] of [...scheduledTimers].entries()) {
      if (!clearedTimers.has(timerId)) {
        callback()
      }
    }
    button.dispatchEvent('click')
    // The bubble was dragged, so the click is suppressed and the widget stays
    // closed. Pressing the launcher loads the frame as intent, so its presence
    // doesn't signal "opened" — assert the closed state directly.
    expect(button.getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps an over-dragged bubble inside the viewport and returns it on window release', async () => {
    const launcherSource = await readEmbedLauncherScript()
    const script = new FakeElement('script')
    script.src = 'https://app.example.com/radioso-embed.js'
    script.dataset.radiosoToken = 'embed-token'

    const head = new FakeElement('head')
    const body = new FakeElement('body')
    const document = {
      readyState: 'complete',
      currentScript: script,
      scripts: [script],
      head,
      body,
      documentElement: { clientWidth: 1024, clientHeight: 768, lang: 'en' },
      title: 'Host page',
      createElement: (tagName: string) => new FakeElement(tagName),
      getElementById: () => null,
      addEventListener: vi.fn(),
    }
    const sessionStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
    }
    const fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        launcherLabel: 'Chat with us',
        launcherPosition: 'bottom-right',
        theme: {
          brand: '#0f172a',
          brandText: '#f8fafc',
          surface: '#ffffff',
          text: '#0f172a',
        },
        copy: {},
        expertOverrides: {},
        proactiveGreetingEnabled: false,
      }),
    }))
    const setTimeout = vi.fn()
    const window = {
      location: { href: 'https://host.example.com/page', origin: 'https://host.example.com' },
      navigator: { languages: ['en-US'], language: 'en-US' },
      sessionStorage,
      matchMedia: vi.fn(() => ({ matches: false })),
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        callback(0)
        return 1
      },
      setTimeout,
      clearTimeout: vi.fn(),
      visualViewport: null,
    }

    vm.runInNewContext(launcherSource, {
      document,
      window,
      fetch,
      URL,
      setTimeout,
      clearTimeout: vi.fn(),
      requestAnimationFrame: window.requestAnimationFrame,
    })
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve()
    }

    const button = collectElements(body, (element) => element.tagName === 'BUTTON')[0] as FakeElement & {
      getBoundingClientRect: () => {
        left: number
        right: number
        top: number
        bottom: number
        width: number
        height: number
      }
    }
    button.getBoundingClientRect = () => ({
      left: 900,
      right: 1010,
      top: 690,
      bottom: 750,
      width: 110,
      height: 60,
    })

    button.dispatchEvent('pointerdown', { pointerId: 1, button: 0, isPrimary: true, clientX: 960, clientY: 710 })
    button.dispatchEvent('pointermove', { pointerId: 1, clientX: 2000, clientY: 1200 })

    expect(button.style.transform).toBe('translate3d(6px, 10px, 0) rotate(0.21deg)')

    const windowPointerUp = window.addEventListener.mock.calls.find(([eventName]) => eventName === 'pointerup')?.[1] as
      | ((event: unknown) => void)
      | undefined
    expect(windowPointerUp).toBeDefined()
    windowPointerUp?.({ pointerId: 1, clientX: 2000, clientY: 1200, preventDefault: vi.fn() })

    expect(button.style.transform).toBe('translate3d(0px, 0px, 0) rotate(0deg)')
    const removedWindowListeners = window.removeEventListener.mock.calls.map(([eventName]) => eventName)
    expect(removedWindowListeners).toEqual(expect.arrayContaining(['pointerup', 'pointercancel', 'blur']))
    // Dragging never opens the widget. Pressing the launcher loads the frame as
    // intent, so assert the closed state rather than the absence of an iframe.
    expect(button.getAttribute('aria-expanded')).toBe('false')
  })

  it('names the assistant, marks the greeting teaser as AI, and loads the frame only when the visitor points at it', async () => {
    const launcherSource = await readEmbedLauncherScript()
    const script = new FakeElement('script')
    script.src = 'https://app.example.com/radioso-embed.js'
    script.dataset.radiosoToken = 'embed-token'

    const head = new FakeElement('head')
    const body = new FakeElement('body')
    const document = {
      readyState: 'complete',
      currentScript: script,
      scripts: [script],
      head,
      body,
      documentElement: { clientWidth: 1024, clientHeight: 768, lang: 'en' },
      title: 'Host page',
      createElement: (tagName: string) => new FakeElement(tagName),
      getElementById: () => null,
      addEventListener: vi.fn(),
    }
    const fetch = vi.fn<(input: unknown, init?: RequestInit) => Promise<unknown>>(async () => ({
      ok: true,
      json: async () => ({
        launcherLabel: 'Chat with us',
        launcherPosition: 'bottom-right',
        theme: { brand: '#0f172a', brandText: '#f8fafc', surface: '#ffffff', text: '#0f172a' },
        copy: {},
        expertOverrides: { displayMode: 'bubble', initialState: 'collapsed' },
        proactiveGreetingEnabled: true,
        assistantName: 'Marta',
      }),
    }))
    const window = {
      location: { href: 'https://host.example.com/page', origin: 'https://host.example.com' },
      navigator: { languages: ['en-US'], language: 'en-US' },
      sessionStorage: { getItem: vi.fn(() => null), setItem: vi.fn() },
      matchMedia: vi.fn(() => ({ matches: false })),
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener: vi.fn(),
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        callback(0)
        return 1
      },
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      visualViewport: null,
    }

    // The teaser is deferred behind a delay, so timers run eagerly to mount it.
    // Timers scheduled from inside a running timer are dropped: the teaser
    // schedules its own auto-hide, which would tear down what we assert on.
    let insideTimer = false
    const runImmediately = ((callback: () => void) => {
      if (insideTimer) {
        return 1
      }
      insideTimer = true
      try {
        callback()
      } finally {
        insideTimer = false
      }
      return 1
    }) as unknown as typeof setTimeout

    vm.runInNewContext(launcherSource, {
      document,
      window,
      fetch,
      URL,
      setTimeout: runImmediately,
      clearTimeout: vi.fn(),
      requestAnimationFrame: window.requestAnimationFrame,
    })
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve()
    }

    const teasers = collectElements(body, (element) => element.className === 'radioso-teaser')
    expect(teasers).toHaveLength(1)
    const names = collectElements(teasers[0], (element) => element.className === 'radioso-teaser-name')
    const chips = collectElements(teasers[0], (element) => element.className === 'radioso-teaser-ai')
    expect(names[0]?.textContent).toBe('Marta')
    expect(chips[0]?.textContent).toBe('AI')

    // Showing the teaser is not intent: it greets every visitor, so it must not
    // load the chat frame. Neither is reaching for its close button. Pointing at
    // the greeting itself is.
    const iframes = () => collectElements(body, (element) => element.tagName === 'IFRAME')
    expect(iframes()).toHaveLength(0)
    const close = collectElements(teasers[0], (element) => element.className === 'radioso-teaser-close')[0]
    for (const eventName of ['pointerover', 'pointerdown', 'focusin']) {
      teasers[0].dispatchEvent(eventName, { target: close })
    }
    expect(iframes()).toHaveLength(0)
    teasers[0].dispatchEvent('pointerover')
    expect(iframes()).toHaveLength(1)
  })

  it('toggles the mounted embed fullscreen state on iframe request', async () => {
    const launcherSource = await readEmbedLauncherScript()
    const script = new FakeElement('script')
    script.src = 'https://app.example.com/radioso-embed.js'
    script.dataset.radiosoToken = 'embed-token'
    script.dataset.radiosoInitialState = 'open'

    const head = new FakeElement('head')
    const body = new FakeElement('body')
    const document = {
      readyState: 'complete',
      currentScript: script,
      scripts: [script],
      head,
      body,
      documentElement: { clientWidth: 1024, clientHeight: 768, lang: 'en' },
      title: 'Host page',
      createElement: (tagName: string) => new FakeElement(tagName),
      getElementById: () => null,
      addEventListener: vi.fn(),
    }
    const sessionStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
    }
    const fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        launcherLabel: 'Chat with us',
        launcherPosition: 'bottom-right',
        theme: {
          brand: '#0f172a',
          brandText: '#f8fafc',
          surface: '#ffffff',
          text: '#0f172a',
        },
        copy: {},
        expertOverrides: {},
        proactiveGreetingEnabled: false,
      }),
    }))
    const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })
    const window = {
      location: { href: 'https://host.example.com/page', origin: 'https://host.example.com' },
      navigator: { languages: ['en-US'], language: 'en-US' },
      sessionStorage,
      matchMedia: vi.fn(() => ({ matches: false })),
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      requestAnimationFrame,
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      visualViewport: null,
    }

    vm.runInNewContext(launcherSource, {
      document,
      window,
      fetch,
      URL,
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      requestAnimationFrame: window.requestAnimationFrame,
    })
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve()
    }

    const iframe = collectElements(body, (element) => element.tagName === 'IFRAME')[0]
    expect(iframe).toBeDefined()

    requestAnimationFrame.mockClear()
    const messageHandlers = window.addEventListener.mock.calls
      .filter(([eventName]) => eventName === 'message')
      .map(([, handler]) => handler as (event: unknown) => void)
    for (const handler of messageHandlers) {
      handler({
        source: iframe.contentWindow,
        origin: 'https://app.example.com',
        data: { type: 'radioso:embed:fullscreen' },
      })
    }

    const host = body.children[0]
    const panel = iframe.parentNode
    expect(host.style.width).toBe('1024px')
    expect(host.style.height).toBe('768px')
    expect(host.style.maxWidth).toBe('none')
    expect(panel?.style.width).toBe('100%')
    expect(panel?.style.borderRadius).toBe('0')
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2)

    requestAnimationFrame.mockClear()
    for (const handler of messageHandlers) {
      handler({
        source: iframe.contentWindow,
        origin: 'https://app.example.com',
        data: { type: 'radioso:embed:fullscreen' },
      })
    }

    expect(host.style.width).toBe('')
    expect(host.style.height).toBe('')
    expect(host.style.maxWidth).toBe('calc(100vw - 2rem)')
    expect(panel?.style.width).toBe('min(560px, calc(100vw - 2rem))')
    expect(panel?.style.borderRadius).toBe('16px')
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2)
  })

  it.each([
    {
      bodyText: '',
      expectedCapability: {
        available: true,
        mode: 'metadata',
        supportedOperations: ['metadata'],
      },
      intent: 'pointerover',
      name: 'empty page body',
    },
    {
      bodyText: 'Visible refund policy',
      expectedCapability: {
        available: true,
        mode: 'content',
        supportedOperations: ['metadata', 'lookup', 'summarize'],
      },
      intent: 'focusin',
      name: 'non-empty page body',
    },
  ])('loads the frame on $intent, not at page load, and advertises the captured capability for $name', async ({
    bodyText,
    expectedCapability,
    intent,
  }) => {
    const launcherSource = await readEmbedLauncherScript()
    const script = new FakeElement('script')
    script.src = 'https://app.example.com/radioso-embed.js'
    script.dataset.radiosoToken = 'embed-token'
    script.dataset.radiosoPageContext = 'content'

    const head = new FakeElement('head')
    const body = new FakeElement('body')
    body.textContent = bodyText
    const document = {
      readyState: 'complete',
      currentScript: script,
      scripts: [script],
      head,
      body,
      documentElement: { clientWidth: 1024, clientHeight: 768, lang: 'en' },
      title: 'Host page',
      createElement: (tagName: string) => new FakeElement(tagName),
      getElementById: () => null,
      addEventListener: vi.fn(),
    }
    const sessionStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    }
    const sessionUrl = (url: unknown) => String(url).includes('/api/embed/session/')
    const fetch = vi.fn(async (url: unknown) => {
      if (sessionUrl(url)) {
        return {
          ok: true,
          json: async () => ({
            publicChatToken: 'public-chat-token',
            publicSessionToken: 'public-session-token',
            publicSessionId: 'public-session-id',
            resumeToken: 'resume-token',
            resumeExpiresAt: new Date(Date.now() + 60_000).toISOString(),
            workspaceName: 'Acme',
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({
          launcherLabel: 'Chat with us',
          launcherPosition: 'bottom-right',
          theme: { brand: '#0f172a', brandText: '#f8fafc', surface: '#ffffff', text: '#0f172a' },
          copy: {},
          expertOverrides: {},
          proactiveGreetingEnabled: false,
        }),
      }
    })
    const window = {
      location: { href: 'https://host.example.com/page', origin: 'https://host.example.com' },
      navigator: { languages: ['en-US'], language: 'en-US' },
      sessionStorage,
      matchMedia: vi.fn(() => ({ matches: false })),
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        callback(0)
        return 1
      },
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      visualViewport: null,
    }

    vm.runInNewContext(launcherSource, {
      document,
      window,
      fetch,
      URL,
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      requestAnimationFrame: window.requestAnimationFrame,
    })
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve()
    }

    // A page view alone loads no chat frame: the host's page views would
    // otherwise each render one.
    const iframes = () => collectElements(body, (element) => element.tagName === 'IFRAME')
    expect(iframes()).toHaveLength(0)

    // Pointing at or focusing the launcher loads it, still without a session.
    const button = collectElements(body, (element) => element.tagName === 'BUTTON')[0]
    button.dispatchEvent(intent)
    button.dispatchEvent(intent)
    expect(iframes()).toHaveLength(1)
    const iframe = iframes()[0]
    expect(iframe.loading).toBe('eager')
    expect(fetch.mock.calls.some(([url]) => sessionUrl(url))).toBe(false)
    const postMessage = vi.fn()
    iframe.contentWindow = { postMessage }

    const messageHandlers = window.addEventListener.mock.calls
      .filter(([eventName]) => eventName === 'message')
      .map(([, handler]) => handler as (event: unknown) => void)
    const dispatchFromFrame = (data: unknown) => {
      for (const handler of messageHandlers) {
        handler({ source: iframe.contentWindow, origin: 'https://app.example.com', data })
      }
    }

    // The frame boots and pings READY while the widget is still closed — this
    // must NOT trigger a session bootstrap.
    dispatchFromFrame({ type: 'radioso:embed:ready' })
    for (let index = 0; index < 5; index += 1) {
      await Promise.resolve()
    }
    expect(fetch.mock.calls.some(([url]) => sessionUrl(url))).toBe(false)
    expect(postMessage).not.toHaveBeenCalled()

    // Opening the widget triggers the deferred bootstrap: PREPARE, then session.
    button.dispatchEvent('click')

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'radioso:embed:preparing' }),
      'https://app.example.com',
    )
    expect(fetch.mock.calls.some(([url]) => sessionUrl(url))).toBe(true)

    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve()
    }
    const sessionMessage = postMessage.mock.calls.find(
      ([message]) => message.type === 'radioso:embed:session',
    )?.[0]
    expect(sessionMessage).toMatchObject({
      type: 'radioso:embed:session',
      clientContextCapabilities: {
        'page.read': expectedCapability,
      },
    })
    if (bodyText) {
      expect(sessionMessage.pageContext.content).toBe(bodyText)
    } else {
      expect(sessionMessage.pageContext).not.toHaveProperty('content')
    }
  })

  it.each([
    { voice: { available: true }, allow: 'clipboard-read; clipboard-write; microphone', available: true },
    { voice: { available: false }, allow: 'clipboard-read; clipboard-write', available: false },
    { voice: undefined, allow: 'clipboard-read; clipboard-write', available: false },
  ])('delegates the microphone and offers Talk only when the embed config says voice is $voice', async ({ voice, allow, available }) => {
    const launcherSource = await readEmbedLauncherScript()
    const script = new FakeElement('script')
    script.src = 'https://app.example.com/radioso-embed.js'
    script.dataset.radiosoToken = 'embed-token'
    const body = new FakeElement('body')
    const document = {
      readyState: 'complete',
      currentScript: script,
      scripts: [script],
      head: new FakeElement('head'),
      body,
      documentElement: { clientWidth: 1024, clientHeight: 768, lang: 'en' },
      title: 'Host page',
      createElement: (tagName: string) => new FakeElement(tagName),
      getElementById: () => null,
      addEventListener: vi.fn(),
    }
    const sessionUrl = (url: unknown) => String(url).includes('/api/embed/session/')
    const fetch = vi.fn(async (url: unknown) => ({
      ok: true,
      json: async () => (sessionUrl(url)
        ? {
            publicChatToken: 'public-chat-token',
            publicSessionToken: 'public-session-token',
            publicSessionId: 'public-session-id',
            resumeToken: 'resume-token',
            resumeExpiresAt: new Date(Date.now() + 60_000).toISOString(),
            workspaceName: 'Acme',
          }
        : { launcherLabel: 'Chat with us', copy: {}, expertOverrides: {}, proactiveGreetingEnabled: false, ...(voice ? { voice } : {}) }),
    }))
    const window = {
      location: { href: 'https://host.example.com/page', origin: 'https://host.example.com' },
      navigator: { languages: ['en-US'], language: 'en-US' },
      sessionStorage: { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() },
      matchMedia: vi.fn(() => ({ matches: false })),
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        callback(0)
        return 1
      },
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      visualViewport: null,
    }
    vm.runInNewContext(launcherSource, {
      document,
      window,
      fetch,
      URL,
      setTimeout: vi.fn(),
      clearTimeout: vi.fn(),
      requestAnimationFrame: window.requestAnimationFrame,
    })
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve()
    }

    // Pointing at the launcher loads the frame; a page view alone doesn't.
    collectElements(body, (element) => element.tagName === 'BUTTON')[0].dispatchEvent('pointerover')
    const iframe = collectElements(body, (element) => element.tagName === 'IFRAME')[0]
    expect(iframe.allow).toBe(allow)
    const postMessage = vi.fn()
    iframe.contentWindow = { postMessage }
    for (const [eventName, handler] of window.addEventListener.mock.calls) {
      if (eventName === 'message') {
        ;(handler as (event: unknown) => void)({ source: iframe.contentWindow, origin: 'https://app.example.com', data: { type: 'radioso:embed:ready' } })
      }
    }

    const button = collectElements(body, (element) => element.tagName === 'BUTTON')[0]
    button.dispatchEvent('click')
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve()
    }
    const sessionMessage = postMessage.mock.calls.find(([message]) => message.type === 'radioso:embed:session')?.[0]
    expect(sessionMessage.voice).toEqual({ available })
    expect(postMessage).toHaveBeenCalledWith({ type: 'radioso:embed:panel-visibility', open: true }, 'https://app.example.com')

    // Closing the panel tells the frame, which ends a call that is running.
    button.dispatchEvent('click')
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'radioso:embed:panel-visibility', open: false }, 'https://app.example.com')
  })

  describe('identity provider mode', () => {
    // sessionIds lets a test observe a second, distinct publicSessionId on a
    // re-bootstrap (each call to the session endpoint consumes the next
    // entry, repeating the last one once exhausted).
    const mountLauncher = async ({ sessionIds = ['public-session-id'], sessionRefusal }: {
      sessionIds?: string[]
      /** The session endpoint's answer when it refuses the launch; it starts a session unless a case names one. */
      sessionRefusal?: { status: number; body: unknown }
    } = {}) => {
      const launcherSource = await readEmbedLauncherScript()
      const script = new FakeElement('script')
      script.src = 'https://app.example.com/radioso-embed.js'
      script.dataset.radiosoToken = 'embed-token'

      const head = new FakeElement('head')
      const body = new FakeElement('body')
      const document = {
        readyState: 'complete',
        currentScript: script,
        scripts: [script],
        head,
        body,
        documentElement: { clientWidth: 1024, clientHeight: 768, lang: 'en' },
        title: 'Host page',
        createElement: (tagName: string) => new FakeElement(tagName),
        getElementById: () => null,
        addEventListener: vi.fn(),
      }
      const sessionStorage = { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() }
      const sessionUrl = (url: unknown) => String(url).includes('/api/embed/session/')
      let sessionCallCount = 0
      const fetch = vi.fn(async (url: unknown) => {
        if (sessionUrl(url) && sessionRefusal) {
          return { ok: false, status: sessionRefusal.status, json: async () => sessionRefusal.body }
        }
        if (sessionUrl(url)) {
          const publicSessionId = sessionIds[Math.min(sessionCallCount, sessionIds.length - 1)]
          sessionCallCount += 1
          return {
            ok: true,
            json: async () => ({
              publicChatToken: 'public-chat-token',
              publicSessionToken: 'public-session-token',
              publicSessionId,
              resumeToken: 'resume-token',
              resumeExpiresAt: new Date(Date.now() + 60_000).toISOString(),
              workspaceName: 'Acme',
            }),
          }
        }
        return {
          ok: true,
          json: async () => ({
            launcherLabel: 'Chat with us',
            launcherPosition: 'bottom-right',
            theme: { brand: '#0f172a', brandText: '#f8fafc', surface: '#ffffff', text: '#0f172a' },
            copy: {},
            expertOverrides: {},
            proactiveGreetingEnabled: false,
          }),
        }
      })
      const window: Record<string, unknown> = {
        location: { href: 'https://host.example.com/page', origin: 'https://host.example.com' },
        navigator: { languages: ['en-US'], language: 'en-US' },
        sessionStorage,
        matchMedia: vi.fn(() => ({ matches: false })),
        innerWidth: 1024,
        innerHeight: 768,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        requestAnimationFrame: (callback: FrameRequestCallback) => {
          callback(0)
          return 1
        },
        setTimeout: vi.fn(),
        clearTimeout: vi.fn(),
        visualViewport: null,
      }

      vm.runInNewContext(launcherSource, {
        document,
        window,
        fetch,
        URL,
        setTimeout: vi.fn(),
        clearTimeout: vi.fn(),
        requestAnimationFrame: window.requestAnimationFrame,
      })
      for (let index = 0; index < 10; index += 1) {
        await Promise.resolve()
      }

      // Pointing at the launcher loads the frame; a page view alone doesn't.
      collectElements(body, (element) => element.tagName === 'BUTTON')[0].dispatchEvent('pointerover')
      const iframe = collectElements(body, (element) => element.tagName === 'IFRAME')[0]
      const postMessage = vi.fn()
      iframe.contentWindow = { postMessage }

      const messageHandlers = (window.addEventListener as ReturnType<typeof vi.fn>).mock.calls
        .filter(([eventName]) => eventName === 'message')
        .map(([, handler]) => handler as (event: unknown) => void)
      const dispatchFromFrame = (data: unknown) => {
        for (const handler of messageHandlers) {
          handler({ source: iframe.contentWindow, origin: 'https://app.example.com', data })
        }
      }

      const openWidget = async () => {
        // The frame boots and pings READY independently of the widget being
        // opened; bootstrap only starts once both READY and the open click
        // have happened.
        dispatchFromFrame({ type: 'radioso:embed:ready' })
        const button = collectElements(body, (element) => element.tagName === 'BUTTON')[0]
        button.dispatchEvent('click')
        for (let index = 0; index < 10; index += 1) {
          await Promise.resolve()
        }
      }

      return {
        window: window as unknown as { Radioso: { identify: (value: unknown) => void } },
        postMessage,
        dispatchFromFrame,
        openWidget,
        sessionRequestCount: () => fetch.mock.calls.filter(([url]) => sessionUrl(url)).length,
        launcherButton: () => collectElements(body, (element) => element.tagName === 'BUTTON')[0],
      }
    }

    it('asks for the session as the visitor opens, while the frame is still booting', async () => {
      const { postMessage, dispatchFromFrame, sessionRequestCount, launcherButton } = await mountLauncher({})

      // A tap loads the frame and opens at once, so the session request runs
      // alongside the frame's boot instead of after it.
      launcherButton().dispatchEvent('click')
      for (let index = 0; index < 10; index += 1) {
        await Promise.resolve()
      }
      expect(sessionRequestCount()).toBe(1)
      expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'radioso:embed:session' }), expect.anything())

      dispatchFromFrame({ type: 'radioso:embed:ready' })
      for (let index = 0; index < 10; index += 1) {
        await Promise.resolve()
      }
      expect(sessionRequestCount()).toBe(1)
      const posted = postMessage.mock.calls.map(([message]) => message.type)
      expect(posted.indexOf('radioso:embed:preparing')).toBeLessThan(posted.indexOf('radioso:embed:session'))
      expect(posted).toContain('radioso:embed:session')
    })

    it('tells the frame the API error code a launch was refused with, so the frame can say why', async () => {
      const { postMessage, openWidget } = await mountLauncher({
        sessionRefusal: { status: 404, body: { error: { code: 'agent_not_published', message: 'Agent is not published' } } },
      })

      await openWidget()

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'radioso:embed:error', code: 'agent_not_published' }),
        'https://app.example.com',
      )
    })

    it('posts a static string token with identityProvider: false', async () => {
      const { window, postMessage } = await mountLauncher()

      window.Radioso.identify('  token-abc  ')

      expect(postMessage).toHaveBeenCalledWith(
        { type: 'radioso:embed:identity', signedIdentity: 'token-abc', identityProvider: false },
        'https://app.example.com',
      )
    })

    it('invokes a registered provider for an identity-request after bootstrap and replies with its token', async () => {
      const { window, postMessage, dispatchFromFrame, openWidget } = await mountLauncher()
      const provider = vi.fn(async ({ sessionId, origin }: { sessionId: string; origin: string }) => {
        expect(sessionId).toBe('public-session-id')
        expect(origin).toBe('https://host.example.com')
        return 'provider-token'
      })
      window.Radioso.identify(provider)

      await openWidget()

      const sessionMessage = postMessage.mock.calls.find(
        ([message]) => message.type === 'radioso:embed:session',
      )?.[0]
      expect(sessionMessage).toMatchObject({ identityProvider: true, signedIdentity: null })

      postMessage.mockClear()
      dispatchFromFrame({ type: 'radioso:embed:identity-request', requestId: 'req-1' })
      for (let index = 0; index < 20; index += 1) {
        await Promise.resolve()
      }

      expect(provider).toHaveBeenCalledTimes(1)
      expect(postMessage).toHaveBeenCalledWith(
        { type: 'radioso:embed:identity', requestId: 'req-1', signedIdentity: 'provider-token' },
        'https://app.example.com',
      )
    })

    it.each([
      { label: 'throws synchronously', provider: () => { throw new Error('boom') } },
      { label: 'returns a rejected promise', provider: () => Promise.reject(new Error('boom')) },
      { label: 'resolves a non-string value', provider: async () => 42 },
    ])('replies with signedIdentity: null when the provider $label', async ({ provider }) => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { window, postMessage, dispatchFromFrame, openWidget } = await mountLauncher()
      window.Radioso.identify(provider)

      await openWidget()

      postMessage.mockClear()
      dispatchFromFrame({ type: 'radioso:embed:identity-request', requestId: 'req-2' })
      for (let index = 0; index < 20; index += 1) {
        await Promise.resolve()
      }

      expect(postMessage).toHaveBeenCalledWith(
        { type: 'radioso:embed:identity', requestId: 'req-2', signedIdentity: null },
        'https://app.example.com',
      )
      warnSpy.mockRestore()
    })

    it('replies with signedIdentity: null immediately when no provider is registered', async () => {
      const { postMessage, dispatchFromFrame } = await mountLauncher()

      postMessage.mockClear()
      dispatchFromFrame({ type: 'radioso:embed:identity-request', requestId: 'req-3' })

      expect(postMessage).toHaveBeenCalledWith(
        { type: 'radioso:embed:identity', requestId: 'req-3', signedIdentity: null },
        'https://app.example.com',
      )
    })

    it('drops a stale provider reply if the session resets before the provider resolves', async () => {
      const { window, postMessage, dispatchFromFrame, openWidget } = await mountLauncher()
      let resolveProvider: (token: string) => void = () => {}
      const provider = vi.fn(() => new Promise<string>((resolve) => { resolveProvider = resolve }))
      window.Radioso.identify(provider)

      await openWidget()

      postMessage.mockClear()
      dispatchFromFrame({ type: 'radioso:embed:identity-request', requestId: 'req-stale-reset' })
      for (let index = 0; index < 20; index += 1) {
        await Promise.resolve()
      }
      expect(provider).toHaveBeenCalledTimes(1)

      // The session resets (e.g. the visitor started a new chat) while the
      // provider call is still in flight.
      dispatchFromFrame({ type: 'radioso:embed:reset-session' })

      resolveProvider('late-token')
      for (let index = 0; index < 20; index += 1) {
        await Promise.resolve()
      }

      const staleReplies = postMessage.mock.calls.filter(
        ([message]) => message.type === 'radioso:embed:identity' && message.requestId === 'req-stale-reset',
      )
      expect(staleReplies).toHaveLength(0)
    })

    it('drops a stale provider reply if the session is re-bootstrapped before the provider resolves', async () => {
      const { window, postMessage, dispatchFromFrame, openWidget } = await mountLauncher({
        sessionIds: ['public-session-id', 'public-session-id-2'],
      })
      let resolveProvider: (token: string) => void = () => {}
      const provider = vi.fn(() => new Promise<string>((resolve) => { resolveProvider = resolve }))
      window.Radioso.identify(provider)

      await openWidget()

      postMessage.mockClear()
      dispatchFromFrame({ type: 'radioso:embed:identity-request', requestId: 'req-stale-rebootstrap' })
      for (let index = 0; index < 20; index += 1) {
        await Promise.resolve()
      }
      expect(provider).toHaveBeenCalledTimes(1)

      // A fresh READY (bootstrapPromise already settled from openWidget) mints
      // a new session id before the provider call from the old session settles.
      dispatchFromFrame({ type: 'radioso:embed:ready' })
      for (let index = 0; index < 20; index += 1) {
        await Promise.resolve()
      }

      const sessionMessages = postMessage.mock.calls
        .map(([message]) => message)
        .filter((message) => message.type === 'radioso:embed:session')
      expect(sessionMessages.at(-1)?.session).toMatchObject({ publicSessionId: 'public-session-id-2' })

      resolveProvider('late-token')
      for (let index = 0; index < 20; index += 1) {
        await Promise.resolve()
      }

      const staleReplies = postMessage.mock.calls.filter(
        ([message]) => message.type === 'radioso:embed:identity' && message.requestId === 'req-stale-rebootstrap',
      )
      expect(staleReplies).toHaveLength(0)
    })
  })

  describe('collapse-on-scroll for the bubble launcher label', () => {
    const mountBubbleLauncher = async ({
      launcherLabel = 'Chat with us',
      displayModeOverride,
      collapseOnScrollOverride,
    }: {
      launcherLabel?: string
      displayModeOverride?: string
      collapseOnScrollOverride?: string
    } = {}) => {
      const launcherSource = await readEmbedLauncherScript()
      const script = new FakeElement('script')
      script.src = 'https://app.example.com/radioso-embed.js'
      script.dataset.radiosoToken = 'embed-token'
      if (displayModeOverride) {
        script.dataset.radiosoDisplayMode = displayModeOverride
      }
      if (collapseOnScrollOverride) {
        script.dataset.radiosoLauncherCollapseOnScroll = collapseOnScrollOverride
      }

      const head = new FakeElement('head')
      const body = new FakeElement('body')
      const document = {
        readyState: 'complete',
        currentScript: script,
        scripts: [script],
        head,
        body,
        // scrollHeight - innerHeight = 1000, so scrollY reads as a 0-1 progress fraction * 1000.
        documentElement: { clientWidth: 1024, clientHeight: 768, lang: 'en', scrollHeight: 1768 },
        title: 'Host page',
        createElement: (tagName: string) => new FakeElement(tagName),
        getElementById: () => null,
        addEventListener: vi.fn(),
      }
      const sessionStorage = { getItem: vi.fn(() => null), setItem: vi.fn() }
      const fetch = vi.fn(async () => ({
        ok: true,
        json: async () => ({
          launcherLabel,
          launcherPosition: 'bottom-right',
          theme: { brand: '#0f172a', brandText: '#f8fafc', surface: '#ffffff', text: '#0f172a' },
          copy: {},
          expertOverrides: {},
          proactiveGreetingEnabled: false,
        }),
      }))
      const window = {
        location: { href: 'https://host.example.com/page', origin: 'https://host.example.com' },
        navigator: { languages: ['en-US'], language: 'en-US' },
        sessionStorage,
        matchMedia: vi.fn(() => ({ matches: false })),
        innerWidth: 1024,
        innerHeight: 768,
        scrollY: 0,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        requestAnimationFrame: (callback: FrameRequestCallback) => {
          callback(0)
          return 1
        },
        setTimeout: vi.fn(),
        clearTimeout: vi.fn(),
        visualViewport: null,
      }

      vm.runInNewContext(launcherSource, {
        document,
        window,
        fetch,
        URL,
        setTimeout: vi.fn(),
        clearTimeout: vi.fn(),
        requestAnimationFrame: window.requestAnimationFrame,
      })
      for (let index = 0; index < 10; index += 1) {
        await Promise.resolve()
      }

      const button = collectElements(body, (element) => element.tagName === 'BUTTON')[0]
      const scrollHandler = window.addEventListener.mock.calls.find(
        ([eventName]) => eventName === 'scroll',
      )?.[1] as ((event: unknown) => void) | undefined

      return { button, window, scrollHandler }
    }

    it('turns into a close control while the chat is open', async () => {
      const { button } = await mountBubbleLauncher()
      expect(button.dataset.radiosoOpen).toBeUndefined()

      button.dispatchEvent('click')
      expect(button.getAttribute('aria-expanded')).toBe('true')
      expect(button.dataset.radiosoOpen).toBe('true')

      button.dispatchEvent('click')
      expect(button.getAttribute('aria-expanded')).toBe('false')
      expect(button.dataset.radiosoOpen).toBeUndefined()
    })

    it('collapses to icon-only past 20% scroll progress and expands back below 15% by default', async () => {
      const { button, window, scrollHandler } = await mountBubbleLauncher()
      expect(scrollHandler).toBeDefined()

      window.scrollY = 250 // progress 0.25 of the 1000px scrollable range
      scrollHandler?.({})
      expect(button.dataset.radiosoCollapsed).toBe('true')

      window.scrollY = 100 // progress 0.1, below the 0.15 expand threshold
      scrollHandler?.({})
      expect(button.dataset.radiosoCollapsed).toBeUndefined()
    })

    it('does not collapse when the operator opts out via launcherCollapseOnScroll="off"', async () => {
      const { button, window, scrollHandler } = await mountBubbleLauncher({ collapseOnScrollOverride: 'off' })
      expect(scrollHandler).toBeUndefined()
      window.scrollY = 900 // deep scroll, in case a handler exists anyway
      scrollHandler?.({})
      expect(button.dataset.radiosoCollapsed).toBeUndefined()
    })

    it('does not collapse in panel display mode', async () => {
      const { button, window, scrollHandler } = await mountBubbleLauncher({ displayModeOverride: 'panel' })
      expect(scrollHandler).toBeUndefined()
      window.scrollY = 900
      scrollHandler?.({})
      expect(button.dataset.radiosoCollapsed).toBeUndefined()
    })

    it('does not collapse when there is no visible launcher label', async () => {
      const { button, window, scrollHandler } = await mountBubbleLauncher({ launcherLabel: '' })
      expect(scrollHandler).toBeUndefined()
      window.scrollY = 900
      scrollHandler?.({})
      expect(button.dataset.radiosoCollapsed).toBeUndefined()
    })
  })
})
