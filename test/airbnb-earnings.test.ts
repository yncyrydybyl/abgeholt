/**
 * Rezept airbnb: Aufstellung der Einkünfte im echten Chromium, ohne Portal. Formular, Dialog und PDF sind eine
 * erfundene Seite mit demselben Aufbau wie bei Airbnb (Werte und `data-testid` der Felder); alle Werte sind erfunden.
 */
import { type Browser, type BrowserContext, chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import recipe, {
  earningsStatementRef,
  openStatementForm,
} from "../recipes/global/airbnb/recipe.ts";
import { LoginRequiredError } from "../src/recipe/contract.ts";
import { baseContext, browserContext } from "../src/recipe/execute.ts";

const PDF = "%PDF-1.4\n% erfundene Aufstellung\n";

interface FakeEarnings {
  /** Wohin das Formular leitet: Airbnbs zweite Bestätigung oder die Anmeldung */
  redirect?: "/airlock/1234567890" | "/login";
  /** Jahr, das „Letztes Jahr“ nennt */
  lastYear?: number;
  /** Land, auf dessen Adresse Airbnb angemeldet weiterleitet */
  domain?: string;
}

/** Das Formular wie bei Airbnb: Zeiträume als Radios mit Wert, der Knopf öffnet einen Dialog mit zwei Wegen */
function formPage(lastYear: number) {
  return `<!doctype html><main>
<label for="LAST_MONTH">Last month<div>1–30 Nov ${lastYear + 1}</div></label>
<input type="radio" id="LAST_MONTH" value="LAST_MONTH" data-testid="date-selector-last_month" checked>
<label for="YEAR_TO_DATE">Year to date<div>1 Jan – 25 Dec ${lastYear + 1}</div></label>
<input type="radio" id="YEAR_TO_DATE" value="YEAR_TO_DATE" data-testid="date-selector-year_to_date">
<label for="LAST_YEAR">Last year<div>1 Jan – 31 Dec ${lastYear}</div></label>
<input type="radio" id="LAST_YEAR" value="LAST_YEAR" data-testid="date-selector-last_year">
<button type="button" data-testid="get-earnings-report-pdf">Get PDF</button>
</main>
<template id="dialog"><div role="dialog">
  <input type="radio" name="download-pdf-radio" data-testid="download-pdf-radio">
  <input type="radio" name="send-by-email-radio" data-testid="send-by-email-radio" checked>
  <button type="button" data-testid="get-earnings-report-pdf-button">Continue</button>
</div></template>
<script>
  // Wie bei Airbnb: Die Zeiträume haben keinen gemeinsamen Namen, das Skript hält genau einen gewählt
  const ranges = [...document.querySelectorAll("main input[type=radio]")];
  for (const radio of ranges) {
    radio.onchange = () => ranges.forEach((other) => (other.checked = other === radio));
  }
  const range = () => ranges.find((radio) => radio.checked).value;
  document.querySelector("[data-testid=get-earnings-report-pdf]").onclick = () => {
    const period = range();
    document.body.append(document.getElementById("dialog").content.cloneNode(true));
    // Wie bei Airbnb: zwei Radios mit eigenem Namen, das Skript hält genau einen gewählt
    const [asDownload, byEmail] = document.querySelectorAll("[role=dialog] input[type=radio]");
    asDownload.onchange = () => (byEmail.checked = false);
    byEmail.onchange = () => (asDownload.checked = false);
    document.querySelector("[data-testid=get-earnings-report-pdf-button]").onclick = () => {
      const email = document.querySelector("[data-testid=send-by-email-radio]").checked;
      location.href = (email ? "/send-by-email" : "/statement.pdf") + "?period=" + period;
    };
  };
</script>`;
}

let browser: Browser;
const opened: BrowserContext[] = [];
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await Promise.all(opened.map((c) => c.close()));
  await browser?.close();
});

async function portal({ redirect, lastYear = 2025, domain = "de" }: FakeEarnings = {}) {
  const context = await browser.newContext({ acceptDownloads: true });
  opened.push(context);
  const requests: string[] = [];
  const home = `www.airbnb.${domain}`;
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    requests.push(`${url.host}${url.pathname}${url.search}`);
    const html = (body: string) => route.fulfill({ contentType: "text/html", body });
    if (url.pathname.startsWith("/airlock/") || url.pathname === "/login") {
      return html("<h1>Confirm it's you</h1>");
    }
    if (url.host !== home) {
      return html(`<script>location.replace("https://${home}${url.pathname}")</script>`);
    }
    if (redirect)
      return html(`<script>location.replace("https://${url.host}${redirect}")</script>`);
    if (url.pathname === "/statement.pdf") {
      return route.fulfill({
        contentType: "application/pdf",
        headers: { "content-disposition": "attachment; filename=statement.pdf" },
        body: PDF,
      });
    }
    if (url.pathname === "/earnings/custom-report") return html(formPage(lastYear));
    return html("<h1>Something else</h1>");
  });
  const page = await context.newPage();
  const base = baseContext(recipe, { secrets: {}, log: () => {} });
  return { page, requests, ctx: browserContext(base, page, context) };
}

const statement = (origin = "https://www.airbnb.de") =>
  earningsStatementRef("2025-01-01", "2026-12-25", origin)!;

