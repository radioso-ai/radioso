import type { GeneralSettings } from '@/lib/api'
import { normalizeLocaleTag } from '@/lib/locale'
import { resolveBuiltInEmbedCopy } from '@/lib/embed-locale-packs'

export type WebsiteEmbedLauncherPosition = 'bottom-right' | 'bottom-left'
type WebsiteEmbedInitialState = 'open' | 'collapsed'
export type WebsiteEmbedDisplayMode = 'bubble' | 'panel'

interface WebsiteEmbedSnippetOverrides {
  locale?: string | null
  initialState?: string | null
  displayMode?: string | null
  pageContext?: 'metadata' | 'content' | null
  copy?: WebsiteEmbedCopyOverrides | null
  theme?: WebsiteEmbedThemeOverrides | null
}

export interface WebsiteEmbedCopy {
  launcherDefaultLabel: string
  embeddedChatTitle: string
  embeddedChatUnavailableTitle: string
  embeddedChatUnavailableMessage: string
  embeddedChatLauncherRequiredMessage: string
  embeddedChatStartingMessage: string
  publicChatSubtitle: string
  publicChatEmptyTitle: string
  publicChatEmptyMessage: string
  startPrompt: string
  publicChatUnavailableTitle: string
  publicChatUnavailableMessage: string
  publicChatLoadOlderMessages: string
  publicChatSendMessageLabel: string
  publicChatContactHumanLabel: string
  publicChatContactHumanMessage: string
  publicChatNewChatLabel: string
  publicChatCollapseLabel: string
  publicChatOpenFullScreenLabel: string
  publicChatOpenNewTabLabel: string
  publicChatDisclaimerTemplate: string
  /** Chip shown beside the assistant's name so a visitor can tell it is not a person. */
  publicChatAiLabel: string
  /** The link to the operator's policy at the end of the agent's privacy notice line. */
  publicChatPrivacyNoticeLinkLabel: string
  publicChatRateLimitRetryTemplate: string
  publicChatMessageFailedMessage: string
  /** Shown in place of the generic failure copy when a turn fails because the
   *  account's conversation quota is exhausted. The composer stays enabled —
   *  quota can be restored at any time, unlike the permanent `publicChatUnavailable*`
   *  takeover for a deactivated chat link. */
  publicChatAgentUnavailableMessage: string
  skillReceiptSubmittedLabel: string
  skillReceiptFailedLabel: string
  /** The voice controls: shown only when the agent takes voice sessions on the website embed. */
  publicChatTalkLabel: string
  publicChatEndCallLabel: string
  publicChatVoiceConnectingStatus: string
  publicChatVoiceListeningStatus: string
  publicChatVoiceSpeakingStatus: string
  publicChatVoiceEndedStatus: string
  publicChatVoiceMicrophoneError: string
  publicChatVoiceUnavailableError: string
  /** Marks a transcript line the caller or the agent said on a voice session. */
  publicChatSpokenLabel: string
  /** Names the disclosure listing an answer's sources. A heading, not a counted
   *  noun: the source count renders beside it, so no plural form is needed. */
  publicChatSourcesLabel: string
  /** Screen-reader names for the citation markers and source links, and the
   *  visible name of a source without a title. `{numbers}` is always a run of
   *  two or more ("1–3", "1, 3"), so the plural wording is safe. */
  publicChatShowSourceTemplate: string
  publicChatShowSourcesTemplate: string
  publicChatOpenSourceLinkTemplate: string
  publicChatUntitledSourceTemplate: string
  /** The photo attachment control and its messages. `{count}` in the limit message is the most photos a message carries. */
  publicChatAttachImageLabel: string
  /** Names one photo's Remove button; `{number}` is its place and `{count}` how many photos are attached. */
  publicChatRemoveImageTemplate: string
  publicChatImageUploadingLabel: string
  /** Alt text for a photo the visitor sent, in the thread. */
  publicChatImageAlt: string
  /** Stands in for a photo that can no longer be shown. */
  publicChatImageUnavailableLabel: string
  publicChatImageUnsupportedMessage: string
  publicChatImageTooLargeMessage: string
  publicChatImageFailedMessage: string
  /** Photos cannot be sent now: the agent stopped taking them, or the plan has no answers left. */
  publicChatImageRefusedMessage: string
  /** The server was too busy to take a photo, even on a second try. */
  publicChatImageBusyMessage: string
  publicChatImageLimitTemplate: string
  /** Stands in for a message withheld after the visitor's consent to what it carried was withdrawn. */
  publicChatWithheldMessageLabel: string
  /** The button under a reply's card that picks it; the card's title follows it for screen readers. */
  publicChatSelectItemLabel: string
  /** The button on a reply picture shown smaller than it is, which opens it full size; the picture's title follows it for screen readers. */
  publicChatPictureExpandLabel: string
  /** Closes the full-size picture viewer. */
  publicChatPictureCloseLabel: string
  /** Switches the viewer to the picture's actual pixels. */
  publicChatPictureActualSizeLabel: string
  /** Switches the viewer back to fitting the picture on screen. */
  publicChatPictureFitLabel: string
  /** Opens the full-size picture in a new tab. */
  publicChatPictureOriginalLabel: string
  /** Shows the previous picture in the viewer. */
  publicChatPicturePreviousLabel: string
  /** Shows the next picture in the viewer. */
  publicChatPictureNextLabel: string
}

