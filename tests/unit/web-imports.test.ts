import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const PUBLIC = new URL("../../apps/web/public/", import.meta.url);

it("no files of the web app import each other in a circle", () => {
  const imports = new Map(
    readdirSync(PUBLIC)
      .filter((name) => name.endsWith(".js"))
      .map((name) => {
        const code = readFileSync(new URL(name, PUBLIC), "utf8");
        return [name, [...code.matchAll(/^(?:import|\}|export).* from "\.\/(.+)";$/gm)].map((m) => m[1]!)];
      }),
  );
  expect(imports.get("app.js")).toContain("chat.js");
  // Files that import nothing that is left are taken away. What remains is part of a circle, or leads to one.
  for (let before = -1; before !== imports.size;) {
    before = imports.size;
    for (const [name, needs] of imports) if (!needs.some((n) => imports.has(n))) imports.delete(name);
  }
  expect([...imports.keys()]).toEqual([]);
});
