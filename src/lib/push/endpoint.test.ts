import { describe, expect, it } from "vitest";

import { isPushServiceEndpoint } from "./endpoint";

describe("isPushServiceEndpoint", () => {
  it("accepts the browsers' push services", () => {
    for (const e of [
      "https://fcm.googleapis.com/fcm/send/abc:def",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/QAbc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
    ]) {
      expect(isPushServiceEndpoint(e), e).toBe(true);
    }
  });

  it("refuses anything else a person could hand the server", () => {
    for (const e of [
      "https://example.com/hook",
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/fcm/send/abc",
      "https://user:pw@fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com.evil.test/x",
      "https://evilnotify.windows.com/x",
      "https://notify.windows.com/x",
      "https://169.254.169.254/latest/meta-data",
      "https://localhost/x",
      "not a url",
      "",
    ]) {
      expect(isPushServiceEndpoint(e), e).toBe(false);
    }
  });
});