export interface WebsiteEmbedTheme {
  launcherBackground: string
  launcherForeground: string
  launcherBorder: string
  launcherShadow: string
  panelBackground: string
  panelForeground: string
  panelBorder: string
  panelShadow: string
  accent: string
  accentForeground: string
  mutedBackground: string
  mutedForeground: string
  inputBackground: string
  inputForeground: string
  inputBorder: string
  inputPlaceholder: string
  assistantBubbleBackground: string
  assistantBubbleForeground: string
  userBubbleBackground: string
  userBubbleForeground: string
}

export type WebsiteEmbedCopyOverrides = Partial<WebsiteEmbedCopy>
export type WebsiteEmbedThemeOverrides = Partial<WebsiteEmbedTheme>
type WebsiteEmbedPageContextMode = 'metadata' | 'content'

export const DEFAULT_WEBSITE_EMBED_LAUNCHER_LABEL = 'Chat with us'
const DEFAULT_WEBSITE_EMBED_SCRIPT_PATH = '/radioso-embed.js'
const DEFAULT_WEBSITE_EMBED_TEST_PATH = '/embed-test'
const DEFAULT_WEBSITE_EMBED_DISPLAY_MODE: WebsiteEmbedDisplayMode = 'bubble'
export const LOCAL_WEBSITE_EMBED_TEST_HARNESS_URL = 'http://127.0.0.1:4321'
const WEBSITE_EMBED_NARROW_VIEWPORT_MAX_WIDTH_PX = 640
const WEBSITE_EMBED_KEYBOARD_SHRINK_THRESHOLD_PX = 120
export const DEFAULT_WEBSITE_EMBED_COPY: WebsiteEmbedCopy = {
  launcherDefaultLabel: 'Chat with us',
  embeddedChatTitle: 'Radioso embedded chat',
  embeddedChatUnavailableTitle: 'Embedded Chat Unavailable',
  embeddedChatUnavailableMessage: 'This embedded chat could not be started from this website.',
  embeddedChatLauncherRequiredMessage: 'This embedded chat must be opened from the launcher script.',
  embeddedChatStartingMessage: 'Summoning {name}...',
  publicChatSubtitle: '',
  publicChatEmptyTitle: 'Start a conversation',
  publicChatEmptyMessage: 'Tell me how I can help.',
  startPrompt: 'Ask a question...',
  publicChatUnavailableTitle: 'Chat Unavailable',
  publicChatUnavailableMessage: 'This chat link is no longer active. Please contact the workspace administrator for access.',
  publicChatLoadOlderMessages: 'Load older messages',
  publicChatSendMessageLabel: 'Send message',
  publicChatContactHumanLabel: 'Talk to a human',
  publicChatContactHumanMessage: 'I want to talk to a human.',
  publicChatNewChatLabel: 'Clear chat',
  publicChatCollapseLabel: 'Collapse chat',
  publicChatOpenFullScreenLabel: 'Open full screen',
  publicChatOpenNewTabLabel: 'Open in new tab',
  publicChatDisclaimerTemplate: '{name} uses AI and can make mistakes.',
  publicChatAiLabel: 'AI',
  publicChatPrivacyNoticeLinkLabel: 'Privacy policy',
  publicChatRateLimitRetryTemplate: 'Try again in {seconds}s.',
  publicChatMessageFailedMessage: 'Sorry, something went wrong. Please try again.',
  publicChatAgentUnavailableMessage: "This assistant isn't available right now. Please try again later.",
  skillReceiptSubmittedLabel: 'Submitted',
  skillReceiptFailedLabel: "Couldn't submit",
  publicChatTalkLabel: 'Talk',
  publicChatEndCallLabel: 'End call',
  publicChatVoiceConnectingStatus: 'Connecting…',
  publicChatVoiceListeningStatus: 'Listening',
  publicChatVoiceSpeakingStatus: 'Speaking',
  publicChatVoiceEndedStatus: 'Call ended',
  publicChatVoiceMicrophoneError: 'Talking needs your microphone.',
  publicChatVoiceUnavailableError: "Talking isn't available right now. Try again later.",
  publicChatSpokenLabel: 'Spoken',
  publicChatSourcesLabel: 'Sources',
  publicChatShowSourceTemplate: 'Show source {number}: {title}',
  publicChatShowSourcesTemplate: 'Show sources {numbers}',
  publicChatOpenSourceLinkTemplate: 'Open {title} in a new tab',
  publicChatUntitledSourceTemplate: 'Document {number}',
  publicChatAttachImageLabel: 'Attach photo',
  publicChatRemoveImageTemplate: 'Remove photo {number} of {count}',
  publicChatImageUploadingLabel: 'Uploading photo…',
  publicChatImageAlt: 'Photo you sent',
  publicChatImageUnavailableLabel: 'Photo unavailable',
  publicChatImageUnsupportedMessage: 'Use a JPEG, PNG or WebP photo.',
  publicChatImageTooLargeMessage: 'That photo is too large.',
  publicChatImageFailedMessage: "Couldn't upload that photo. Try again.",
  publicChatImageRefusedMessage: "Photos can't be sent right now.",
  publicChatImageBusyMessage: 'Busy right now. Try that photo again.',
  publicChatImageLimitTemplate: 'You can send up to {count} photos at once.',
  publicChatWithheldMessageLabel: 'Withheld after consent was withdrawn',
  publicChatSelectItemLabel: 'Select',
  publicChatPictureExpandLabel: 'Enlarge picture',
  publicChatPictureCloseLabel: 'Close',
  publicChatPictureActualSizeLabel: 'View at actual size',
  publicChatPictureFitLabel: 'Fit to screen',
  publicChatPictureOriginalLabel: 'Open original',
  publicChatPicturePreviousLabel: 'Previous picture',
  publicChatPictureNextLabel: 'Next picture',
}
const DEFAULT_WEBSITE_EMBED_THEME: WebsiteEmbedTheme = {
  launcherBackground: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
  launcherForeground: '#f8fafc',
  launcherBorder: 'rgba(15, 23, 42, 0.16)',
  launcherShadow: '0 18px 40px rgba(15, 23, 42, 0.24)',
  panelBackground: '#ffffff',
  panelForeground: '#0f172a',
  panelBorder: 'rgba(148, 163, 184, 0.35)',
  panelShadow: '0 24px 60px rgba(15, 23, 42, 0.28)',
  accent: '#0f172a',
  accentForeground: '#f8fafc',
  mutedBackground: '#f8fafc',
  mutedForeground: '#64748b',
  inputBackground: '#ffffff',
  inputForeground: '#0f172a',
  inputBorder: '#cbd5e1',
  inputPlaceholder: '#94a3b8',
  assistantBubbleBackground: '#ffffff',
  assistantBubbleForeground: '#0f172a',
  userBubbleBackground: '#0f172a',
  userBubbleForeground: '#f8fafc',
}

