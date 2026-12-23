import { expect, it } from "vitest";
import { param, query } from "./index.js";
import { dataSearch, resolveInput } from "./internal.js";

it("binds nested references and leaves lookalike objects intact", () => {
  const descriptor = {
    capability: "search",
    input: {
      variables: { id: param("id"), filters: [query("q"), null, query("missing")] },
      literal: { $search: "tab", $param: "id", child: query("a") },
    },
  };
  const search = "?q=one&tab=ignored&a=two&q=three";
  expect(resolveInput(descriptor, { id: "m1" }, search)).toEqual({
    variables: { id: "m1", filters: ["one", null, ""] },
    literal: { $search: "tab", $param: "id", child: "two" },
  });
  expect(dataSearch({ descriptor }, search)).toBe("?a=two&q=one&q=three");
});
