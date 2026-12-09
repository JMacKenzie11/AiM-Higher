// WHERE A PUSH MAY GO (PR #741 review): a subscription's endpoint is a
// URL the browser hands us, and sendPush() makes a request to it from
// the server. Taken on trust, anyone signed in could save any https URL
// and have the test button call it for them. So only the browsers' own
// push services are accepted, when a subscription is saved and again
// before every send (save_push_subscription() can be called directly).
//
// The list is the push services the supported browsers use:
//   Chrome, Edge on Android, Samsung Internet: fcm.googleapis.com
//   (android.googleapis.com is its older name);
//   Firefox: updates.push.services.mozilla.com;
//   Safari, iPhone and iPad: web.push.apple.com (and *.push.apple.com);
//   Edge on Windows: *.notify.windows.com.
// A browser that uses another service gets "this browser can't" until
// its host is added here.

const EXACT_HOSTS = new Set([
  "fcm.googleapis.com",
  "android.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
]);

const HOST_SUFFIXES = [".push.apple.com", ".notify.windows.com"];

export function isPushServiceEndpoint(endpoint: string): boolean {
  if (typeof endpoint !== "string" || endpoint.length > 1000) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return false;
  const host = url.hostname.toLowerCase();
  return EXACT_HOSTS.has(host) || HOST_SUFFIXES.some((s) => host.endsWith(s) && host.length > s.length);
}
