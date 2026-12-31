import assert from "node:assert/strict";
import { test } from "node:test";

// Named at run time: the page's own types are not the tests'.
const source: string = "../page/src/keys.ts";

test("keys do not act while typing, or over the list of keys", async () => {
  class Field {
    type: string;
    constructor(type = "text") {
      this.type = type;
    }
  }
  class Input extends Field {}
  class Select extends Field {}
  class Area extends Field {}
  let press = (_: object) => {};
  Object.assign(globalThis, {
    HTMLInputElement: Input,
    HTMLSelectElement: Select,
    HTMLTextAreaElement: Area,
    document: {
      addEventListener: (_: string, listener: (event: object) => void) => {
        press = listener;
      },
    },
  });
  const done: string[] = [];
  let open = false;
  const actions = new Proxy(
    { helpOpen: () => open },
    {
      get: (own, name: string) =>
        name === "helpOpen" ? own.helpOpen : () => done.push(name),
    },
  );
  const { setUpKeys } = await import(source);
  const filter = new Input();
  setUpKeys(filter, actions);
  const key = (name: string, from: object = {}) =>
    press({ key: name, composedPath: () => [from], preventDefault() {} });

  for (const from of [filter, new Select(), new Area()]) key("r", from);
  assert.deepEqual(done, []);
  key("Escape", filter);
  key("r", new Input("checkbox"));
  assert.deepEqual(done, ["leaveFilter", "reload"]);

  done.length = 0;
  open = true;
  for (const name of ["r", "j", "b", "w", "/", "Escape"]) key(name);
  key("Escape", filter);
  assert.deepEqual(done, []);
  key("?");
  assert.deepEqual(done, ["toggleHelp"]);
});