describe("Rezept airbnb: Aufstellung im Abrufzeitraum", () => {
  it("nennt die Aufstellung des Vorjahrs als eigene Dokumentart, datiert auf das Jahresende", () => {
    expect(statement()).toEqual({
      id: "earnings-statement-2025",
      date: "2025-12-31",
      documentKind: "earnings-statement",
      title: "Airbnb earnings statement 2025",
      data: { year: 2025, origin: "https://www.airbnb.de" },
    });
  });

  it("nennt sie auch, wenn der Zeitraum Jahre vorher beginnt: Airbnb bietet nur das Vorjahr fest an", () => {
    expect(earningsStatementRef("2019-03-01", "2026-12-25", "https://www.airbnb.de")?.id).toBe(
      "earnings-statement-2025",
    );
  });

  it("nennt sie nicht, wenn der Zeitraum erst im laufenden Jahr beginnt", () => {
    expect(earningsStatementRef("2026-01-01", "2026-12-25", "https://www.airbnb.de")).toBe(
      undefined,
    );
  });

  it("kennt die Dokumentart, sonst verwirft Abgeholt die Aufstellung", () => {
    expect(recipe.documentKinds?.map((k) => k.id)).toEqual(["earnings-statement"]);
  });
});

describe("Rezept airbnb: Aufstellung laden", () => {
  it("wählt „Letztes Jahr“ und Herunterladen statt E-Mail, mit 90 Sekunden Frist", async () => {
    const { ctx, requests } = await portal();
    const download = vi.fn(ctx.download);
    const file = await recipe.download({ ...ctx, download }, statement());
    expect(new TextDecoder().decode(file.bytes.slice(0, 5))).toBe("%PDF-");
    expect(file.filename).toBe("airbnb-earnings-2025.pdf");
    expect(download).toHaveBeenCalledWith(expect.any(Function), { timeoutMs: 90_000 });
    expect(requests).toContain("www.airbnb.de/statement.pdf?period=LAST_YEAR");
    expect(requests.some((r) => r.includes("send-by-email"))).toBe(false);
  });

  it("öffnet das Formular auf der Airbnb-Adresse der Sitzung", async () => {
    const { ctx, requests } = await portal({ domain: "co.uk" });
    await recipe.download(ctx, statement("https://www.airbnb.co.uk"));
    expect(requests[0]).toBe("www.airbnb.co.uk/earnings/custom-report");
  });

  it("lädt nichts, wenn „Letztes Jahr“ ein anderes Jahr nennt, sonst käme über Silvester das falsche Jahr", async () => {
    const { ctx, requests } = await portal({ lastYear: 2026 });
    await expect(recipe.download(ctx, statement())).rejects.toThrow(
      "does not offer 2025 as last year",
    );
    expect(requests.some((r) => r.includes("statement.pdf"))).toBe(false);
  });
});

describe("Rezept airbnb: Aufstellung nie per E-Mail", () => {
  it("klickt nicht weiter, wenn „per E-Mail senden“ gewählt bleibt", async () => {
    const { ctx, page, requests } = await portal();
    // Die Seite hält die E-Mail gewählt, etwa weil Airbnb das Skript umgebaut hat
    await page.addInitScript(() => {
      document.addEventListener("change", (event) => {
        const email = document.querySelector<HTMLInputElement>("[data-testid=send-by-email-radio]");
        if (email && event.target !== email) email.checked = true;
      });
    });
    await expect(recipe.download(ctx, statement())).rejects.toThrow("send by email");
    expect(requests.some((r) => r.includes("send-by-email"))).toBe(false);
  });
});

describe("Rezept airbnb: Aufstellung mit zweiter Bestätigung", () => {
  it("endet bei Airbnbs Bestätigung per SMS oder Anruf in „Anmeldung nötig“ und sagt, was Airbnb will", async () => {
    const { page } = await portal({ redirect: "/airlock/1234567890" });
    const error = await openStatementForm(page, "https://www.airbnb.de", 3000).catch((e) => e);
    expect(error).toBeInstanceOf(LoginRequiredError);
    expect(error.message).toMatch(/second confirmation/);
  });

  it("endet bei abgelaufener Sitzung in „Anmeldung nötig“", async () => {
    const { page } = await portal({ redirect: "/login" });
    const error = await openStatementForm(page, "https://www.airbnb.de", 3000).catch((e) => e);
    expect(error).toBeInstanceOf(LoginRequiredError);
    expect(error.message).toMatch(/Session expired/);
  });

  it("scheitert mit „did not load“, wenn das Formular nicht erscheint, statt „Anmeldung nötig“ zu melden", async () => {
    const { page } = await portal();
    await page.route("**/earnings/custom-report", (route) =>
      route.fulfill({ contentType: "text/html", body: "<main>One moment, please</main>" }),
    );
    const error = await openStatementForm(page, "https://www.airbnb.de", 900).catch((e) => e);
    expect(error).not.toBeInstanceOf(LoginRequiredError);
    expect(error.message).toBe("The earnings statement form did not load");
  });
});

describe("Rezept airbnb: Login-Fenster", () => {
  it("führt über die Einkünfte, damit Airbnbs zweite Bestätigung dort erscheint", () => {
    expect(new URL(recipe.loginUrl).searchParams.get("redirect_url")).toBe(
      "/earnings/custom-report",
    );
  });
});
