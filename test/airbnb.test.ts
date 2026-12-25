/**
 * Rezept airbnb im echten Chromium, ohne Portal: Steuerdokumente, Dialog, CSV und Einzelrechnung sind eine erfundene
 * Seite mit demselben Aufbau. Alle Werte sind erfunden.
 */
import { type Browser, type BrowserContext, chromium } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import recipe, {
  isSignedIn,
  listDocuments,
  loadInvoices,
  openTaxDocuments,
  parseCsv,
  toInvoiceRef,
} from "../recipes/global/airbnb/recipe.ts";
import { LoginRequiredError, RecipeStepError } from "../src/recipe/contract.ts";
import { baseContext, browserContext } from "../src/recipe/execute.ts";

const HEADER = Array.from({ length: 21 }, (_, i) => `Spalte ${i}`).join(",");
const GUEST_DATA = ["HMTESTCODE", "Erika Beispielgast", "Loft am Beispielplatz"];

/** Eine Zeile der CSV wie bei Airbnb: Link als Formel, Datum Spalte 2, Brutto 16, Währung 17 */
function row({
  key = "",
  number = "TEST-1000-DE-1",
  date = "2026-05-04",
  gross = "12.30",
  type = gross.startsWith("-") ? "Credit note" : "Invoice",
}: {
  key?: string;
  number?: string;
  date?: string;
  gross?: string;
  type?: string;
}) {
  const cells = Array.from({ length: 21 }, () => "");
  cells[0] = key ? `=HYPERLINK("https://www.airbnb.de/invoice/${key}", "${number}")` : number;
  cells[1] = GUEST_DATA[0]!;
  cells[2] = date;
  cells[3] = GUEST_DATA[1]!;
  cells[7] = `${GUEST_DATA[2]},\nzweite Zeile`;
  cells[16] = gross;
  cells[17] = "EUR";
  cells[19] = type;
  return cells.map((c) => `"${c.replaceAll('"', '""')}"`).join(",");
}

const csv = (...rows: string[]) => `\uFEFF${[HEADER, ...rows].join("\r\n")}\r\n`;

interface FakePortal {
  /** CSV je Monat der Auswahl, neuester zuerst */
  months?: string[];
  signedIn?: boolean;
  /** Angemeldet, aber ohne Steuerdokumente für Gastgeber: Die Seite zeigt keinen Reiter */
  noTaxDocuments?: boolean;
  /** Beim n-ten Abruf der Steuerdokumente (ab 1) fehlt der Reiter einmal, danach ist alles wie sonst */
  tabMissingOnLoad?: number;
  /** Land, auf dessen Adresse airbnb.com angemeldet weiterleitet */
  domain?: string;
  /** Weitere Knöpfe neben „Rechnungen“ */
  extraButtons?: string;
  /** Ausstellungsdatum je Link, wenn es nicht der Buchungstag der CSV ist */
  issued?: Record<string, string>;
  /** Ein Block vor dem Kopf der Rechnung, etwa ein Verweis mit derselben Nummer */
  before?: (number: string) => string;
  /** Nach so vielen Abrufen der Steuerdokumente läuft die Sitzung ab: Danach leitet jede neue Seite zur Anmeldung */
  expiresAfterLoads?: number;
}

function documentsPage({ months = [], extraButtons = "" }: FakePortal) {
  return `<!doctype html><main data-testid="account-settings-container">
<button role="tab" data-testid="tax-documents">Documents</button>
<button type="button" id="open">Invoices</button>${extraButtons}</main>
<template id="dialog"><div role="dialog">
  <button type="button">Close</button>
  <input type="radio" name="dateType" value="CHECK_IN" checked>
  <input type="radio" name="dateType" value="HOST_RESPONDED_AT">
  <input type="radio" name="fileType" value="CSV">
  <input type="radio" name="fileType" value="PDF" checked>
  <button type="button" id="bulk-vat-download_month-select_selector-toggle-button">Month</button>
  <ul></ul>
  <footer><button type="button" data-variant="primary" id="submit">Download</button></footer>
  <button type="button" onclick="window.deleted = true">Close</button>
</div></template>
<script>
  const months = ${months.length};
  document.getElementById("open").onclick = () => {
    document.body.append(document.getElementById("dialog").content.cloneNode(true));
    let chosen;
    document.getElementById("bulk-vat-download_month-select_selector-toggle-button").onclick = () => {
      for (let i = 0; i < months; i++) {
        const li = document.createElement("li");
        li.setAttribute("role", "option");
        li.textContent = "Month " + i;
        li.onclick = () => (chosen = i);
        document.querySelector("ul").append(li);
      }
    };
    document.getElementById("submit").onclick = () => {
      const picked = (name) => document.querySelector("input[name=" + name + "]:checked").value;
      location.href = "/export?month=" + chosen + "&by=" + picked("dateType") + "&as=" + picked("fileType");
    };
  };
</script>`;
}