/** Built-in wording no operator pack, override or link parameter replaces: it says the assistant is an AI. */
export const FIXED_COPY_KEYS = ['publicChatDisclaimerTemplate', 'publicChatAiLabel'] as const

/** The wording an operator may override: every in-frame key except the fixed ones. */
export const COPY_OVERRIDE_KEYS = [
  'launcherDefaultLabel',
  'embeddedChatTitle',
  'embeddedChatUnavailableTitle',
  'embeddedChatUnavailableMessage',
  'embeddedChatLauncherRequiredMessage',
  'embeddedChatStartingMessage',
  'publicChatSubtitle',
  'publicChatEmptyTitle',
  'publicChatEmptyMessage',
  'startPrompt',
  'publicChatUnavailableTitle',
  'publicChatUnavailableMessage',
  'publicChatLoadOlderMessages',
  'publicChatSendMessageLabel',
  'publicChatContactHumanLabel',
  'publicChatContactHumanMessage',
  'publicChatNewChatLabel',
  'publicChatCollapseLabel',
  'publicChatOpenFullScreenLabel',
  'publicChatOpenNewTabLabel',
  'publicChatPrivacyNoticeLinkLabel',
  'publicChatRateLimitRetryTemplate',
  'publicChatMessageFailedMessage',
  'publicChatAgentUnavailableMessage',
  'skillReceiptSubmittedLabel',
  'skillReceiptFailedLabel',
  'publicChatTalkLabel',
  'publicChatEndCallLabel',
  'publicChatVoiceConnectingStatus',
  'publicChatVoiceListeningStatus',
  'publicChatVoiceSpeakingStatus',
  'publicChatVoiceEndedStatus',
  'publicChatVoiceMicrophoneError',
  'publicChatVoiceUnavailableError',
  'publicChatSpokenLabel',
  'publicChatSourcesLabel',
  'publicChatShowSourceTemplate',
  'publicChatShowSourcesTemplate',
  'publicChatOpenSourceLinkTemplate',
  'publicChatUntitledSourceTemplate',
  'publicChatAttachImageLabel',
  'publicChatRemoveImageTemplate',
  'publicChatImageUploadingLabel',
  'publicChatImageAlt',
  'publicChatImageUnavailableLabel',
  'publicChatImageUnsupportedMessage',
  'publicChatImageTooLargeMessage',
  'publicChatImageFailedMessage',
  'publicChatImageRefusedMessage',
  'publicChatImageBusyMessage',
  'publicChatImageLimitTemplate',
  'publicChatWithheldMessageLabel',
  'publicChatSelectItemLabel',
  'publicChatPictureExpandLabel',
  'publicChatPictureCloseLabel',
  'publicChatPictureActualSizeLabel',
  'publicChatPictureFitLabel',
  'publicChatPictureOriginalLabel',
  'publicChatPicturePreviousLabel',
  'publicChatPictureNextLabel',
] as const satisfies readonly (keyof WebsiteEmbedCopy)[]

