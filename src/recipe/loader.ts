/**
 * Lädt die Rezepte: ein Ordner pro Portal unter recipes/<land>/ oder recipes/global/, darin recipe.ts mit dem Rezept
 * als Default-Export. Keine zentrale Liste.
 */
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { Recipe } from "./contract.ts";
import { OWN_CONTRACT, REPO_CONTRACT, recipeIdFromPath } from "./recipe-path.ts";

const fn = z.custom<(...args: never[]) => unknown>((v) => typeof v === "function", {
  message: "muss eine Funktion sein",
});

const recipeSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "nur Kleinbuchstaben, Ziffern und -"),
  name: z.string().min(1),
  version: z.string().regex(/^\d+\.\d+\.\d+$/, "semver, z. B. 1.0.0"),
  kind: z.enum(["api", "browser"]),
  secrets: z
    .array(
      z.object({
        name: z.string().min(1),
        label: z.string().min(1),
        optional: z.boolean().optional(),
      }),
    )
    .optional(),
  listInvoices: fn,
  download: fn,
  isLoggedIn: fn.optional(),
  hosts: z.array(z.string().min(1)).optional(),
});

export interface LoadedRecipe {
  recipe: Recipe;
  /** Inhalt der README.md des Rezepts (Voraussetzungen, „Last checked“ bzw. „Zuletzt geprüft“), falls vorhanden. */
  readme: string | null;
}

export interface RecipeLoadError {
  id: string;
  message: string;
}

/**
 * Die eingebauten Rezepte im Repo: zwei Ebenen, `recipes/<land>/<name>/` und `recipes/global/<name>/`; die Kennung
 * kommt aus dem Ordner (recipe-path.ts) und muss gleich der `id` im Rezept sein.
 */