/** Die Einzelrechnung zu einem Link: Ausstellungsdatum oben, darunter der Buchungstag */
function invoicePage(key: string, { months = [], issued = {}, before = () => "" }: FakePortal) {
  const cells = months.flatMap(parseCsv).find((c) => c[0]?.includes(`/invoice/${key}"`));
  const number = cells?.[0]?.match(/, "([^"]+)"/)?.[1] ?? "TEST-1000-DE-1";
  const booked = cells?.[2] ?? "2026-05-04";
  // Wie bei Airbnb: Datum und Nummer in Spalten des Kopfes, der Buchungstag darunter in der Beschreibung
  return `<main>${before(number)}<div><div>Issue date<div>${issued[key] ?? booked}</div></div><div>Invoice number<div>${number}</div></div></div>
<div><p>Fee for the booking on ${booked}</p><p>Stay from 2026-07-01 to 2026-07-08</p></div></main>
<div data-testid="main-cookies-banner-container">Cookies <button>Accept all</button></div>`;
}

/** Kontext mit der erfundenen Seite; `requests` sammelt alles, was der Browser abruft */
/** Angemeldet auf der Kontoseite, aber ohne Reiter der Steuerdokumente */
const ACCOUNT_WITHOUT_TAB = `<main data-testid="account-settings-container"><h1>Nothing to see here</h1></main>`;

async function openPortal(portal: FakePortal) {
  const context = await browser.newContext({ acceptDownloads: true });
  const requests: string[] = [];
  let documentLoads = 0;
  const { signedIn = true, domain = "com", months = [] } = portal;
  const home = domain.includes("airbnb") ? domain : `www.airbnb.${domain}`;
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    requests.push(`${route.request().method()} ${url.host}${url.pathname}${url.search}`);
    const html = (body: string) => route.fulfill({ contentType: "text/html", body });
    if (url.pathname === "/login") return html("<h1>Log in</h1>");
    // Die CSV (`/export`) ist ausgenommen: Der Monat, dessen Seite vor dem Ablauf offen war, wird noch geladen
    const expired =
      portal.expiresAfterLoads !== undefined &&
      documentLoads >= portal.expiresAfterLoads &&
      url.pathname !== "/export";
    if (!signedIn || expired) {
      return html(`<script>location.replace("https://${url.host}/login")</script>`);
    }
    if (url.host !== home) {
      return html(`<script>location.replace("https://${home}${url.pathname}")</script>`);
    }
    if (url.pathname === "/export") {
      return route.fulfill({
        contentType: "application/octet-stream",
        headers: { "content-disposition": "attachment; filename=export.csv" },
        body: months[Number(url.searchParams.get("month"))] ?? csv(),
      });
    }
    if (url.pathname.startsWith("/invoice/")) {
      return html(invoicePage(url.pathname.slice("/invoice/".length), portal));
    }
    if (url.pathname.includes("/tax-documents/") && ++documentLoads === portal.tabMissingOnLoad) {
      return html(ACCOUNT_WITHOUT_TAB);
    }
    if (portal.noTaxDocuments) return html(ACCOUNT_WITHOUT_TAB);
    return html(documentsPage(portal));
  });
  const page = await context.newPage();
  const lines: string[] = [];
  const base = baseContext(recipe, { secrets: {}, log: (line) => lines.push(line) });
  return { context, page, lines, requests, ctx: browserContext(base, page, context) };
}

let browser: Browser;
const open: BrowserContext[] = [];
async function portal(options: FakePortal) {
  const opened = await openPortal(options);
  open.push(opened.context);
  return opened;
}
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await Promise.all(open.map((c) => c.close()));
  await browser?.close();
});

const TWO_MONTHS = [
  csv(
    row({ key: "aaa111", gross: "12.30" }),
    row({ key: "bbb222", gross: "-12.30", date: "2026-05-20" }),
  ),
  csv(
    row({ key: "ccc333", number: "TEST-0900-DE-1", date: "2026-04-02" }),
    row({ key: "ddd444", number: "TEST-0800-DE-1", date: "2026-04-01" }),
  ),
];