const THEME_OVERRIDE_KEYS = [
  'launcherBackground',
  'launcherForeground',
  'launcherBorder',
  'launcherShadow',
  'panelBackground',
  'panelForeground',
  'panelBorder',
  'panelShadow',
  'accent',
  'accentForeground',
  'mutedBackground',
  'mutedForeground',
  'inputBackground',
  'inputForeground',
  'inputBorder',
  'inputPlaceholder',
  'assistantBubbleBackground',
  'assistantBubbleForeground',
  'userBubbleBackground',
  'userBubbleForeground',
] as const satisfies readonly (keyof WebsiteEmbedTheme)[]

const escapeHtmlAttribute = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')

const pickFirstValue = (value: string | string[] | null | undefined) =>
  Array.isArray(value) ? value[0] : value

const sanitizeOverrideValue = (value: unknown, maxLength: number) => {
  if (typeof value !== 'string') {
    return null
  }

  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength) {
    return null
  }

  return trimmed
}

const sanitizeStringOverrides = <K extends string>(
  input: unknown,
  keys: readonly K[],
  maxLength: number,
) => {
  if (!input || typeof input !== 'object') {
    return {}
  }

  const next: Partial<Record<K, string>> = {}
  for (const key of keys) {
    const sanitized = sanitizeOverrideValue((input as Record<string, unknown>)[key], maxLength)
    if (sanitized) {
      next[key] = sanitized
    }
  }

  return next
}

