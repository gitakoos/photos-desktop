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

// Source text split into coloured tokens for viewing only. The result is data: the window draws
// each token as a text node, so nothing in the file is ever read as markup. Every pattern either
// always matches once it starts or stops at a character it cannot contain, so a hostile line costs
// linear time.

export type TokenKind =
  | "plain"
  | "keyword"
  | "string"
  | "number"
  | "comment"
  | "punct"
  | "tag"
  | "attr"
  | "literal"
  | "meta"
  | "variable"
  | "inserted"
  | "deleted"
  | "heading";

export type HighlightToken = { text: string; kind: TokenKind };

export type HighlightLang =
  | "json"
  | "xml"
  | "html"
  | "css"
  | "js"
  | "ts"
  | "python"
  | "rust"
  | "go"
  | "java"
  | "kotlin"
  | "c"
  | "cpp"
  | "csharp"
  | "shell"
  | "powershell"
  | "batch"
  | "sql"
  | "yaml"
  | "toml"
  | "ini"
  | "diff"
  | "markdown";

export const HIGHLIGHT_MAX_CHARS = 512 * 1024;
export const HIGHLIGHT_MAX_LINES = 20_000;

const EXTENSIONS: Record<string, HighlightLang> = {
  json: "json", jsonc: "json", json5: "json", geojson: "json", webmanifest: "json",
  xml: "xml", svg: "xml", xsl: "xml", xslt: "xml", xsd: "xml", plist: "xml", csproj: "xml", gpx: "xml", kml: "xml", rss: "xml", atom: "xml",
  html: "html", htm: "html", xhtml: "html",
  css: "css", scss: "css", less: "css",
  js: "js", mjs: "js", cjs: "js", jsx: "js",
  ts: "ts", tsx: "ts", mts: "ts", cts: "ts",
  py: "python", pyw: "python", pyi: "python",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin", kts: "kotlin",
  c: "c", h: "c",
  cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", hxx: "cpp",
  cs: "csharp",
  sh: "shell", bash: "shell", zsh: "shell",
  ps1: "powershell", psm1: "powershell", psd1: "powershell",
  bat: "batch", cmd: "batch",
  sql: "sql",
  yml: "yaml", yaml: "yaml",
  toml: "toml",
  ini: "ini", cfg: "ini", conf: "ini", properties: "ini", env: "ini",
  diff: "diff", patch: "diff",
  md: "markdown", markdown: "markdown",
};

const FENCE_NAMES: Record<string, HighlightLang> = {
  javascript: "js", typescript: "ts", python: "python", rust: "rust", golang: "go", kotlin: "kotlin",
  "c++": "cpp", csharp: "csharp", "c#": "csharp", shell: "shell", console: "shell", powershell: "powershell",
  pwsh: "powershell", batch: "batch", yaml: "yaml", markdown: "markdown",
};

/** The language a file's name says, or null when it is not one this reader colours. */
export function langOfName(name: string): HighlightLang | null {
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return null;
  return EXTENSIONS[name.slice(dot + 1).toLowerCase()] ?? null;
}

/** The language a code fence names, by its own name or an extension. */
export function fenceLang(info: string): HighlightLang | null {
  const name = info.toLowerCase();
  return FENCE_NAMES[name] ?? EXTENSIONS[name] ?? null;
}

class Lines {
  readonly lines: HighlightToken[][] = [[]];

  push(text: string, kind: TokenKind): void {
    let from = 0;
    for (let nl = text.indexOf("\n"); nl >= 0; nl = text.indexOf("\n", from)) {
      this.add(text.slice(from, nl), kind);
      this.newline();
      from = nl + 1;
    }
    this.add(from ? text.slice(from) : text, kind);
  }

  newline(): void {
    this.lines.push([]);
  }

  private add(text: string, kind: TokenKind): void {
    if (!text) return;
    const line = this.lines[this.lines.length - 1];
    const last = line[line.length - 1];
    if (last && last.kind === kind) last.text += text;
    else line.push({ text, kind });
  }
}