describe("Rezept airbnb: Liste", () => {
  it("liefert Rechnung und Gutschrift mit derselben Nummer als zwei Einträge", async () => {
    const { ctx } = await portal({ months: TWO_MONTHS });
    const invoices = await loadInvoices(ctx, "2026-05-01", 3000);
    expect(invoices.map((i) => [i.id, i.date, i.total, i.title])).toEqual([
      ["aaa111", "2026-05-04", 1230, "Airbnb host service fee invoice TEST-1000-DE-1"],
      ["bbb222", "2026-05-20", -1230, "Airbnb host service fee credit note TEST-1000-DE-1"],
    ]);
  });

  it("nimmt das Ausstellungsdatum der Seite: eine später ausgestellte Gutschrift fehlt nicht", async () => {
    const months = [
      csv(),
      csv(
        row({ key: "aaa111", date: "2026-02-10" }),
        row({ key: "bbb222", date: "2026-02-10", gross: "-12.30" }),
        row({ key: "ccc333", date: "2026-04-28" }),
      ),
    ];
    const { ctx, requests } = await portal({
      months,
      issued: { bbb222: "2026-05-06", ccc333: "2026-05-03" },
    });
    const invoices = await loadInvoices(ctx, "2026-05-01", 3000);
    expect(invoices.map((i) => [i.id, i.date])).toEqual([
      ["bbb222", "2026-05-06"],
      ["ccc333", "2026-05-03"],
    ]);
    // Die lange vorher gebuchte Rechnung wird nicht erst geöffnet
    expect(requests.some((r) => r.endsWith("/invoice/aaa111"))).toBe(false);
  });

  it.each([
    ["kein Datum im Format JJJJ-MM-TT", "May 6, 2026"],
    ["zwei Daten", "2026-05-06 2026-05-07"],
    ["ein Datum in der Zukunft", "2999-01-01"],
    ["ein Datum vor der Buchung", "2026-05-03"],
  ])("meldet einen Fehler, wenn im Kopf der Rechnung %s steht", async (_, header) => {
    const { ctx } = await portal({
      months: [csv(row({ key: "aaa111" }))],
      issued: { aaa111: header },
    });
    await expect(loadInvoices(ctx, "2026-05-01", 3000)).rejects.toThrow("issue date");
  });

  /** Eine zweite Nennung der Nummer mit Datum daneben, etwa der Verweis einer Gutschrift auf ihre Rechnung */
  const reference =
    (date: string, style = "") =>
    (number: string) =>
      `<div style="${style}"><div>Related<div>${date}</div></div><div>Invoice<div>${number}</div></div></div>`;
  const oneInvoice = { months: [csv(row({ key: "aaa111" }))], issued: { aaa111: "2026-05-06" } };

  it("meldet einen Fehler, wenn die Nummer mehrmals mit verschiedenem Datum dasteht", async () => {
    const { ctx } = await portal({ ...oneInvoice, before: reference("2026-05-05") });
    await expect(loadInvoices(ctx, "2026-05-01", 3000)).rejects.toThrow("issue date");
  });

  it.each([
    ["dasselbe Datum nennt", reference("2026-05-06")],
    ["nicht zu sehen ist", reference("2026-05-05", "display: none")],
  ])("liest das Datum, wenn die zweite Nennung %s", async (_, before) => {
    const { ctx } = await portal({ ...oneInvoice, before });
    const [invoice] = await loadInvoices(ctx, "2026-05-01", 3000);
    expect(invoice?.date).toBe("2026-05-06");
  });

  it("meldet einen Fehler, wenn neben einer Nennung der Nummer kein Datum steht", async () => {
    // Etwa wenn Airbnb das Datum im Kopf verschiebt und nur noch ein Verweis eines daneben hat
    const bare = (number: string) => `<div><div><p>${number}</p></div></div>`;
    const { ctx } = await portal({ ...oneInvoice, before: bare });
    await expect(loadInvoices(ctx, "2026-05-01", 3000)).rejects.toThrow("issue date");
  });

  describe("mit fester Uhr: heute ist der 15.06.2026, mittags", () => {
    // Nur `Date` im Testprozess, in dem das Rezept läuft; Zeitgeber und Chromium bleiben echt
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 5, 15, 12));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("nimmt ein Datum von morgen noch an", async () => {
      const { ctx } = await portal({ ...oneInvoice, issued: { aaa111: "2026-06-16" } });
      const [invoice] = await loadInvoices(ctx, "2026-05-01", 3000);
      expect(invoice?.date).toBe("2026-06-16");
    });

    it("meldet einen Fehler bei einem Datum von übermorgen", async () => {
      const { ctx } = await portal({ ...oneInvoice, issued: { aaa111: "2026-06-17" } });
      await expect(loadInvoices(ctx, "2026-05-01", 3000)).rejects.toThrow("issue date");
    });
  });

  it("öffnet Rechnungen, deren Buchung höchstens 31 Tage vor dem Zeitraum liegt", async () => {
    const months = [
      csv(row({ key: "aaa111", date: "2026-03-31" }), row({ key: "bbb222", date: "2026-03-30" })),
    ];
    const { ctx, requests } = await portal({ months, issued: { aaa111: "2026-05-01" } });
    const invoices = await loadInvoices(ctx, "2026-05-01", 3000);
    expect(invoices.map((i) => i.id)).toEqual(["aaa111"]);
    expect(requests.some((r) => r.endsWith("/invoice/bbb222"))).toBe(false);
  });

  it("liest jeden angebotenen Monat nach Buchungsdatum als CSV und klickt sonst nichts", async () => {
    const { ctx, requests } = await portal({ months: TWO_MONTHS });
    await loadInvoices(ctx, "2020-01-01", 3000);
    expect(requests.filter((r) => r.includes("/export"))).toEqual([
      "GET www.airbnb.com/export?month=0&by=HOST_RESPONDED_AT&as=CSV",
      "GET www.airbnb.com/export?month=1&by=HOST_RESPONDED_AT&as=CSV",
    ]);
    expect(requests.filter((r) => !r.startsWith("GET "))).toEqual([]);
  });

  it("gibt keine Buchungscodes, Namen oder Inserate in Einträge oder Protokoll", async () => {
    const { ctx, lines } = await portal({ months: TWO_MONTHS });
    const invoices = await loadInvoices(ctx, "2020-01-01", 3000);
    expect(invoices).toHaveLength(4);
    const seen = JSON.stringify([invoices, lines]);
    for (const secret of GUEST_DATA) expect(seen).not.toContain(secret);
  });

  it("öffnet die Rechnungen auf der Länderadresse, auf die Airbnb weiterleitet", async () => {
    const { ctx } = await portal({ months: [TWO_MONTHS[0]!], domain: "co.uk" });
    const [invoice] = await loadInvoices(ctx, "2020-01-01", 3000);
    expect(invoice?.data).toMatchObject({ url: "https://www.airbnb.co.uk/invoice/aaa111" });
  });

  it("läuft auch auf einer Sprach-Subdomain wie de.airbnb.ch", async () => {
    const swiss = csv(row({ key: "aaa111" })).replaceAll("www.airbnb.de", "de.airbnb.ch");
    const { ctx } = await portal({ months: [swiss], domain: "de.airbnb.ch" });
    expect(await recipe.isLoggedIn(ctx)).toBe(true);
    const [invoice] = await loadInvoices(ctx, "2020-01-01", 3000);
    expect(invoice?.data).toMatchObject({ url: "https://de.airbnb.ch/invoice/aaa111" });
  });

  it("klickt nichts an, wenn der Knopf für die Rechnungen nicht eindeutig ist", async () => {
    const { ctx, page } = await portal({
      months: TWO_MONTHS,
      extraButtons: `<button type="button" onclick="window.deleted = true">Delete</button>`,
    });
    await expect(loadInvoices(ctx, "2020-01-01", 900)).rejects.toThrow("unambiguous");
    expect(await page.locator("[role=dialog]").count()).toBe(0);
    expect(await page.evaluate(() => "deleted" in window)).toBe(false);
  });
});

