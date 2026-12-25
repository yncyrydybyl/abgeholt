/**
 * Login-Fenster erkennt die Anmeldeseiten von eBay und Amazon (#195): Dort darf es nicht prüfen, sonst bricht die
 * Prüfung die Anmeldung ab. eBay trägt „signin“ nur im Servernamen (signin.ebay.de/ws/eBayISAPI.dll), Amazons
 * Passwortseite liegt unter /ax/claim, Airbnbs zweite Bestätigung für Einkünfte unter /airlock/…. Ein lokaler Server
 * und headless Chromium über CDP, ohne Portal; Chromium löst *.localhost selbst auf 127.0.0.1 auf.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineBrowserRecipe } from "../src/recipe/contract.ts";
import { interactiveLogin } from "../src/recipe/login-window.ts";

let browser: Browser;
let cdpEndpoint: string;
let server: Server;
let port: number;
const requests: string[] = [];

beforeAll(async () => {
  const cdpPort = 20000 + Math.floor(Math.random() * 20000);
  browser = await chromium.launch({ args: [`--remote-debugging-port=${cdpPort}`] });
  cdpEndpoint = `http://127.0.0.1:${cdpPort}`;
  server = createServer((req, res) => {
    requests.push(req.url ?? "");
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><body>ok</body></html>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await browser.close();
});

/** Wie oft das Fenster auf der Seite `loginUrl` prüft; die Prüfung gelingt dabei immer */
async function checksOn(loginUrl: string) {
  let checks = 0;
  const recipe = defineBrowserRecipe({
    id: "seiten-de",
    name: "Seiten",
    version: "1.0.0",
    loginUrl,
    async isLoggedIn() {
      checks += 1;
      return true;
    },
    async listInvoices() {
      return [];
    },
    async download() {
      throw new Error("nicht gebraucht");
    },
  });
  // Die Frist reicht für zwei Durchläufe der Schleife (alle 1,5 s)
  const result = await interactiveLogin({
    recipe,
    session: null,
    browser: { cdpEndpoint },
    timeoutMs: 3500,
  });
  return { checks, status: result.status };
}

describe("Login-Fenster: Anmeldeseiten", () => {
  it.each([
    ["„signin“ nur im Servernamen (eBay)", "signin.localhost", "/ws/eBayISAPI.dll"],
    ["„login“ nur im Servernamen (AliExpress)", "login.localhost", "/"],
    ["Passwortseite unter /ax/claim (Amazon)", "127.0.0.1", "/ax/claim"],
    ["Zweite Bestätigung unter /airlock (Airbnb)", "127.0.0.1", "/airlock/1234567890"],
  ])("%s: hier wird nicht geprüft", async (_name, host, path) => {
    expect(await checksOn(`http://${host}:${port}${path}`)).toEqual({
      checks: 0,
      status: "timeout",
    });
  });

  it.each([
    // account.proton.me und account.setapp.com sind angemeldete Bereiche
    ["Kontobereich unter account.…", "account.localhost", "/konto"],
    ["Anmeldewort nur als Teil eines Namens", "oauthority.localhost", "/konto"],
    ["Name endet nur auf ein Anmeldewort", "myauth.localhost", "/konto"],
  ])("%s: hier wird geprüft", async (_name, host, path) => {
    expect(await checksOn(`http://${host}:${port}${path}`)).toEqual({ checks: 1, status: "ok" });
  });

  it("führt die Prüfung auf den Anmeldeserver, lädt das Fenster nicht neu", async () => {
    const recipe = defineBrowserRecipe({
      id: "umleitung-de",
      name: "Umleitung",
      version: "1.0.0",
      loginUrl: `http://127.0.0.1:${port}/bestellungen`,
      // Wie eBay ohne Sitzung: Die Bestellseite leitet auf den Anmeldeserver um
      async isLoggedIn({ page }) {
        await page.goto(`http://signin.localhost:${port}/ws/eBayISAPI.dll`);
        return false;
      },
      async listInvoices() {
        return [];
      },
      async download() {
        throw new Error("nicht gebraucht");
      },
    });
    requests.length = 0;
    await interactiveLogin({ recipe, session: null, browser: { cdpEndpoint }, timeoutMs: 3500 });
    expect(requests.filter((url) => url === "/bestellungen")).toHaveLength(1);
  });
});