type RuleKind = TokenKind | "ident";
type Rule = { kind: RuleKind; re: RegExp; lineStart?: boolean; keepLineStart?: boolean };
type Grammar = {
  rules: Rule[];
  keywords?: string[];
  literals?: string[];
  caseless?: boolean;
  onToken?: (kind: TokenKind, text: string, state: { depth: number }) => TokenKind;
};
type Compiled = {
  first: RegExp;
  firstRules: Rule[];
  rest: RegExp;
  restRules: Rule[];
  keywords: Set<string>;
  literals: Set<string>;
  grammar: Grammar;
};

const rule = (kind: RuleKind, re: RegExp, extra: Partial<Rule> = {}): Rule => ({ kind, re, ...extra });

const WS = rule("plain", /[ \t\f\v]+/, { keepLineStart: true });
const LINE_COMMENT = rule("comment", /\/\/[^\n]*/);
const BLOCK_COMMENT = rule("comment", /\/\*[\s\S]*?(?:\*\/|$)/);
const HASH_COMMENT = rule("comment", /#[^\n]*/);
const SPACED_HASH_COMMENT = rule("comment", /(?<![^\s])#[^\n]*/);
const DQ = rule("string", /"(?:[^"\\\n]|\\[\s\S])*"?/);
const SQ = rule("string", /'(?:[^'\\\n]|\\[\s\S])*'?/);
const CHAR = rule("string", /'(?:\\[^\n][^'\n]{0,9}|[^'\\\n])'/);
const TRIPLE_DQ = rule("string", /"""[\s\S]*?(?:"""|$)/);
const NUMBER = rule("number", /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.\d[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?)[a-zA-Z]*/);
const IDENT = rule("ident", /[A-Za-z_$\u00C0-\uFFFF][\w$\u00C0-\uFFFF]*/);
const WORD = rule("ident", /[A-Za-z_\u00C0-\uFFFF][\w\u00C0-\uFFFF]*/);
const PUNCT = rule("punct", /[{}()[\];,.:?<>=!+\-*/%&|^~@#\\]/);
const ANNOTATION = rule("meta", /@[A-Za-z_][\w.]*/);

const words = (text: string): string[] => text.split(" ");

const JS_KEYWORDS =
  "break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new return super switch this throw try typeof var void while with yield async await of static get set from as";
const JS_LITERALS = words("true false null undefined NaN Infinity");

const C_KEYWORDS =
  "auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while _Bool bool";

const GRAMMARS: Record<Exclude<HighlightLang, "xml" | "html" | "markdown">, Grammar> = {
  json: {
    rules: [WS, LINE_COMMENT, BLOCK_COMMENT, rule("attr", /"(?:[^"\\\n]|\\.)*"(?=[ \t]*:)/), DQ, rule("number", /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/), WORD, PUNCT],
    literals: words("true false null"),
  },
  css: {
    rules: [
      WS,
      BLOCK_COMMENT,
      DQ,
      SQ,
      rule("keyword", /@[\w-]+/),
      rule("keyword", /!\s*important/),
      rule("variable", /\$[\w-]+/),
      rule("number", /#[\w-]+/),
      rule("number", /-?(?:\d+\.?\d*|\.\d+)(?:%|[A-Za-z]+)?/),
      rule("tag", /\.-?[A-Za-z_][\w-]*/),
      rule("attr", /-*[A-Za-z_][\w-]*(?=[ \t]*:)/),
      rule("ident", /-*[A-Za-z_][\w-]*/),
      PUNCT,
    ],
    onToken: (kind, text, state) => {
      if (kind === "punct") {
        if (text === "{") state.depth++;
        else if (text === "}" && state.depth > 0) state.depth--;
        return kind;
      }
      if (state.depth === 0 && (kind === "attr" || kind === "plain" || kind === "number")) return "tag";
      return kind;
    },
  },
  js: {
    rules: [WS, LINE_COMMENT, BLOCK_COMMENT, rule("string", /`(?:[^`\\]|\\[\s\S])*`?/), DQ, SQ, NUMBER, IDENT, PUNCT],
    keywords: words(JS_KEYWORDS),
    literals: JS_LITERALS,
  },
  ts: {
    rules: [WS, LINE_COMMENT, BLOCK_COMMENT, rule("string", /`(?:[^`\\]|\\[\s\S])*`?/), DQ, SQ, NUMBER, ANNOTATION, IDENT, PUNCT],
    keywords: words(
      `${JS_KEYWORDS} interface type enum implements private protected public readonly abstract declare namespace module keyof infer is satisfies override any unknown never string number boolean symbol bigint object`,
    ),
    literals: JS_LITERALS,
  },
  python: {
    rules: [
      WS,
      HASH_COMMENT,
      rule("string", /[rRbBfFuU]{0,2}(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:[^"\\\n]|\\[\s\S])*"?|'(?:[^'\\\n]|\\[\s\S])*'?)/),
      NUMBER,
      rule("meta", /@[A-Za-z_][\w.]*/, { lineStart: true }),
      WORD,
      PUNCT,
    ],
    keywords: words(
      "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case",
    ),
    literals: words("True False None"),
  },
  rust: {
    rules: [
      WS,
      LINE_COMMENT,
      BLOCK_COMMENT,
      rule("meta", /#!?\[[^\][\n]*\]?/),
      rule("string", /b?r#*"[\s\S]*?(?:"#*|$)/),
      rule("string", /b?"(?:[^"\\]|\\[\s\S])*"?/),
      rule("string", /b?'(?:\\[^\n][^'\n]{0,9}|[^'\\\n])'/),
      rule("meta", /'[A-Za-z_]\w*/),
      NUMBER,
      rule("meta", /[A-Za-z_]\w*!(?!=)/),
      WORD,
      PUNCT,
    ],
    keywords: words(
      "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while",
    ),
    literals: words("true false"),
  },
  go: {
    rules: [WS, LINE_COMMENT, BLOCK_COMMENT, rule("string", /`[^`]*`?/), DQ, CHAR, NUMBER, WORD, PUNCT],
    keywords: words(
      "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var",
    ),
    literals: words("true false nil iota"),
  },
  java: {
    rules: [WS, LINE_COMMENT, BLOCK_COMMENT, TRIPLE_DQ, DQ, CHAR, ANNOTATION, NUMBER, WORD, PUNCT],
    keywords: words(
      "abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record yield sealed permits",
    ),
    literals: words("true false null"),
  },
  kotlin: {
    rules: [WS, LINE_COMMENT, BLOCK_COMMENT, TRIPLE_DQ, DQ, CHAR, ANNOTATION, NUMBER, WORD, PUNCT],
    keywords: words(
      "as break class continue do else for fun if in interface is object package return super this throw try typealias typeof val var when while by catch constructor finally get import init set where actual abstract annotation companion const crossinline data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec vararg",
    ),
    literals: words("true false null"),
  },
  c: {
    rules: [
      WS,
      LINE_COMMENT,
      BLOCK_COMMENT,
      rule("meta", /#[ \t]*include[ \t]*(?:<[^>\n]*>|"[^"\n]*")?/, { lineStart: true }),
      rule("meta", /#[ \t]*[A-Za-z]+/, { lineStart: true }),
      DQ,
      CHAR,
      NUMBER,
      WORD,
      PUNCT,
    ],
    keywords: words(C_KEYWORDS),
    literals: words("true false NULL"),
  },
  cpp: {
    rules: [
      WS,
      LINE_COMMENT,
      BLOCK_COMMENT,
      rule("meta", /#[ \t]*include[ \t]*(?:<[^>\n]*>|"[^"\n]*")?/, { lineStart: true }),
      rule("meta", /#[ \t]*[A-Za-z]+/, { lineStart: true }),
      DQ,
      CHAR,
      NUMBER,
      WORD,
      PUNCT,
    ],
    keywords: words(
      `${C_KEYWORDS} alignas alignof asm catch class constexpr const_cast decltype delete dynamic_cast explicit export friend mutable namespace new noexcept operator private protected public reinterpret_cast static_assert static_cast template this thread_local throw try typeid typename using virtual wchar_t override final concept requires co_await co_return co_yield consteval constinit char8_t char16_t char32_t`,
    ),
    literals: words("true false NULL nullptr"),
  },
  csharp: {
    rules: [
      WS,
      LINE_COMMENT,
      BLOCK_COMMENT,
      rule("meta", /#[ \t]*[A-Za-z]+/, { lineStart: true }),
      rule("string", /\$?@"(?:[^"]|"")*"?/),
      rule("string", /\$?"(?:[^"\\\n]|\\[\s\S])*"?/),
      CHAR,
      NUMBER,
      WORD,
      PUNCT,
    ],
    keywords: words(
      "abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw try typeof uint ulong unchecked unsafe ushort using virtual void volatile while var async await dynamic get set init record yield nameof when where",
    ),
    literals: words("true false null"),
  },
  shell: {
    rules: [
      WS,
      rule("variable", /\$\{[^}\n]*\}?|\$[A-Za-z_]\w*|\$[0-9#@?$!*-]/),
      SPACED_HASH_COMMENT,
      rule("string", /"(?:[^"\\]|\\[\s\S])*"?/),
      rule("string", /'[^']*'?/),
      rule("attr", /(?<![^\s])--?[A-Za-z][\w-]*/),
      rule("number", /\d+(?:\.\d+)?/),
      WORD,
      PUNCT,
    ],
    keywords: words(
      "if then else elif fi case esac for while until do done in function select time return exit break continue local export readonly declare unset shift source alias echo set trap eval exec cd test",
    ),
    literals: words("true false"),
  },
  powershell: {
    rules: [
      WS,
      rule("comment", /<#[\s\S]*?(?:#>|$)/),
      HASH_COMMENT,
      rule("variable", /\$(?:\{[^}\n]*\}?|[A-Za-z_][\w:]*|[$?^_])/),
      rule("string", /@"[\s\S]*?(?:\n"@|$)/),
      rule("string", /@'[\s\S]*?(?:\n'@|$)/),
      rule("string", /"(?:[^"`]|`[\s\S]|"")*"?/),
      rule("string", /'(?:[^']|'')*'?/),
      rule("attr", /(?<![^\s(])-[A-Za-z]\w*/),
      rule("meta", /\[[A-Za-z_][\w.]*(?:\[\])?\]/),
      rule("number", /\d+(?:\.\d+)?(?:[kKmMgGtT][bB])?/),
      rule("meta", /[A-Za-z]+-[A-Za-z]\w*/),
      WORD,
      PUNCT,
    ],
    keywords: words(
      "begin break catch class continue data define do dynamicparam else elseif end enum exit filter finally for foreach from function hidden if in param process return static switch throw trap try until using var while workflow",
    ),
    caseless: true,
  },
  batch: {
    rules: [
      WS,
      rule("comment", /@?(?:rem\b|::)[^\n]*/, { lineStart: true }),
      rule("meta", /:[A-Za-z_][^\s]*/, { lineStart: true }),
      rule("variable", /%%~?[A-Za-z]|%~[A-Za-z]*\d|%[^%\s]+%|![^!\s]+!|%\d|%\*/),
      rule("string", /"[^"\n]*"?/),
      rule("number", /\d+/),
      WORD,
      PUNCT,
    ],
    keywords: words(
      "echo set if else for in do goto call exit not exist defined errorlevel setlocal endlocal shift pause cls cd pushd popd start title choice equ neq lss leq gtr geq off on nul",
    ),
    caseless: true,
  },
  sql: {
    rules: [
      WS,
      rule("comment", /--[^\n]*/),
      BLOCK_COMMENT,
      rule("string", /'(?:[^']|'')*'?/),
      rule("attr", /"(?:[^"]|"")*"?/),
      rule("attr", /`[^`\n]*`?/),
      rule("attr", /\[[^\][\n]*\]/),
      NUMBER,
      rule("variable", /[@:$][A-Za-z_]\w*/),
      WORD,
      PUNCT,
    ],
    keywords: words(
      "select from where and or not insert into values update set delete create table view index drop alter add column primary key foreign references unique check default constraint join inner left right full outer cross on as distinct group by order having limit offset union all except intersect case when then else end exists in between like ilike is begin commit rollback transaction with recursive returning trigger procedure function returns declare if while for each row database schema grant revoke cascade asc desc integer int bigint smallint text varchar char boolean real double precision numeric decimal date time timestamp blob autoincrement pragma vacuum replace conflict ignore do nothing using natural over partition window collate escape glob regexp cast",
    ),
    literals: words("null true false"),
    caseless: true,
  },
  yaml: {
    rules: [
      WS,
      SPACED_HASH_COMMENT,
      rule("meta", /(?:---|\.\.\.)(?=[ \t]*(?:\n|$))/, { lineStart: true }),
      rule("punct", /-(?=[ \t]|\n|$)/, { keepLineStart: true }),
      rule("attr", /(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\n]|'')*'|[^\s#:"'{}[\],&*!|>%@`-][^\n:#]*)(?=:(?:[ \t]|\n|$))/, { lineStart: true }),
      rule("variable", /[&*][\w-]+/),
      rule("meta", /![\w!/.-]*/),
      DQ,
      rule("string", /'(?:[^'\n]|'')*'?/),
      rule("number", /[-+]?(?:\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?|\.inf|\.nan)(?![\w.-])/),
      rule("ident", /[A-Za-z_][\w.-]*/),
      rule("literal", /~/),
      PUNCT,
    ],
    literals: words("true false null yes no on off True False Null Yes No On Off TRUE FALSE NULL"),
  },
  toml: {
    rules: [
      WS,
      HASH_COMMENT,
      rule("tag", /\[\[?[^\]\n]*\]?\]?/, { lineStart: true }),
      rule("attr", /(?:[A-Za-z0-9_.-]+|"(?:[^"\\\n]|\\.)*"|'[^'\n]*')(?=[ \t]*=)/, { lineStart: true }),
      TRIPLE_DQ,
      rule("string", /'''[\s\S]*?(?:'''|$)/),
      DQ,
      rule("string", /'[^'\n]*'?/),
      rule("number", /\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:\d{2})?)?/),
      rule("number", /[+-]?(?:0x[\da-fA-F_]+|0o[0-7_]+|0b[01_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?|inf|nan)/),
      WORD,
      PUNCT,
    ],
    literals: words("true false"),
  },
  ini: {
    rules: [
      WS,
      rule("comment", /[;#!][^\n]*/, { lineStart: true }),
      rule("tag", /\[[^\]\n]*\]?/, { lineStart: true }),
      rule("attr", /[^\s=:;#[](?:[^=:\n]*[^\s=:])?(?=[ \t]*[=:])/, { lineStart: true }),
      rule("string", /"[^"\n]*"?/),
      rule("string", /'[^'\n]*'?/),
      rule("variable", /\$\{[^}\n]*\}?|%[A-Za-z_]\w*%/),
      rule("number", /-?\d+(?:\.\d+)?(?![\w.])/),
      WORD,
      PUNCT,
    ],
    literals: words("true false yes no on off null"),
    caseless: true,
  },
  diff: {
    rules: [
      rule("meta", /(?:diff |index |\+\+\+ |--- |new file|deleted file|similarity|rename |old mode|new mode)[^\n]*/, { lineStart: true }),
      rule("heading", /@@[^\n]*/, { lineStart: true }),
      rule("inserted", /\+[^\n]*/, { lineStart: true }),
      rule("deleted", /-[^\n]*/, { lineStart: true }),
      rule("comment", /\\[^\n]*/, { lineStart: true }),
      rule("plain", /[^\n]+/),
    ],
  },
};

const MARKDOWN: Grammar = {
  rules: [
    WS,
    rule("heading", /#{1,6}(?=[ \t]|\n|$)[^\n]*/, { lineStart: true }),
    rule("comment", />[^\n]*/, { lineStart: true }),
    rule("punct", /(?:[-*+]|\d{1,9}[.)])(?=[ \t])/, { lineStart: true }),
    rule("meta", /(?:[-*_][ \t]*){3,}(?=\n|$)/, { lineStart: true }),
    rule("string", /`[^`\n]+`/),
    rule("attr", /!?\[[^\][\n]*\](?:\([^()\n]*\))?/),
    rule("keyword", /\*\*[^*\n]+\*\*|__[^_\n]+__/),
    rule("plain", /[^\s`[!*_#>\-+\d]+/),
  ],
};

const MARKUP_TEXT: Grammar = {
  rules: [rule("literal", /&(?:#\d{1,8}|#[xX][\da-fA-F]{1,8}|[A-Za-z][\w]{0,31});/), rule("plain", /[^&\n]+/)],
};

const compiled = new Map<Grammar, Compiled>();

function compile(grammar: Grammar): Compiled {
  const cached = compiled.get(grammar);
  if (cached) return cached;
  const flags = grammar.caseless ? "yi" : "y";
  const join = (rules: Rule[]) => new RegExp(rules.map((r) => `(${r.re.source})`).join("|"), flags);
  const restRules = grammar.rules.filter((r) => !r.lineStart);
  const fold = (list: string[] | undefined) => new Set((list ?? []).map((w) => (grammar.caseless ? w.toLowerCase() : w)));
  const out: Compiled = {
    first: join(grammar.rules),
    firstRules: grammar.rules,
    rest: join(restRules),
    restRules,
    keywords: fold(grammar.keywords),
    literals: fold(grammar.literals),
    grammar,
  };
  compiled.set(grammar, out);
  return out;
}

function scan(text: string, grammar: Grammar, out: Lines): void {
  const g = compile(grammar);
  const state = { depth: 0 };
  let pos = 0;
  let lineStart = true;
  while (pos < text.length) {
    if (text.charCodeAt(pos) === 10) {
      out.newline();
      pos++;
      lineStart = true;
      continue;
    }
    const re = lineStart ? g.first : g.rest;
    re.lastIndex = pos;
    const m = re.exec(text);
    if (!m || !m[0]) {
      out.push(text[pos], "plain");
      pos++;
      lineStart = false;
      continue;
    }
    let group = 1;
    while (m[group] === undefined) group++;
    const matched = (lineStart ? g.firstRules : g.restRules)[group - 1];
    let kind: TokenKind;
    if (matched.kind === "ident") {
      const word = g.grammar.caseless ? m[0].toLowerCase() : m[0];
      kind = g.keywords.has(word) ? "keyword" : g.literals.has(word) ? "literal" : "plain";
    } else kind = matched.kind;
    if (grammar.onToken) kind = grammar.onToken(kind, m[0], state);
    out.push(m[0], kind);
    pos += m[0].length;
    if (!matched.keepLineStart) lineStart = false;
  }
}

const TAG_NAME = /[A-Za-z_:][\w:.-]*/y;
const ATTR_STEP = /([ \t\r\n\f]+)|(\/?>)|([^\s=>/"'<]+)|(=)|("[^"]*"?|'[^']*'?)|(<)/y;

function markup(text: string, html: boolean, out: Lines): void {
  let pos = 0;
  const n = text.length;
  const until = (from: number, close: string): number => {
    const at = text.indexOf(close, from);
    return at < 0 ? n : at + close.length;
  };
  while (pos < n) {
    const lt = text.indexOf("<", pos);
    const stop = lt < 0 ? n : lt;
    if (stop > pos) scan(text.slice(pos, stop), MARKUP_TEXT, out);
    if (lt < 0) return;
    pos = lt;
    if (text.startsWith("<!--", pos)) {
      const end = until(pos + 4, "-->");
      out.push(text.slice(pos, end), "comment");
      pos = end;
      continue;
    }
    if (text.startsWith("<![CDATA[", pos)) {
      const end = until(pos + 9, "]]>");
      out.push(text.slice(pos, end), "string");
      pos = end;
      continue;
    }
    if (text.startsWith("<!", pos) || text.startsWith("<?", pos)) {
      const end = until(pos + 2, ">");
      out.push(text.slice(pos, end), "meta");
      pos = end;
      continue;
    }
    const closing = text.charCodeAt(pos + 1) === 47;
    TAG_NAME.lastIndex = pos + (closing ? 2 : 1);
    const name = TAG_NAME.exec(text);
    if (!name) {
      out.push("<", "plain");
      pos++;
      continue;
    }
    out.push(closing ? "</" : "<", "punct");
    out.push(name[0], "tag");
    pos = TAG_NAME.lastIndex;
    let ended = "";
    while (pos < n) {
      ATTR_STEP.lastIndex = pos;
      const m = ATTR_STEP.exec(text);
      if (!m) {
        out.push(text[pos], "plain");
        pos++;
        continue;
      }
      if (m[6]) break;
      pos = ATTR_STEP.lastIndex;
      if (m[1]) out.push(m[1], "plain");
      else if (m[2]) {
        out.push(m[2], "punct");
        ended = m[2];
        break;
      } else if (m[3]) out.push(m[3], "attr");
      else if (m[4]) out.push(m[4], "punct");
      else out.push(m[5], "string");
    }
    const inner = name[0].toLowerCase();
    if (html && !closing && ended === ">" && (inner === "script" || inner === "style")) {
      const close = new RegExp(`</${inner}`, "gi");
      close.lastIndex = pos;
      const found = close.exec(text);
      const end = found ? found.index : n;
      scan(text.slice(pos, end), inner === "script" ? GRAMMARS.js : GRAMMARS.css, out);
      pos = end;
    }
  }
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*([\w+#.-]*)/;

function markdown(text: string, out: Lines): void {
  const lines = text.split("\n");
  let first = true;
  const emit = (segment: string, grammar: Grammar) => {
    if (!first) out.newline();
    first = false;
    scan(segment, grammar, out);
  };
  let from = 0;
  let i = 0;
  while (i < lines.length) {
    const open = FENCE_OPEN.exec(lines[i]);
    if (!open || (open[1][0] === "`" && lines[i].indexOf("`", lines[i].indexOf(open[1]) + open[1].length) >= 0)) {
      i++;
      continue;
    }
    if (i > from) emit(lines.slice(from, i).join("\n"), MARKDOWN);
    if (!first) out.newline();
    first = false;
    out.push(lines[i], "meta");
    const fence = open[1];
    let end = i + 1;
    while (end < lines.length && !new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`).test(lines[end])) end++;
    if (end > i + 1) {
      const body = lines.slice(i + 1, end).join("\n");
      const lang = fenceLang(open[2]);
      const inner = lang ? highlight(body, lang) : plainLines(body);
      for (const line of inner) {
        out.newline();
        for (const token of line) out.push(token.text, token.kind);
      }
    }
    if (end < lines.length) {
      out.newline();
      out.push(lines[end], "meta");
    }
    i = end + 1;
    from = i;
  }
  if (from < lines.length) emit(lines.slice(from).join("\n"), MARKDOWN);
}

function plainLines(text: string): HighlightToken[][] {
  return text.split("\n").map((line) => (line ? [{ text: line, kind: "plain" as const }] : []));
}

function tooBig(text: string): boolean {
  if (text.length > HIGHLIGHT_MAX_CHARS) return true;
  let lines = 1;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) if (++lines > HIGHLIGHT_MAX_LINES) return true;
  return false;
}

/** The text as lines of tokens; plain lines when the language is unknown or the text is over the caps. */
export function highlight(text: string, lang: string): HighlightToken[][] {
  const source = text.indexOf("\r") >= 0 ? text.replace(/\r\n?/g, "\n") : text;
  const known = lang === "xml" || lang === "html" || lang === "markdown" || Object.prototype.hasOwnProperty.call(GRAMMARS, lang);
  if (!known || tooBig(source)) return plainLines(source);
  const out = new Lines();
  if (lang === "xml" || lang === "html") markup(source, lang === "html", out);
  else if (lang === "markdown") markdown(source, out);
  else scan(source, GRAMMARS[lang as keyof typeof GRAMMARS], out);
  return out.lines;
}
