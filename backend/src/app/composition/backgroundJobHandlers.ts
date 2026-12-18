import type { BackgroundJobHandlerRegistration } from "../../shared/background-jobs/index.js";

/**
 * Every background job kind's handler, the list the runtime is built over: the ones the chat,
 * Slack and onboarding compositions return, Ray's proactive messages, the attribute classification, and the deletion jobs
 * whose handlers the dependency graph builds beside them.
 */
export const backgroundJobHandlers = (input: {
  chat: readonly BackgroundJobHandlerRegistration[];
  slackInbound: readonly BackgroundJobHandlerRegistration[];
  contextClassification: BackgroundJobHandlerRegistration;
  voiceRecordingErasure: BackgroundJobHandlerRegistration;
  visitorImageObjectDeletion: BackgroundJobHandlerRegistration;
  workspaceEventDelivery: BackgroundJobHandlerRegistration;
  onboarding: readonly BackgroundJobHandlerRegistration[];
  copilotProactiveMessage: BackgroundJobHandlerRegistration;
  workspaceStoragePurge: BackgroundJobHandlerRegistration;
}): BackgroundJobHandlerRegistration[] => [
  ...input.chat,
  ...input.slackInbound,
  // A conversation's classified attributes, after a turn commits.
  input.contextClassification,
  // The recordings a deletion handed off, deleted at the voice vendor with the key held beside them.
  input.voiceRecordingErasure,
  // The photos an erasure or the unbound sweep handed off.
  input.visitorImageObjectDeletion,
  // One event subscription's drain: its events, in order, to its target.
  input.workspaceEventDelivery,
  // An onboarding brief's first read, page ranking, crawl start and first answer.
  ...input.onboarding,
  // A line Ray posts into a thread outside a turn, such as the onboarding brief's first answer.
  input.copilotProactiveMessage,
  // A deleted workspace's stored files: handed off by its deletion, or queued by an operator.
  input.workspaceStoragePurge,
];
