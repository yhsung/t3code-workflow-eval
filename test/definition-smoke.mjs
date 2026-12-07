// Smoke test: evaluate both workflow definitions with minimal T3 stubs.
// Catches missing globals / typos at module load time. Run with: node test/definition-smoke.mjs
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = new URL("..", import.meta.url).pathname;

globalThis.Schema = {
  Struct: (shape) => ({ shape }),
  optional: (schema) => ({ optional: schema }),
  NullOr: (schema) => ({ orNull: schema }),
  Boolean: { tag: "boolean" },
  String: { tag: "string" },
  Number: { tag: "number" },
  Void: { tag: "void" },
  Array: (schema) => ({ array: schema }),
};

globalThis.Effect = {
  fn: (f) => f,
  all: (items) => items,
  tryPromise: (opts) => opts,
  map: (value) => value,
};

globalThis.Option = {
  isNone: () => false,
  getOrNull: (value) => value,
};

globalThis.T3 = {
  workflow: (name, options, body) => ({ name, options, body }),
  agent: (name) => ({ name }),
  ask: (name) => ({ name }),
  stop: (message) => ({ message }),
  title: (text) => ({ text }),
  step: (name) => ({ name }),
  store: { entry: (key) => ({ key }) },
  daily: (when, options) => ({ when, options }),
};

for (const file of ["review-loop.js", "bundle-watch.js"]) {
  const code = readFileSync(join(root, "workflows", file), "utf8");
  const url = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
  const mod = await import(url);
  if (mod.default?.name !== file.replace(".js", "")) {
    throw new Error(`${file}: unexpected workflow name ${mod.default?.name}`);
  }
  console.log(`OK ${file}: ${mod.default.name}`);
}