export async function loadRecipes(
  dir: string,
): Promise<{ recipes: Map<string, LoadedRecipe>; errors: RecipeLoadError[] }> {
  const recipes = new Map<string, LoadedRecipe>();
  const errors: RecipeLoadError[] = [];
  for (const group of await subfolders(dir)) {
    // Ein Rezept direkt unter recipes/ (wie vor den Länderordnern) nicht stillschweigend übergehen
    if (await Bun.file(join(dir, group, "recipe.ts")).exists()) {
      errors.push({
        id: group,
        message: `recipes/${group}/ liegt in keinem Länderordner: recipes/<land>/<name>/ oder recipes/global/<name>/`,
      });
      continue;
    }
    for (const name of await subfolders(join(dir, group))) {
      const path = `${group}/${name}`;
      let id = path;
      try {
        id = recipeIdFromPath(path);
        recipes.set(id, await loadFolder(resolve(dir, group, name), id, false));
      } catch (error) {
        errors.push({ id, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return { recipes, errors };
}

/**
 * Eigene Rezepte im Datenordner, flach unter ihrer Kennung (`recipes/<kennung>/`). Sie ändern sich zur Laufzeit und
 * werden jedes Mal neu geladen (Bun hält Module sonst im Speicher). Sie dürfen nur importieren, was ein Rezept im Repo
 * darf: den Vertrag und Typen aus playwright. Das ist keine Sandbox (ein Rezept läuft mit den Rechten der App), sondern
 * hält sie einreichbar.
 */
export async function loadOwnRecipeFolders(
  dir: string,
): Promise<{ recipes: Map<string, LoadedRecipe>; errors: RecipeLoadError[] }> {
  const recipes = new Map<string, LoadedRecipe>();
  const errors: RecipeLoadError[] = [];
  for (const id of await subfolders(dir)) {
    try {
      recipes.set(id, await loadFolder(resolve(dir, id), id, true));
    } catch (error) {
      errors.push({ id, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { recipes, errors };
}

/** Unterordner, sortiert, ohne versteckte und mit _ beginnende; ein fehlender Ordner ist leer */
async function subfolders(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !e.name.startsWith("_"))
    .map((e) => e.name)
    .sort();
}

async function loadFolder(folder: string, id: string, fresh: boolean): Promise<LoadedRecipe> {
  const recipe = await loadRecipe(folder, id, fresh);
  const readme = await readFile(join(folder, "README.md"), "utf8").catch(() => null);
  return { recipe, readme };
}

let loadCount = 0;

/** Was außer recipe.ts und README.md in einem Ordner liegt (versteckte Dateien wie .DS_Store ausgenommen) */
async function extraFiles(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true });
  return entries
    .filter((e) => !e.name.startsWith(".") && !["recipe.ts", "README.md"].includes(e.name))
    .map((e) => e.name)
    .sort();
}

function checkImports(source: string, contract: string) {
  const forbidden = forbiddenImports(source, contract);
  if (forbidden.length > 0)
    throw new Error(
      `recipe.ts importiert ${forbidden.map((v) => `„${v}“`).join(", ")}; erlaubt sind nur der Vertrag (${contract}) und Typen aus playwright`,
    );
}

async function loadRecipe(folder: string, id: string, fresh: boolean): Promise<Recipe> {
  const file = join(folder, "recipe.ts");
  const source = await readFile(file, "utf8");
  if (!fresh) {
    // Auch eingebaute Rezepte nur mit dem Vertrag und ohne weiteren Code im Ordner, falls die CI etwas nicht sah,
    // etwa auf einem Dateisystem ohne Unterschied von Groß- und Kleinschreibung (GHSA-grff-jm39-4mvf)
    const extra = await extraFiles(folder);
    if (extra.length > 0)
      throw new Error(
        `Im Rezeptordner liegt mehr als recipe.ts und README.md: ${extra.join(", ")}`,
      );
    checkImports(source, REPO_CONTRACT);
    return checkRecipe((await import(file)) as { default?: unknown }, id);
  }
  checkSyntax(source);
  checkImports(source, OWN_CONTRACT);
  // Jede Fassung unter eigener Adresse, auch zwei Speichern in derselben Millisekunde
  loadCount++;
  return checkRecipe(
    (await import(`${file}?t=${Date.now()}-${loadCount}`)) as { default?: unknown },
    id,
  );
}

/** Syntaxfehler mit Zeile und Spalte, damit ein Agent die Stelle findet (der Import nennt nur die Meldung) */
function checkSyntax(source: string) {
  try {
    new Bun.Transpiler({ loader: "ts" }).transformSync(source);
  } catch (error) {
    const failure = error as {
      message?: string;
      position?: { line: number; column: number } | null;
    };
    const location = failure.position
      ? ` (recipe.ts, Zeile ${failure.position.line}, Spalte ${failure.position.column})`
      : "";
    throw new Error(`${failure.message ?? String(error)}${location}`);
  }
}

/** Imports, die ein Rezept nicht haben darf (wie scripts/modulgrenzen.ts für recipes/) */
function forbiddenImports(source: string, contract: string): string[] {
  const pattern =
    /(?:^|\n)\s*(?:import|export)\s+(type\s+)?(?:[^"';]*?\s+from\s+)?["']([^"']+)["']|import\(\s*([^)]*)\)|\brequire\(\s*([^)]*)\)/g;
  const found: string[] = [];
  for (const m of source.matchAll(pattern)) {
    if (m[3] !== undefined || m[4] !== undefined) {
      found.push((m[3] ?? m[4] ?? "").trim() || "import()");
      continue;
    }
    const target = m[2] ?? "";
    if (target === contract) continue;
    if (target === "playwright" && m[1]) continue;
    found.push(target);
  }
  return found;
}

/**
 * Rezepte, die schon als Module vorliegen: in der App als eine Datei sind sie eingebaut (scripts/app.ts),
 * statt aus recipes/ geladen zu werden. Dieselben Prüfungen wie beim Laden aus dem Ordner.
 */
export function recipesFromModules(
  modules: { id: string; mod: { default?: unknown }; readme: string | null }[],
): { recipes: Map<string, LoadedRecipe>; errors: RecipeLoadError[] } {
  const recipes = new Map<string, LoadedRecipe>();
  const errors: RecipeLoadError[] = [];
  for (const { id, mod, readme } of modules) {
    try {
      recipes.set(id, { recipe: checkRecipe(mod, id), readme });
    } catch (error) {
      errors.push({ id, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { recipes, errors };
}

function checkRecipe(mod: { default?: unknown }, id: string): Recipe {
  const parsed = recipeSchema.safeParse(mod.default);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "export"}: ${i.message}`);
    throw new Error(`recipe.ts ungültig: ${issues.join("; ")}`);
  }
  const recipe = mod.default as Recipe;
  if (recipe.id !== id)
    throw new Error(`id „${recipe.id}“ passt nicht zur Kennung „${id}“, die der Ordner vorgibt`);
  if (recipe.kind === "browser" && typeof recipe.isLoggedIn !== "function") {
    throw new Error("Browser-Rezepte brauchen isLoggedIn");
  }
  return recipe;
}
