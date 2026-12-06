import { badRequest } from "../../../shared/domain/errors.js";

/** A website source's address in one form: http(s), no credentials, no fragment, no trailing slash. */
export const normalizeWebsiteSourceUrl = (value: string): string => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw badRequest("source.url must be a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw badRequest("source.url must use http or https");
  }
  if (url.username || url.password) {
    throw badRequest("source.url must not include credentials");
  }
  url.hash = "";
  if (url.pathname === "/") {
    url.pathname = "";
  } else {
    url.pathname = url.pathname.replace(/\/+$/, "");
  }
  return url.toString().replace(/\/$/, "");
};

/** A website source's default name: its host, and its path when it has one. */
export const deriveWebsiteSourceName = (url: string): string => {
  const parsed = new URL(url);
  const path = parsed.pathname.replace(/^\/+/, "");
  return path ? `${parsed.hostname}/${path}` : parsed.hostname;
};