const normalizeOrigin = (origin: string) => {
  const trimmed = origin.trim()
  if (!trimmed) {
    return null
  }

  try {
    return new URL(trimmed).origin
  } catch {
    return null
  }
}

export const parseWebsiteEmbedOrigins = (value: string) =>
  value
    .split(/\r?\n/)
    .map(normalizeOrigin)
    .filter((origin): origin is string => Boolean(origin))

export const formatWebsiteEmbedOrigins = (origins: string[]) => origins.join('\n')

export const normalizeWebsiteEmbedLocale = normalizeLocaleTag

export const normalizeWebsiteEmbedInitialState = (value: string | null | undefined): WebsiteEmbedInitialState | null => {
  if (!value) {
    return null
  }

  const normalized = value.trim().toLowerCase()
  if (normalized === 'open' || normalized === 'collapsed') {
    return normalized
  }

  return null
}

export const normalizeWebsiteEmbedDisplayMode = (value: string | null | undefined): WebsiteEmbedDisplayMode | null => {
  if (!value) {
    return null
  }

  const normalized = value.trim().toLowerCase()
  if (normalized === 'bubble' || normalized === 'panel') {
    return normalized
  }

  return null
}

const normalizeWebsiteEmbedPageContextMode = (value: string | null | undefined): WebsiteEmbedPageContextMode | null => {
  if (!value) {
    return null
  }

  const normalized = value.trim().toLowerCase()
  if (normalized === 'metadata' || normalized === 'content') {
    return normalized
  }

  return null
}

const sanitizeWebsiteEmbedCopyOverrides = (input: unknown): WebsiteEmbedCopyOverrides =>
  sanitizeStringOverrides<keyof WebsiteEmbedCopy>(input, COPY_OVERRIDE_KEYS, 280)

/**
 * Select the persisted wording pack for a public surface. This mirrors the
 * launcher's exact-then-base matching so a shared link and embedded widget use
 * the same operator wording for a visitor locale.
 */
export const resolveWebsiteEmbedCopyPack = (
  copyPacks: Record<string, unknown> | null | undefined,
  locale: string | null | undefined,
): WebsiteEmbedCopyOverrides => {
  if (!copyPacks || typeof copyPacks !== 'object') {
    return {}
  }

  const findPack = (candidate: string) => {
    const normalizedCandidate = candidate.trim().toLowerCase()
    return Object.entries(copyPacks).find(([key, value]) =>
      key.trim().toLowerCase() === normalizedCandidate && value && typeof value === 'object' && !Array.isArray(value),
    )?.[1]
  }

  const normalizedLocale = locale?.trim().toLowerCase()
  const candidates = normalizedLocale
    ? [normalizedLocale, normalizedLocale.split('-')[0], 'default', 'en']
    : ['default', 'en']

  for (const candidate of candidates) {
    if (!candidate) continue
    const pack = findPack(candidate)
    if (pack) {
      return sanitizeWebsiteEmbedCopyOverrides(pack)
    }
  }

  return {}
}

