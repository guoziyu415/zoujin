// A page whose code can't be loaded used to leave a blank screen: the site was updated under an open tab, so its
// chunks are gone, or the network dropped. After an update the page reloads by itself (the server keeps the
// playthrough, so it comes back where it was); anything else says so and offers the reload.
import { Component, type ReactNode } from "react";
import { copy } from "../ui/copy";

const KEY = "zj-reloaded-at";
const AGAIN_MS = 60_000; // never twice within this by itself: a loop would be worse than the message

// html: the site's start page as it is now; entry: the script this page started from
export function updated(
  html: string,
  entry: string,
  last: string | null,
  now: number,
): boolean {
  const since = now - Number(last ?? NaN);
  return !!entry && !html.includes(entry) && !(since < AGAIN_MS);
}

export function reloadAfterUpdate(): void {
  addEventListener("vite:preloadError", () => {
    const src = document.querySelector<HTMLScriptElement>(
      "script[type=module][src]",
    )?.src;
    void fetch(import.meta.env.BASE_URL, { cache: "no-store" })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error())))
      .then((html) => {
        const entry = src ? new URL(src).pathname : "";
        const now = Date.now();
        if (!updated(html, entry, sessionStorage.getItem(KEY), now)) return;
        sessionStorage.setItem(KEY, String(now));
        location.reload();
      })
      .catch(() => {}); // offline, or no storage: the message below
  });
}

export class Recover extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(e: unknown) {
    console.error(e);
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    const inStory = /^\/(play|ending)\//.test(location.pathname);
    return (
      <div className="page" role="alert">
        <div className="page-body">
          <p>{copy[inStory ? "page.failed" : "page.failedHome"]}</p>
          <button className="primary" onClick={() => location.reload()}>
            {copy["page.reload"]}
          </button>
          {location.pathname !== "/" && (
            <button onClick={() => location.assign("/")}>
              {copy["page.home"]}
            </button>
          )}
        </div>
      </div>
    );
  }
}
