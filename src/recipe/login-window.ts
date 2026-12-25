/**
 * Login-Fenster: öffnet die Login-Seite des Portals sichtbar mit der Sitzung des Kontos. Der Nutzer
 * meldet sich selbst an (2FA, Captcha, Passkey); sobald die Seite den Login-Ablauf verlässt, prüft
 * `isLoggedIn` des Rezepts, ob es geklappt hat. Dann liefert es die neue Sitzung und schließt.
 */
import type { BrowserContext } from "playwright";
import { BrowserMissingError, type BrowserSettings, openBrowser, type Session } from "./browser.ts";
import type { BrowserRecipe } from "./contract.ts";
import { baseContext, browserContext } from "./execute.ts";

/**
 * Ergebnis des Login-Fensters. Ohne Erfolg: die deutsche Meldung und ihr Code, den die Oberfläche übersetzt
 * (Liste in src/server/service/error-codes.ts, Issue #80); bei einem anderen Fehler dessen Meldung roh als `detail`.
 */
export type LoginResult =
  | { status: "ok"; session: Session }
  | {
      status: "cancelled" | "timeout" | "failed";
      messageCode:
        | "login_browser_missing"
        | "login_cancelled"
        | "login_window_closed"
        | "login_timeout"
        | "login_failed";
      message: string;
      detail?: string;
    };

/** Seiten, auf denen der Login noch läuft: dort nicht prüfen, sonst bricht die Prüfung ihn ab. */
const loginFlow =
  /(log-?in|sign-?in|sign_in|session|two-factor|2fa|mfa|otp|verify|verif|challenge|auth|captcha|passkey|webauthn|airlock|ap\/|\/ax\/)/i;
/**
 * Server, die nur der Anmeldung dienen (signin.ebay.de, dort steht im Pfad nichts davon). Nur der ganze erste Namensteil:
 * account.proton.me etwa ist der angemeldete Bereich.
 */
const loginHost = /^(log-?in|sign-?in|auth)\./i;

function inLoginFlow(url: string): boolean {
  const { hostname, pathname } = new URL(url);
  return loginHost.test(hostname) || loginFlow.test(pathname);
}

export async function interactiveLogin(options: {
  recipe: BrowserRecipe;
  session: Session | null;
  browser?: BrowserSettings;
  timeoutMs?: number;
  signal?: AbortSignal;
  log?(line: string): void;
}): Promise<LoginResult> {
  const { recipe } = options;
  const log = options.log ?? (() => {});
  let opened: Awaited<ReturnType<typeof openBrowser>>;
  try {
    opened = await openBrowser(options.browser ?? {}, { headless: false, recipeId: recipe.id });
  } catch (error) {
    // Kein Browser: eigener Code, die Oberfläche übersetzt den Text; ohne den Grund dahinter
    if (error instanceof BrowserMissingError)
      return { status: "failed", messageCode: "login_browser_missing", message: error.message };
    throw error;
  }
  let context: BrowserContext | undefined;
  try {
    context = await opened.newContext(options.session);
    const page = await context.newPage();
    const closed = new AbortController();
    page.on("close", () => closed.abort());
    await page.goto(recipe.loginUrl);
    await page.bringToFront().catch(() => {});

    const timeoutMs = options.timeoutMs ?? 10 * 60_000;
    const deadline = Date.now() + timeoutMs;
    const signal = windowSignal(timeoutMs, closed.signal, options.signal);
    const ctx = browserContext(baseContext(recipe, { secrets: {}, log, signal }), page, context);
    let checkedUrl = "";
    while (Date.now() < deadline) {
      if (options.signal?.aborted)
        return { status: "cancelled", messageCode: "login_cancelled", message: "Abgebrochen" };
      if (closed.signal.aborted)
        return {
          status: "cancelled",
          messageCode: "login_window_closed",
          message: "Fenster geschlossen, bevor die Anmeldung fertig war",
        };
      await new Promise((r) => setTimeout(r, 1500));
      if (closed.signal.aborted) continue;
      const url = page.url();
      if (url === checkedUrl || inLoginFlow(url)) continue;
      await page.waitForLoadState("load").catch(() => {});
      checkedUrl = url;
      let ok = false;
      try {
        ok = await recipe.isLoggedIn(ctx);
      } catch (error) {
        log(
          `Prüfung nach Seitenwechsel: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (ok) return { status: "ok", session: await context.storageState() };
      // Noch nicht angemeldet: zurück zur Login-Seite, wenn die Prüfung woanders hingeführt hat
      checkedUrl = page.url();
      // Abgebrochen, geschlossen oder Frist vorbei: das Fenster endet oben in der Schleife, ohne die Login-Seite zu laden
      if (signal.aborted) continue;
      if (!inLoginFlow(checkedUrl)) await page.goto(recipe.loginUrl).catch(() => {});
    }
    return {
      status: "timeout",
      messageCode: "login_timeout",
      message: "Keine Anmeldung in 10 Minuten",
    };
  } catch (error) {
    const message = error instanceof Error ? error.message.split("\n")[0]! : String(error);
    return { status: "failed", messageCode: "login_failed", message, detail: message };
  } finally {
    await context?.close().catch(() => {});
    await opened.close();
  }
}

/** Obergrenze für Timer: Node lässt längere sofort ablaufen oder wirft, Bun nicht */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * `ctx.signal` für `isLoggedIn` (wann es abbricht: `signal` in contract.ts). Eine Prüfung, die darauf achtet,
 * hält das Fenster dann nicht bis zu ihrer Rückkehr auf. Ungültige Fristen werfen nicht, damit das Fenster wie vorher
 * endet: negativ oder NaN sofort mit „Zeit abgelaufen“ (die Schleife läuft nicht), Infinity gar nicht von selbst.
 */
function windowSignal(
  timeoutMs: number,
  closed: AbortSignal,
  cancel: AbortSignal | undefined,
): AbortSignal {
  const signals = cancel ? [closed, cancel] : [closed];
  if (timeoutMs <= MAX_TIMER_MS) signals.push(AbortSignal.timeout(Math.max(0, timeoutMs)));
  return AbortSignal.any(signals);
}