const sanitizeWebsiteEmbedThemeOverrides = (input: unknown): WebsiteEmbedThemeOverrides =>
  sanitizeStringOverrides<keyof WebsiteEmbedTheme>(input, THEME_OVERRIDE_KEYS, 160)

const parseWebsiteEmbedJsonOverrides = (value: string | null | undefined) => {
  if (!value) {
    return null
  }

  const trimmed = value.trim()
  if (!trimmed) {
    return null
  }

  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    return null
  }
}

export const parseWebsiteEmbedCopyOverridesParam = (value: string | string[] | null | undefined) =>
  sanitizeWebsiteEmbedCopyOverrides(parseWebsiteEmbedJsonOverrides(pickFirstValue(value)))

export const parseWebsiteEmbedThemeOverridesParam = (value: string | string[] | null | undefined) =>
  sanitizeWebsiteEmbedThemeOverrides(parseWebsiteEmbedJsonOverrides(pickFirstValue(value)))

export const formatWebsiteEmbedRateLimitRetry = (
  copy: Pick<WebsiteEmbedCopy, 'publicChatRateLimitRetryTemplate'>,
  seconds: number,
) => copy.publicChatRateLimitRetryTemplate.replaceAll('{seconds}', String(seconds))

export const formatWebsiteEmbedDisclaimer = (
  copy: Pick<WebsiteEmbedCopy, 'publicChatDisclaimerTemplate'>,
  name: string,
) => copy.publicChatDisclaimerTemplate.replaceAll('{name}', name)

interface WebsiteEmbedViewportSnapshot {
  viewportWidth: number
  layoutViewportHeight: number
  visualViewportHeight?: number | null
  maxLayoutViewportHeight?: number | null
  editableFocused: boolean
}

export const shouldUseWebsiteEmbedNarrowLayout = (viewportWidth: number) =>
  viewportWidth <= WEBSITE_EMBED_NARROW_VIEWPORT_MAX_WIDTH_PX

export const shouldUseWebsiteEmbedCompactKeyboardLayout = ({
  viewportWidth,
  layoutViewportHeight,
  visualViewportHeight,
  maxLayoutViewportHeight,
  editableFocused,
}: WebsiteEmbedViewportSnapshot) => {
  if (!editableFocused || !shouldUseWebsiteEmbedNarrowLayout(viewportWidth)) {
    return false
  }

  if (typeof visualViewportHeight === 'number') {
    if (layoutViewportHeight - visualViewportHeight >= WEBSITE_EMBED_KEYBOARD_SHRINK_THRESHOLD_PX) {
      return true
    }
  }

  if (typeof maxLayoutViewportHeight === 'number') {
    return maxLayoutViewportHeight - layoutViewportHeight >= WEBSITE_EMBED_KEYBOARD_SHRINK_THRESHOLD_PX
  }

  return visualViewportHeight === null
}

// Resolve the in-frame copy for a visitor locale. Layers, lowest priority
// first: the English baseline, the best-matching built-in translation pack for
// `locale`, then operator/script overrides. `locale` is a single visitor
// language tag (exact-then-base matched, e.g. `fr-CA` -> `fr`); the public-link
// pages resolve it from `?locale` or `Accept-Language`. The embedded widget
// already carries fully-resolved `overrides` from the launcher, so this stays a
// no-op layer there unless a locale is also supplied.
export const getWebsiteEmbedCopy = (
  locale: string | null | undefined,
  overrides?: WebsiteEmbedCopyOverrides | null,
): WebsiteEmbedCopy => {
  return {
    ...DEFAULT_WEBSITE_EMBED_COPY,
    ...resolveBuiltInEmbedCopy([locale]),
    ...sanitizeWebsiteEmbedCopyOverrides(overrides),
  }
}

