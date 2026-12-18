import { describe, expect, it } from "vitest";

import { webhookHost } from "../../../src/modules/operatorNotifications/notificationDelivery.js";

describe("webhookHost", () => {
  it.each([
    ["userinfo, port, path, query and fragment dropped", "https://user:pass@hooks.example:8443/a/b?token=s3cret#frag", "hooks.example"],
    ["plain host", "https://hooks.example", "hooks.example"],
    ["uppercase lowered", "https://Hooks.EXAMPLE/notice", "hooks.example"],
    ["IDN as punycode", "https://bücher.example/hook", "xn--bcher-kva.example"],
    ["IPv6 literal, bracketed", "http://[2001:DB8::1]:8080/hook", "[2001:db8::1]"],
    ["IPv4 literal", "http://127.0.0.1:3000/hook", "127.0.0.1"],
    ["not a url", "not a url", null],
    ["empty", "", null],
    ["a host over 253 characters", `https://${"a".repeat(254)}.example/hook`, null],
  ])("%s", (_name, url, expected) => {
    expect(webhookHost(url)).toBe(expected);
  });

  it("is null for a value that is not a string", () => {
    expect(webhookHost(undefined as unknown as string)).toBeNull();
  });
});
