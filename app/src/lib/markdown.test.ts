/*
 * Photos for Proton
 * Copyright (C) 2026 Akoos <https://akoos.eu>
 *
 * Source:  https://github.com/gitakoos/photos-desktop
 * Website: https://www.photosforproton.eu
 *
 * This file is part of Photos for Proton.
 *
 * Photos for Proton is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3 as
 * published by the Free Software Foundation.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { describe, expect, it } from "vitest";
import { MARKDOWN_MAX, isMailLink, markdownDrawable, markdownHtml, webLink } from "./markdown";

describe("a Markdown file shown in the viewer", () => {
  it("renders headings, emphasis and lists", () => {
    expect(markdownHtml("# Title\n\nSome *words*.\n\n- one\n- two\n")).toBe(
      "<h1>Title</h1>\n<p>Some <em>words</em>.</p>\n<ul>\n<li>one</li>\n<li>two</li>\n</ul>\n",
    );
  });

  it("shows a script tag written in the file as text", () => {
    const html = markdownHtml("Hi\n\n<script>alert(1)</script>\n");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("shows an inline tag with an onerror handler as text", () => {
    const html = markdownHtml('Look <img src=x onerror="alert(1)"> here');
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("drops a javascript: link and keeps its words", () => {
    const html = markdownHtml("[click](javascript:alert(1))");
    expect(html).toBe("<p><span>click</span></p>\n");
  });

  it("gives a web link its address in data-link and no href", () => {
    expect(markdownHtml("[site](https://example.com/a?b=1)")).toBe(
      '<p><a data-link="https://example.com/a?b=1" title="https://example.com/a?b=1">site</a></p>\n',
    );
  });

  it("shows a picture as its description and loads nothing", () => {
    expect(markdownHtml("![a cat](https://example.com/cat.png)")).toBe('<p><span class="md-img">a cat</span></p>\n');
  });

  it("keeps code as text", () => {
    expect(markdownHtml("`<b>`")).toBe("<p><code>&lt;b&gt;</code></p>\n");
  });
});

describe("which link addresses may open in the browser", () => {
  it("takes http and https", () => {
    expect(webLink("https://example.com")).toBe("https://example.com/");
    expect(webLink("http://example.com/x y")).toBe("http://example.com/x%20y");
  });

  it("refuses any other scheme, a relative address and a user name", () => {
    expect(webLink("javascript:alert(1)")).toBeNull();
    expect(webLink("file:///C:/x")).toBeNull();
    expect(webLink("other.md")).toBeNull();
    expect(webLink("https://user:pw@example.com")).toBeNull();
  });
});

describe("a bare mail address in a Markdown file", () => {
  it("opens a strict mailto address", () => {
    expect(webLink("mailto:jane.doe+x@mail.example.com")).toBe("mailto:jane.doe+x@mail.example.com");
    expect(markdownHtml("[mail](mailto:a@b.co)")).toBe('<p><a data-link="mailto:a@b.co" title="mailto:a@b.co">mail</a></p>\n');
  });

  it("keeps a mailto with anything more than the address as text", () => {
    expect(webLink("mailto:a@b.co?subject=hi")).toBeNull();
    expect(webLink("mailto:a@b.co,c@d.co")).toBeNull();
    expect(webLink("MAILTO:a@b.co")).toBeNull();
    expect(webLink("mailto:a%40x@b.co")).toBeNull();
  });

  it("refuses addresses the host refuses", () => {
    expect(isMailLink("mailto:@b.co")).toBe(false);
    expect(isMailLink("mailto:a@localhost")).toBe(false);
    expect(isMailLink("mailto:.a@b.co")).toBe(false);
    expect(isMailLink("mailto:a..b@b.co")).toBe(false);
    expect(isMailLink("mailto:a@-b.co")).toBe(false);
    expect(isMailLink("mailto:a@b..co")).toBe(false);
    expect(isMailLink(`mailto:${"a".repeat(65)}@b.co`)).toBe(false);
  });
});

/** How long `work` takes, in milliseconds. */
function timed(work: () => unknown): number {
  const start = performance.now();
  work();
  return performance.now() - start;
}

describe("a hostile Markdown file", () => {
  it("shows 5000 nested quotes as plain text, fast and without throwing", () => {
    let html = "";
    const ms = timed(() => (html = markdownHtml("> ".repeat(5000))));

    expect(html.startsWith("<pre>")).toBe(true);
    expect(ms).toBeLessThan(1000);
  });

  it("shows a long run of emphasis markers as plain text, fast", () => {
    let html = "";
    const ms = timed(() => (html = markdownHtml("_a".repeat(100_000))));

    expect(html.startsWith("<pre>")).toBe(true);
    expect(ms).toBeLessThan(1000);
  });

  it("draws a file of many short paragraphs of markers within the time budget", () => {
    const ms = timed(() => markdownHtml(Array.from({ length: 120 }, () => "*a".repeat(900)).join("\n\n")));

    expect(ms).toBeLessThan(1000);
  });

  it("shows a file over the size cap as escaped plain text", () => {
    const html = markdownHtml(`<script>x</script>${"a".repeat(MARKDOWN_MAX)}`);

    expect(html.startsWith("<pre>&lt;script&gt;")).toBe(true);
  });

  it("shows a deeply nested list as plain text", () => {
    expect(markdownDrawable(Array.from({ length: 150 }, (_, i) => `${"  ".repeat(i)}- x`).join("\n"))).toBe(false);
  });

  it("still draws ordinary Markdown, tables and long lists included", () => {
    expect(markdownDrawable("# T\n\n| a | b |\n|-|-|\n" + "| **x** | _y_ |\n".repeat(2000))).toBe(true);
    expect(markdownDrawable("- **x** _y_\n".repeat(2000))).toBe(true);
  });
});