describe("Rezept airbnb: Liste mit Aufstellung", () => {
  it("hängt die Aufstellung des Vorjahrs an die Rechnungen, auf der Länderadresse der Sitzung", async () => {
    const { ctx } = await portal({ months: TWO_MONTHS, domain: "de" });
    const documents = await listDocuments(ctx, "2020-01-01", "2026-12-25", 3000);
    expect(documents).toHaveLength(5);
    expect(documents.at(-1)).toMatchObject({
      id: "earnings-statement-2025",
      documentKind: "earnings-statement",
      data: { year: 2025, origin: "https://www.airbnb.de" },
    });
  });

  it("nennt keine Aufstellung, wenn der Zeitraum erst im laufenden Jahr beginnt", async () => {
    const { ctx } = await portal({ months: TWO_MONTHS });
    const documents = await listDocuments(ctx, "2026-01-01", "2026-12-25", 3000);
    expect(documents.some((d) => d.documentKind === "earnings-statement")).toBe(false);
  });
});

describe("Rezept airbnb: abgelaufene Sitzung", () => {
  it("meldet nicht angemeldet, damit der Abruf „Anmeldung nötig“ sagt", async () => {
    const { ctx } = await portal({ signedIn: false });
    expect(await recipe.isLoggedIn(ctx)).toBe(false);
  });

  it("ist angemeldet, wenn die Steuerdokumente erscheinen", async () => {
    const { ctx } = await portal({ domain: "de" });
    expect(await recipe.isLoggedIn(ctx)).toBe(true);
  });

  it("scheitert beim Lesen, statt „keine Rechnungen“ zu melden", async () => {
    const { ctx } = await portal({ signedIn: false });
    await expect(loadInvoices(ctx, "2020-01-01", 900)).rejects.toThrow("Session expired");
  });

  it("ist angemeldet, auch wenn das Konto keine Steuerdokumente hat", async () => {
    const { page } = await portal({ noTaxDocuments: true });
    expect(await isSignedIn(page, 900)).toBe(true);
  });

  it("meldet beim Lesen verständlich, dass das Konto keine Steuerdokumente hat", async () => {
    const { ctx } = await portal({ noTaxDocuments: true });
    await expect(loadInvoices(ctx, "2020-01-01", 900)).rejects.toThrow(
      /no tax documents for hosts/,
    );
  });

  it("druckt nie die Anmeldeseite", async () => {
    const { ctx } = await portal({ signedIn: false });
    const invoice = toInvoiceRef(
      parseCsv(csv(row({ key: "aaa111" })))[1]!,
      "https://www.airbnb.com",
    )!;
    await expect(recipe.download(ctx, invoice)).rejects.toThrow("Session expired");
  });
});

