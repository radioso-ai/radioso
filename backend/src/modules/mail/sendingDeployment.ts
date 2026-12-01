/**
 * The name a deployment stamps on the mail it sends, as a provider tag value (ASCII letters,
 * digits, `_` and `-`, at most 64). It is derived from the deployment's public origin, so no
 * extra configuration is needed and two deployments of one product never share it.
 *
 * Several deployments can send through one provider project, whose webhooks then deliver every
 * deployment's events to each endpoint; this tag is how a deployment recognises its own mail.
 */
export const SENDING_DEPLOYMENT_TAG = "deployment";

const TAG_VALUE_MAX = 64;

export const sendingDeploymentOf = (source: { APP_BASE_URL?: string | null }): string | null => {
  if (!source.APP_BASE_URL) {
    return null;
  }
  let host: string;
  try {
    host = new URL(source.APP_BASE_URL).host;
  } catch {
    return null;
  }
  const value = host.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, TAG_VALUE_MAX);
  return value || null;
};
