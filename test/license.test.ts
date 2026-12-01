import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const COPYRIGHT = "Copyright (c) 2026 Precious Episode LDA, trading as Opami";

const MIT_BODY =
  'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.';

const collapse = (s: string): string => s.replace(/\s+/g, " ").trim();

describe("licence", () => {
  it('package.json license is exactly "MIT"', () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { license?: unknown };
    expect(pkg.license).toBe("MIT");
  });

  it("LICENSE starts with MIT License and names the copyright holder", () => {
    const text = readFileSync("LICENSE", "utf8");
    expect(text.split("\n")[0]).toBe("MIT License");
    expect(text).toContain(COPYRIGHT);
  });

  it("LICENSE body is the canonical MIT text", () => {
    const text = readFileSync("LICENSE", "utf8");
    const at = text.indexOf(COPYRIGHT);
    expect(at).toBeGreaterThan(-1);
    expect(collapse(text.slice(at + COPYRIGHT.length))).toBe(MIT_BODY);
  });
});