/** Eine Seite ohne Portal-Logik: `handler` antwortet je Adresse; für Umleitungen, die das Portal-Gerüst nicht kennt */
async function plainSite(
  handler: (url: URL) => { status?: number; body: string; headers?: Record<string, string> },
) {
  const context = await browser.newContext();
  open.push(context);
  await context.route("**/*", (route) => {
    const { status = 200, body, headers } = handler(new URL(route.request().url()));
    return route.fulfill({ status, contentType: "text/html", body, headers });
  });
  const page = await context.newPage();
  const base = baseContext(recipe, { secrets: {}, log: () => {} });
  return { page, ctx: browserContext(base, page, context) };
}

/** Airbnb leitet erst nach `ms` Millisekunden per Skript auf `target` */
const redirectAfter = (ms: number, target: string) =>
  plainSite((url) =>
    url.pathname === target || url.pathname === "/login"
      ? { body: "<h1>Log in</h1>" }
      : {
          body: `<main>Loading</main><script>setTimeout(() => location.replace("https://${url.host}${target}"), ${ms})</script>`,
        },
  );

describe("Rezept airbnb: Anmeldung prüfen", () => {
  it("meldet nicht angemeldet, auch wenn Airbnb erst nach 6 Sekunden auf die Anmeldung leitet", async () => {
    const { ctx } = await redirectAfter(6_000, "/login");
    expect(await recipe.isLoggedIn(ctx)).toBe(false);
  });

  it("meldet nicht angemeldet bei Airbnbs Sicherheitsprüfung nach der Anmeldung", async () => {
    const { ctx } = await redirectAfter(0, "/airlock/challenge");
    expect(await recipe.isLoggedIn(ctx)).toBe(false);
  });

  it("ist nicht angemeldet, solange eine Airbnb-Seite weder Konto noch Anmeldung zeigt", async () => {
    // Etwa eine Zwischenseite oder ein Captcha auf Airbnb: „nicht auf die Anmeldung umgeleitet“ heißt nicht „angemeldet“
    const { page } = await plainSite(() => ({ body: "<main>One moment, please</main>" }));
    await expect(isSignedIn(page, 900)).rejects.toThrow("did not load");
  });

  it("scheitert beim Lesen mit „did not load“, wenn die Seite weder Konto noch Reiter zeigt", async () => {
    const { ctx } = await plainSite(() => ({ body: "<main>One moment, please</main>" }));
    await expect(loadInvoices(ctx, "2020-01-01", 900)).rejects.toThrow(
      "The tax documents page did not load",
    );
  });

  it("ist angemeldet, sobald die Kontoseite da ist, auch ohne Reiter", async () => {
    const { page } = await plainSite(() => ({
      body: `<main data-testid="account-settings-container">Settings</main>`,
    }));
    const started = Date.now();
    expect(await isSignedIn(page, 20_000)).toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("meldet nicht angemeldet, wenn schon die Antwort auf die Anmeldung leitet, auch ohne Wartezeit", async () => {
    // Die Anmeldeseite wird vor dem Ablauf der Wartezeit geprüft, nicht erst danach
    const { page } = await plainSite((url) =>
      url.pathname === "/login"
        ? { body: "<h1>Log in</h1>" }
        : // Sofort per Skript: Eine Umleitung mit Status 302 ginge an `route` vorbei ins echte Netz
          { body: `<script>location.replace("https://www.airbnb.com/login")</script>` },
    );
    expect(await isSignedIn(page, 0)).toBe(false);
  });

  it("wartet auf den Reiter, wenn die Kontoseite vor ihm erscheint", async () => {
    const { page } = await plainSite(() => ({
      body: `<main data-testid="account-settings-container">Settings</main>
<script>setTimeout(() => document.body.insertAdjacentHTML("beforeend", '<button role="tab" data-testid="tax-documents">Documents</button>'), 1500)</script>`,
    }));
    expect(await openTaxDocuments(page, 5_000)).toBe("available");
  });

  it("arbeitet nicht auf einer fremden Adresse weiter, auch wenn dort Konto und Reiter stehen", async () => {
    const { page } = await plainSite((url) =>
      url.host === "www.airbnb.com"
        ? {
            body: `<script>location.replace("https://www.airbnb.example.org${url.pathname}")</script>`,
          }
        : {
            body: `<main data-testid="account-settings-container"><button role="tab" data-testid="tax-documents">Documents</button></main>`,
          },
    );
    await expect(openTaxDocuments(page, 900)).rejects.toThrow("did not load");
  });

  it("ist angemeldet, wenn nur der Reiter da ist", async () => {
    const { page } = await plainSite(() => ({
      body: `<main><button role="tab" data-testid="tax-documents">Documents</button></main>`,
    }));
    expect(await isSignedIn(page, 900)).toBe(true);
  });

  it("meldet nicht angemeldet, wenn Airbnb erst in der letzten Wartezeit auf die Anmeldung leitet", async () => {
    const { page } = await plainSite((url) => ({
      body: url.pathname === "/login" ? "<h1>Log in</h1>" : "<main>Loading</main>",
    }));
    // Die Umleitung kommt genau in der einen Wartezeit, die bei pageMs = 250 bleibt; danach prüft die Schleife noch einmal
    const wait = page.waitForTimeout.bind(page);
    page.waitForTimeout = async (ms) => {
      await wait(ms);
      await page.goto("https://www.airbnb.com/login");
    };
    expect(await isSignedIn(page, 250)).toBe(false);
  });

  it("wirft, wenn Airbnb auf eine fremde Adresse leitet, auch wenn dort ein Reiter steht", async () => {
    const { page } = await plainSite((url) =>
      url.host === "www.airbnb.com"
        ? {
            body: `<script>location.replace("https://www.airbnb.example.org${url.pathname}")</script>`,
          }
        : {
            body: `<main><button role="tab" data-testid="tax-documents">Documents</button></main>`,
          },
    );
    await expect(isSignedIn(page, 900)).rejects.toThrow("did not load");
  });
});

describe("Rezept airbnb: Sitzung läuft mitten im Abruf ab", () => {
  /** Der Fehler des Rezepts, auch wenn ein Schritt (`ctx.step`) ihn verpackt */
  async function failure(promise: Promise<unknown>): Promise<unknown> {
    const error = await promise.then(
      () => expect.unreachable("der Abruf sollte scheitern"),
      (e: unknown) => e,
    );
    return error instanceof RecipeStepError ? error.cause : error;
  }
  const count = (requests: string[], part: string) =>
    requests.filter((r) => r.includes(part)).length;

  it("in der Monatsliste: Anmeldung nötig ohne zweiten Versuch, sonst steht ein abgelaufenes Konto auf fehlgeschlagen und niemand meldet sich an", async () => {
    const { ctx, requests } = await portal({ months: TWO_MONTHS, expiresAfterLoads: 1 });
    const error = await failure(loadInvoices(ctx, "2020-01-01", 900));
    expect(error).toBeInstanceOf(LoginRequiredError);
    expect(error).toMatchObject({ message: "Session expired: please log in again" });
    // Monat 1 und genau ein Versuch für Monat 2
    expect(count(requests, "/tax-documents/")).toBe(2);
  });

  it("beim Lesen des Ausstellungsdatums: Anmeldung nötig ohne zweiten Versuch, sonst meldet der Abruf „fehlgeschlagen“ statt „Anmelden“", async () => {
    const months = [csv(row({ key: "aaa111" }))];
    const { ctx, requests } = await portal({ months, expiresAfterLoads: 1 });
    const error = await failure(loadInvoices(ctx, "2020-01-01", 900));
    expect(error).toBeInstanceOf(LoginRequiredError);
    expect(count(requests, "/invoice/aaa111")).toBe(1);
  });

  it("beim Öffnen einer Einzelrechnung: Anmeldung nötig ohne zweiten Versuch, sonst lädt der Abruf mit abgelaufener Sitzung weiter", async () => {
    const { ctx, requests } = await portal({ signedIn: false });
    const invoice = toInvoiceRef(
      parseCsv(csv(row({ key: "aaa111" })))[1]!,
      "https://www.airbnb.com",
    );
    const error = await failure(recipe.download(ctx, invoice));
    expect(error).toBeInstanceOf(LoginRequiredError);
    expect(count(requests, "/invoice/aaa111")).toBe(1);
  });

  it("ein anderer Fehler bleibt ein gewöhnlicher Fehler, sonst hieße jede hängende Seite „Anmeldung nötig“", async () => {
    const { ctx } = await plainSite(() => ({ body: "<main>One moment, please</main>" }));
    const error = await failure(loadInvoices(ctx, "2020-01-01", 900));
    expect(error).not.toBeInstanceOf(LoginRequiredError);
    expect(error).toMatchObject({ message: "The tax documents page did not load" });
  });
});

describe("Rezept airbnb: Monats-CSV", () => {
  it("lädt die CSV über ctx.download mit 90 Sekunden Frist, sonst bricht ein Export nach den üblichen 30 Sekunden ab", async () => {
    const { ctx } = await portal({ months: TWO_MONTHS });
    const download = vi.fn(ctx.download);
    const invoices = await loadInvoices({ ...ctx, download }, "2020-01-01", 3000);
    expect(invoices).toHaveLength(4);
    expect(download).toHaveBeenCalledTimes(2);
    for (const [, options] of download.mock.calls) expect(options).toEqual({ timeoutMs: 90_000 });
  });
});

describe("Rezept airbnb: Einzelrechnung mit Fehlerstatus", () => {
  it("druckt keine Rechnungsseite, die mit Status 500 kommt", async () => {
    const { ctx } = await plainSite(() => ({
      status: 500,
      body: "<main><div>Invoice number<div>TEST-1000-DE-1</div></div></main>",
    }));
    const invoice = toInvoiceRef(
      parseCsv(csv(row({ key: "aaa111" })))[1]!,
      "https://www.airbnb.com",
    );
    await expect(recipe.download(ctx, invoice)).rejects.toThrow("answered 500");
  });
});

describe("Rezept airbnb: Wiederholen", () => {
  const documentsRequests = (requests: string[]) =>
    requests.filter((r) => r.includes("/account-settings/taxes/tax-documents/")).length;

  it("wiederholt nicht, wenn das Konto keine Steuerdokumente hat", async () => {
    const { ctx, requests } = await portal({ noTaxDocuments: true });
    await expect(loadInvoices(ctx, "2020-01-01", 900)).rejects.toThrow("no tax documents");
    expect(documentsRequests(requests)).toBe(1);
  });

  it("wiederholt einen Monat nach dem ersten, wenn der Reiter einmal fehlt", async () => {
    // Monat 1 zeigte den Reiter: Fehlt er später, hängt Airbnb nur
    const { ctx } = await portal({ months: TWO_MONTHS, tabMissingOnLoad: 2 });
    expect(await loadInvoices(ctx, "2020-01-01", 900)).toHaveLength(4);
  });

  it("wiederholt andere Fehler einmal", async () => {
    const { ctx, requests } = await portal({
      months: TWO_MONTHS,
      extraButtons: `<button type="button">Other</button>`,
    });
    await expect(loadInvoices(ctx, "2020-01-01", 900)).rejects.toThrow("unambiguous");
    expect(documentsRequests(requests)).toBe(2);
  });
});

describe("Rezept airbnb: Einzelrechnung", () => {
  it("druckt die Rechnung als PDF ohne den Cookie-Hinweis", async () => {
    const { ctx, page } = await portal({});
    const invoice = toInvoiceRef(
      parseCsv(csv(row({ key: "aaa111" })))[1]!,
      "https://www.airbnb.com",
    )!;
    const file = await recipe.download(ctx, invoice);
    expect(new TextDecoder().decode(file.bytes.slice(0, 5))).toBe("%PDF-");
    expect(file.filename).toBe("airbnb-TEST-1000-DE-1.pdf");
    const banner = page.getByTestId("main-cookies-banner-container");
    await page.emulateMedia({ media: "print" });
    expect(await banner.isVisible()).toBe(false);
  });
});

describe("Rezept airbnb: nie still überspringen", () => {
  it("meldet einen Fehler bei einer Zeile ohne Link zur Einzelrechnung", async () => {
    // Ein alter Eintrag lässt sich nicht von einem kaputten Format unterscheiden: nicht stumm weglassen
    const { ctx } = await portal({ months: [csv(row({ key: "aaa111" }), row({}))] });
    await expect(loadInvoices(ctx, "2020-01-01", 3000)).rejects.toThrow("link column");
  });

  it.each([
    ["leer", ""],
    ["eine Fehlerseite statt der CSV", "<html><body>Error</body></html>"],
  ])("meldet einen Fehler, wenn die Datei eines Monats %s ist", async (_, file) => {
    const { ctx } = await portal({ months: [file] });
    await expect(loadInvoices(ctx, "2020-01-01", 3000)).rejects.toThrow("header");
  });

  it("meldet einen Fehler, wenn dieselbe Dokumentart Rechnungen und Gutschriften mischt", async () => {
    // Das Vorzeichen allein sagt, was eine Gutschrift ist: Die Dokumentart der CSV muss dazu passen
    const months = [
      csv(
        row({ key: "aaa111", type: "Document" }),
        row({ key: "bbb222", type: "Document", gross: "-12.30" }),
      ),
    ];
    const { ctx } = await portal({ months });
    await expect(loadInvoices(ctx, "2020-01-01", 3000)).rejects.toThrow("document type");
  });
});

describe("Rezept airbnb: Vorzeichen und Monate", () => {
  it("meldet einen Fehler, wenn Gutschriften künftig positiv geführt werden", async () => {
    // Zwei Dokumentarten mit demselben Vorzeichen: Das Vorzeichen sagt nicht mehr, was eine Gutschrift ist
    const months = [
      csv(
        row({ key: "aaa111", type: "Invoice" }),
        row({ key: "bbb222", type: "Credit note", gross: "12.30" }),
      ),
    ];
    const { ctx } = await portal({ months });
    await expect(loadInvoices(ctx, "2020-01-01", 3000)).rejects.toThrow("document type");
  });

  it("meldet einen Fehler, wenn Gutschriften positiv geführt werden, auch über zwei Monate", async () => {
    // Rechnung in Monat 1, Gutschrift in Monat 2: Die Zuordnung gilt für alle Exporte zusammen, nicht je Monat
    const months = [
      csv(row({ key: "aaa111", type: "Invoice" })),
      csv(row({ key: "bbb222", type: "Credit note", gross: "12.30", date: "2026-04-02" })),
    ];
    const { ctx } = await portal({ months });
    await expect(loadInvoices(ctx, "2020-01-01", 3000)).rejects.toThrow("document type");
  });

  it("meldet einen Fehler, wenn ein Monat zweimal exportiert wird", async () => {
    // Etwa wenn ein Klick auf einen Monat verschluckt wird: Ein Dokument gehört zu genau einem Buchungsmonat
    const month = csv(row({ key: "aaa111" }));
    const { ctx } = await portal({ months: [month, month] });
    await expect(loadInvoices(ctx, "2020-01-01", 3000)).rejects.toThrow("two months");
  });
});

describe("Rezept airbnb: CSV", () => {
  it("meldet einen Fehler, wenn Airbnb die Spalten umbaut", () => {
    const shifted = ["x", ...parseCsv(csv(row({ key: "aaa111" })))[1]!];
    expect(() => toInvoiceRef(shifted, "https://www.airbnb.com")).toThrow("unexpected layout");
  });

  it.each([
    ["einen Betrag mit Dezimalkomma", 16, "12,30", "amount column"],
    ["keinen Betrag", 16, "", "amount column"],
    ["keine Währung", 17, "", "currency column"],
    ["eine Währung, die kein ISO-Code ist", 17, "€", "currency column"],
  ])(
    "meldet einen Fehler bei einer Zeile mit %s, statt einen falschen Wert zu speichern",
    (_, column, value, message) => {
      const cells = parseCsv(csv(row({ key: "aaa111" })))[1]!;
      cells[column] = value;
      expect(() => toInvoiceRef(cells, "https://www.airbnb.com")).toThrow(message);
    },
  );

  it("meldet einen Fehler bei einer Zeile ohne Dokumentart, statt sie einzuordnen", async () => {
    const { ctx } = await portal({ months: [csv(row({ key: "aaa111", type: "" }))] });
    await expect(loadInvoices(ctx, "2020-01-01", 3000)).rejects.toThrow("document type");
  });

  it("meldet einen Fehler, wenn das Datum der CSV anders geschrieben ist", () => {
    const cells = parseCsv(csv(row({ key: "aaa111", date: "04.05.2026" })))[1]!;
    expect(() => toInvoiceRef(cells, "https://www.airbnb.com")).toThrow("date");
  });

  it("folgt keinem Link auf eine Airbnb-Seite, die keine Rechnung ist", () => {
    const cells = parseCsv(csv(row({ key: "aaa111" })))[1]!;
    cells[0] = `=HYPERLINK("https://www.airbnb.de/rooms/123", "TEST-1")`;
    expect(() => toInvoiceRef(cells, "https://www.airbnb.com")).toThrow("unexpected address");
  });

  it("folgt keinem Link ohne HTTPS", () => {
    const cells = parseCsv(csv(row({ key: "aaa111" })))[1]!;
    cells[0] = `=HYPERLINK("http://www.airbnb.de/invoice/aaa111", "TEST-1")`;
    expect(() => toInvoiceRef(cells, "https://www.airbnb.com")).toThrow("unexpected address");
  });

  it("meldet einen Fehler, wenn die Link-Formel anders aussieht, statt den Eintrag wegzulassen", () => {
    const cells = parseCsv(csv(row({ key: "aaa111" })))[1]!;
    cells[0] = `=HYPERLINK("https://www.airbnb.de/invoice/aaa111";"TEST-1")`;
    expect(() => toInvoiceRef(cells, "https://www.airbnb.com")).toThrow("link column");
  });

  it("folgt keinem Link, der nicht zu Airbnb führt", () => {
    const cells = parseCsv(csv(row({ key: "aaa111" })))[1]!;
    cells[0] = `=HYPERLINK("https://www.airbnb.example.org/invoice/aaa111", "TEST-1")`;
    expect(() => toInvoiceRef(cells, "https://www.airbnb.com")).toThrow("unexpected address");
  });
});