export const getWebsiteEmbedTheme = (overrides?: WebsiteEmbedThemeOverrides | null): WebsiteEmbedTheme => ({
  ...DEFAULT_WEBSITE_EMBED_THEME,
  ...sanitizeWebsiteEmbedThemeOverrides(overrides),
})

const buildWebsiteEmbedCssVars = (theme: WebsiteEmbedTheme) =>
  ({
    '--radioso-launcher-background': theme.launcherBackground,
    '--radioso-launcher-foreground': theme.launcherForeground,
    '--radioso-launcher-border': theme.launcherBorder,
    '--radioso-launcher-shadow': theme.launcherShadow,
    '--radioso-panel-background': theme.panelBackground,
    '--radioso-panel-foreground': theme.panelForeground,
    '--radioso-panel-border': theme.panelBorder,
    '--radioso-panel-shadow': theme.panelShadow,
    '--radioso-accent': theme.accent,
    '--radioso-accent-foreground': theme.accentForeground,
    '--radioso-muted-background': theme.mutedBackground,
    '--radioso-muted-foreground': theme.mutedForeground,
    '--radioso-input-background': theme.inputBackground,
    '--radioso-input-foreground': theme.inputForeground,
    '--radioso-input-border': theme.inputBorder,
    '--radioso-input-placeholder': theme.inputPlaceholder,
    '--radioso-assistant-bubble-background': theme.assistantBubbleBackground,
    '--radioso-assistant-bubble-foreground': theme.assistantBubbleForeground,
    '--radioso-user-bubble-background': theme.userBubbleBackground,
    '--radioso-user-bubble-foreground': theme.userBubbleForeground,
  }) as Record<string, string>

export const buildWebsiteEmbedSurfaceCssVars = (theme: WebsiteEmbedTheme) =>
  ({
    ...buildWebsiteEmbedCssVars(theme),
    '--background': theme.panelBackground,
    '--foreground': theme.panelForeground,
    '--card': theme.panelBackground,
    '--card-foreground': theme.panelForeground,
    '--popover': theme.panelBackground,
    '--popover-foreground': theme.panelForeground,
    '--primary': theme.accent,
    '--primary-foreground': theme.accentForeground,
    '--secondary': theme.mutedBackground,
    '--secondary-foreground': theme.panelForeground,
    '--muted': theme.mutedBackground,
    '--muted-foreground': theme.mutedForeground,
    '--accent': theme.mutedBackground,
    '--accent-foreground': theme.panelForeground,
    '--border': theme.panelBorder,
    '--input': theme.inputBorder,
    '--ring': theme.accent,
  }) as Record<string, string>

export const resolveWebsiteEmbedScriptUrl = (scriptUrl?: string | null, baseUrl?: string) => {
  const normalizedScriptUrl = scriptUrl?.trim()
  if (normalizedScriptUrl) {
    return normalizedScriptUrl
  }

  if (baseUrl) {
    return new URL(DEFAULT_WEBSITE_EMBED_SCRIPT_PATH, baseUrl).toString()
  }

  if (typeof window !== 'undefined' && window.location?.origin) {
    return new URL(DEFAULT_WEBSITE_EMBED_SCRIPT_PATH, window.location.origin).toString()
  }

  return DEFAULT_WEBSITE_EMBED_SCRIPT_PATH
}

const resolveWebsiteEmbedAppOrigin = (scriptUrl?: string | null, baseUrl?: string) => {
  const resolvedScriptUrl = resolveWebsiteEmbedScriptUrl(scriptUrl, baseUrl)

  try {
    return new URL(resolvedScriptUrl, baseUrl).origin
  } catch {
    if (baseUrl) {
      try {
        return new URL(baseUrl).origin
      } catch {
        return baseUrl
      }
    }

    if (typeof window !== 'undefined' && window.location?.origin) {
      return window.location.origin
    }

    return 'http://localhost:3000'
  }
}

