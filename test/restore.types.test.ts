import { expect, it } from "vitest";
import { restore, type RestorePlaceholder } from "../src/index.js";

it("11. types", () => {
  const sb8: { placeholder: string; entityId: number; type: string; text: string }[] = [
    { placeholder: "[PERSON_1]", entityId: 1, type: "PERSON", text: "José" },
  ];
  const out: string = restore("[PERSON_1]", sb8);
  const plain: RestorePlaceholder[] = [{ placeholder: "[PERSON_1]", text: "José" }];
  expect(out).toBe(restore("[PERSON_1]", plain));

  // @ts-expect-error text must be a string
  const bad = () => restore(1, []);
  // @ts-expect-error entry without text
  const bad2 = () => restore("x", [{ placeholder: "[A_1]" }]);
  // @ts-expect-error result is a string
  const n: number = restore("x", []);
  void bad;
  void bad2;
  void n;
});
