/**
 * The words of a test notice: interface copy in English, like every other notice. A test is sent to
 * an address the operator chose, and says so, so nobody reads it as a conversation needing them.
 */
export const formatNoticeTest = (input: { agentName: string; workspaceName: string }): {
  subject: string;
  lines: string[];
  webhookIntro: string;
} => {
  const intro = `${input.agentName} in ${input.workspaceName} sends a notice like this one whenever a conversation needs a person. This one is only a test, and nothing needs your attention.`;
  return {
    subject: `Test: ${input.agentName}'s hand-offs reach you here`,
    lines: ["This is a test notice from Radioso.", "", intro],
    webhookIntro: intro,
  };
};

/** The closing line of one address's copy: the link whose confirmation records that this copy arrived. */
export const noticeTestReceiptLine = (url: string): string => `Confirm it reached you: ${url}`;