const appendSearchParams = (baseUrl: string, params: URLSearchParams) => {
  try {
    const url = new URL(baseUrl)
    url.search = params.toString()
    return url.toString()
  } catch {
    return `${baseUrl.replace(/[?#].*$/, '')}?${params.toString()}`
  }
}

const resolveWebsiteEmbedTestHarnessUrl = (appBaseUrl?: string, harnessBaseUrl?: string) => {
  const normalizedHarnessBaseUrl = harnessBaseUrl?.trim()
  if (normalizedHarnessBaseUrl) {
    return normalizedHarnessBaseUrl
  }

  if (appBaseUrl) {
    return new URL(DEFAULT_WEBSITE_EMBED_TEST_PATH, appBaseUrl).toString()
  }

  if (typeof window !== 'undefined' && window.location?.origin) {
    return new URL(DEFAULT_WEBSITE_EMBED_TEST_PATH, window.location.origin).toString()
  }

  return LOCAL_WEBSITE_EMBED_TEST_HARNESS_URL
}

export const buildWebsiteEmbedTestHarnessUrl = (
  settings: Pick<
    GeneralSettings,
    | 'websiteEmbedToken'
    | 'websiteEmbedScriptUrl'
    | 'websiteEmbedLauncherLabel'
    | 'websiteEmbedLauncherPosition'
  >,
  appBaseUrl?: string,
  overrides?: WebsiteEmbedSnippetOverrides,
  harnessBaseUrl?: string,
) => {
  if (!settings.websiteEmbedToken) {
    return null
  }

  const params = new URLSearchParams()
  params.set('appOrigin', resolveWebsiteEmbedAppOrigin(settings.websiteEmbedScriptUrl, appBaseUrl))
  params.set('token', settings.websiteEmbedToken)

  const displayMode = normalizeWebsiteEmbedDisplayMode(overrides?.displayMode)
  const initialState = normalizeWebsiteEmbedInitialState(overrides?.initialState)
  const copyOverrides = sanitizeWebsiteEmbedCopyOverrides(overrides?.copy)
  const themeOverrides = sanitizeWebsiteEmbedThemeOverrides(overrides?.theme)
  const pageContextMode = normalizeWebsiteEmbedPageContextMode(overrides?.pageContext)

  if (displayMode && displayMode !== DEFAULT_WEBSITE_EMBED_DISPLAY_MODE) {
    params.set('displayMode', displayMode)
  }

  if (initialState) {
    params.set('initialState', initialState)
  }

  if (Object.keys(copyOverrides).length > 0) {
    params.set('copy', JSON.stringify(copyOverrides))
  }

  if (Object.keys(themeOverrides).length > 0) {
    params.set('theme', JSON.stringify(themeOverrides))
  }

  if (pageContextMode && pageContextMode !== 'metadata') {
    params.set('pageContext', pageContextMode)
  }

  return appendSearchParams(resolveWebsiteEmbedTestHarnessUrl(appBaseUrl, harnessBaseUrl), params)
}

export const buildWebsiteEmbedSnippet = (
  settings: Pick<
    GeneralSettings,
    | 'websiteEmbedEnabled'
    | 'websiteEmbedToken'
    | 'websiteEmbedScriptUrl'
  >,
  baseUrl?: string,
) => {
  if (!settings.websiteEmbedEnabled || !settings.websiteEmbedToken) {
    return null
  }

  const scriptUrl = settings.websiteEmbedScriptUrl?.trim()
    || (baseUrl ? resolveWebsiteEmbedScriptUrl(settings.websiteEmbedScriptUrl, baseUrl) : null)
  if (!scriptUrl) {
    return null
  }
  return [
    `<script`,
    `  async`,
    `  src="${escapeHtmlAttribute(scriptUrl)}"`,
    `  data-radioso-token="${escapeHtmlAttribute(settings.websiteEmbedToken)}"`,
    `></script>`,
  ].join('\n')
}
