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
import {
  FIELD,
  alternatives,
  dateAtEnd,
  describedText,
  dropTrailingWords,
  foldText,
  hasQuote,
  isExact,
  matchesAlternatives,
  matchesNamePills,
  metaText,
  monthNames,
  nameOfMetaText,
  nameTermAtEnd,
  pillText,
  quotedPhrases,
  restAfterPill,
  resultsTitle,
  stripped,
  withoutNameTerms,
} from "./searchQuery";
import { termAtEnd, wordForms } from "./searchTerms";
import { cs } from "./locales/cs";
import { de } from "./locales/de";
import { en } from "./locales/en";
import { es } from "./locales/es";
import { fr } from "./locales/fr";
import { hu } from "./locales/hu";
import { it as itLocale } from "./locales/it";
import { nl } from "./locales/nl";
import { pl } from "./locales/pl";
import { sk } from "./locales/sk";
import { sl } from "./locales/sl";

/** The names a query finds among `names`, each name its own photo's text. */
const search = (names: string[], q: string) =>
  names.filter((n) => matchesAlternatives(alternatives(q), [metaText(n, "image/jpeg")]));

describe("quote marks", () => {
  it("are straight, curly, low and angle marks, never an apostrophe", () => {
    for (const q of ['"a', "“a", "a”", "„a", "«a", "a»"]) expect(hasQuote(q)).toBe(true);
    expect(hasQuote("l'annee ’s beach, sunset")).toBe(false);
  });

  it("are all that stripping removes", () => {
    expect(stripped("“Anna's trip”")).toBe("Anna's trip");
  });
});

describe("the results title", () => {
  const locales = { cs, de, en, es, fr, hu, it: itLocale, nl, pl, sk, sl };
  const count = (text: string, marks: string) => [...text].filter((c) => marks.includes(c)).length;

  for (const [lang, strings] of Object.entries(locales)) {
    const quoted = (q: string) => strings["search.resultsTitle"].replace("{query}", q);
    const wrapMarks = strings["search.resultsTitle"].replace("{query}", "").trim();

    it(`shows a query's own quote marks once and no other pair in ${lang}`, () => {
      for (const q of ['"my trip" June', '"sky"', "“Anna's trip” 2024", "„x“"]) {
        const title = resultsTitle(q, quoted);
        expect(title).toBe(q);
        expect(count(title, '"“”„«»‘’‚‹›')).toBe(count(q, '"“”„«»‘’‚‹›'));
      }
    });

    it(`puts an unquoted query in the language's marks in ${lang}`, () => {
      expect(wrapMarks.length).toBeGreaterThan(0);
      expect(resultsTitle("beach June", quoted)).toBe(quoted("beach June"));
      expect(resultsTitle("l'annee", quoted)).toBe(quoted("l'annee"));
    });
  }
});

describe("the query's alternatives", () => {
  const word = (text: string) => ({ text, quoted: false });
  const phrase = (text: string) => ({ text, quoted: true });

  it("split on commas, then spaces, without quotes", () => {
    expect(alternatives("Beach  June, , Sunset ")).toEqual([[word("beach"), word("june")], [word("sunset")]]);
  });

  it("keep a quoted span as one folded term, commas and spaces in it", () => {
    expect(alternatives("“New York, NY” june, Café")).toEqual([[phrase("new york, ny"), word("june")], [word("cafe")]]);
    expect(alternatives('beach "Summer party')).toEqual([[word("beach"), phrase("summer party")]]);
    expect(alternatives('"" , « »')).toEqual([]);
  });

  it("mark a word in quotes as quoted, and only that one", () => {
    expect(alternatives('"Tofu" salad')).toEqual([[phrase("tofu"), word("salad")]]);
  });

  it("name each quoted phrase once", () => {
    expect(quotedPhrases(alternatives('"tofu" beach, "tofu" "soy sauce"'))).toEqual(["tofu", "soy sauce"]);
    expect(quotedPhrases(alternatives("tofu beach"))).toEqual([]);
  });
});

describe("a quoted term and the words in a photo", () => {
  const fields = [metaText("IMG_0001.jpg", "image/jpeg")];
  const holds = (words: string) => ({ inText: (p: string) => words.includes(p) });

  it("finds a photo whose words hold the quoted text", () => {
    expect(matchesAlternatives(alternatives('"tofu"'), fields, holds("organic tofu"))).toBe(true);
  });

  it("does not look in the words for a term typed without quotes", () => {
    expect(matchesAlternatives(alternatives("tofu"), fields, holds("organic tofu"))).toBe(false);
  });

  it("keeps finding a quoted term in the photo's name", () => {
    expect(matchesAlternatives(alternatives('"img_0001"'), fields, holds(""))).toBe(true);
  });

  it("needs every term of an alternative, a quoted one in the words and a word in the name", () => {
    expect(matchesAlternatives(alternatives('"tofu" img'), fields, holds("tofu"))).toBe(true);
    expect(matchesAlternatives(alternatives('"tofu" beach'), fields, holds("tofu"))).toBe(false);
    expect(matchesAlternatives(alternatives('"miso", "tofu"'), fields, holds("tofu"))).toBe(true);
  });

  it("reaches the year, month, kind and categories only for a quoted term", () => {
    const described = describedText(new Date(2024, 5, 3).getTime(), false, ["Selfies"], monthNames("en"));
    const quoted = { fields: [described] };
    expect(matchesAlternatives(alternatives('"2024"'), fields, quoted)).toBe(true);
    expect(matchesAlternatives(alternatives('"june"'), fields, quoted)).toBe(true);
    expect(matchesAlternatives(alternatives('"photo"'), fields, quoted)).toBe(true);
    expect(matchesAlternatives(alternatives('"selfies"'), fields, quoted)).toBe(true);
    expect(matchesAlternatives(alternatives("selfies"), fields, quoted)).toBe(false);
  });
});

describe("what a quoted term reaches besides the name", () => {
  it("lists the year, the month in the language, the kind and the categories, folded", () => {
    expect(describedText(new Date(2023, 0, 9).getTime(), true, ["Képernyőképek"], monthNames("hu"))).toBe(
      ["2023", "januar", "video", "kepernyokepek"].join(FIELD),
    );
  });
});

describe("matching", () => {
  const phrases = ["summer beach party.jpg", "beach summer.jpg", "forest.jpg"];

  it("finds a quoted phrase only as that exact text, spaces included", () => {
    expect(search(phrases, "summer beach")).toEqual(["summer beach party.jpg", "beach summer.jpg"]);
    expect(search(phrases, '"summer beach"')).toEqual(["summer beach party.jpg"]);
  });

  it("takes curly, low and angle marks like straight ones", () => {
    for (const q of ["“summer beach”", "„summer beach“", "«summer beach»"]) {
      expect(search(phrases, q)).toEqual(["summer beach party.jpg"]);
    }
  });

  it("reads a comma inside quotes as text, not a separator", () => {
    const names = ["paris, france.jpg", "paris.jpg", "france.jpg"];
    expect(search(names, "paris, france")).toHaveLength(3);
    expect(search(names, '"paris, france"')).toEqual(["paris, france.jpg"]);
  });

  it("runs an unclosed quote to the end of the query", () => {
    expect(search(phrases, '"summer beach')).toEqual(["summer beach party.jpg"]);
  });

  it("keeps the comma and space rules beside a quoted term", () => {
    expect(search(phrases, '"summer beach" party, forest')).toEqual(["summer beach party.jpg", "forest.jpg"]);
    expect(search(phrases, '"summer beach" forest')).toEqual([]);
  });

  it("folds case and accents", () => {
    expect(search(phrases, '"SUMMÉR beach"')).toEqual(["summer beach party.jpg"]);
    expect(search(["José.jpg"], "jose")).toEqual(["José.jpg"]);
  });

  it("never lets a phrase span two fields", () => {
    const fields = [metaText("x.jpg", "image/jpeg"), ["anna", "beach trip"].join(FIELD)];
    expect(matchesAlternatives(alternatives("anna beach"), fields)).toBe(true);
    expect(matchesAlternatives(alternatives('"beach trip"'), fields)).toBe(true);
    expect(matchesAlternatives(alternatives('"anna beach"'), fields)).toBe(false);
    expect(matchesAlternatives(alternatives('"jpg image"'), fields)).toBe(false);
  });

  it("takes quote marks alone as no query", () => {
    expect(search(phrases, '""')).toEqual([]);
  });

  it("finds a photo by its names alone when its file name is not known yet", () => {
    expect(matchesAlternatives(alternatives("anna"), [undefined, "anna"])).toBe(true);
    expect(matchesAlternatives(alternatives("anna"), [undefined, undefined])).toBe(false);
  });
});

describe("what a pill may read", () => {
  it("is the words after a closed quote, nothing while one is open", () => {
    expect(pillText("beach june")).toBe("beach june");
    expect(pillText('"beach june" 2023')).toBe(" 2023");
    expect(pillText('"beach june 2023')).toBe("");
    expect(pillText('"beach"june 2023')).toBe(" 2023");
  });

  it("leaves a date inside quotes as text", () => {
    expect(dateAtEnd('"june"', "en")).toBeNull();
    expect(dateAtEnd('"beach 2023', "en")).toBeNull();
    expect(dateAtEnd("beach june", "en")).toEqual({ year: null, month: 6, rest: "beach" });
  });

  it("keeps the quoted text as typed when a date after it becomes a pill", () => {
    expect(dateAtEnd('"my  trip" june', "en")).toEqual({ year: null, month: 6, rest: '"my  trip"' });
    expect(dateAtEnd('«a, b» june 2024', "en")).toEqual({ year: 2024, month: 6, rest: "«a, b»" });
  });

  it("keeps the quoted text when a category after it becomes a pill", () => {
    const terms = [{ key: "type:video", label: "Videos", forms: wordForms("Videos", "en") }];
    const q = '"summer party" videos';
    const readable = pillText(q);
    const found = termAtEnd(readable, terms)!;
    expect(found.term.key).toBe("type:video");
    expect(restAfterPill(q, readable, found.rest)).toBe('"summer party"');
    expect(termAtEnd(pillText('"videos"'), terms)).toBeNull();
  });

  it("drops words from the end only", () => {
    expect(dropTrailingWords('"a b" c d ', 1)).toBe('"a b" c');
    expect(dropTrailingWords('"a b" c d', 2)).toBe('"a b"');
  });
});

describe("a name: term", () => {
  const named = (text: string, quoted = false) => ({ text, quoted, nameOnly: true });
  const word = (text: string) => ({ text, quoted: false });
  const phrase = (text: string) => ({ text, quoted: true });

  it("is the rest of the word after the prefix, in any case", () => {
    expect(alternatives("NAME:IMG_2024")).toEqual([[named("img_2024")]]);
    expect(alternatives("Name:pfptest")).toEqual([[named("pfptest")]]);
  });

  it("takes a quoted phrase right after the prefix as one term", () => {
    expect(alternatives('name:"Two Words"')).toEqual([[named("two words", true)]]);
  });

  it("is plain quoted text inside quotes", () => {
    expect(alternatives('"name:x"')).toEqual([[phrase("name:x")]]);
  });

  it("is plain text inside a word", () => {
    expect(alternatives("rename:x")).toEqual([[word("rename:x")]]);
  });

  it("is no term with nothing after the prefix", () => {
    expect(alternatives("name:")).toEqual([]);
    expect(alternatives("beach name:")).toEqual([[word("beach")]]);
  });

  it("joins the plain words beside it", () => {
    expect(alternatives("beach name:IMG")).toEqual([[word("beach"), named("img")]]);
  });

  it("is its own alternative after a comma", () => {
    expect(alternatives("beach,name:IMG")).toEqual([[word("beach")], [named("img")]]);
  });

  it("is not looked for in the words read in a photo", () => {
    expect(quotedPhrases(alternatives('"Café" name:"Smoked Tofu"'))).toEqual(["cafe"]);
  });

  it("or a quote asks for exact text, plain words do not", () => {
    expect(isExact("beach name:IMG")).toBe(true);
    expect(isExact("beach name:")).toBe(true);
    expect(isExact('"beach"')).toBe(true);
    expect(isExact("beach rename:x")).toBe(false);
    expect(isExact("beach june")).toBe(false);
  });

  it("is left out of the text the album row matches", () => {
    expect(withoutNameTerms("name:IMG anna")).toBe("anna");
    expect(withoutNameTerms('beach name:"two words" anna')).toBe("beach anna");
    expect(withoutNameTerms("name:IMG")).toBe("");
    expect(withoutNameTerms('"name:x" anna')).toBe('"name:x" anna');
  });
});

describe("matching a name: term", () => {
  const text = metaText("Számla_2024.jpg", "image/jpeg");
  const name = nameOfMetaText(text);
  const matches = (q: string, fields: (string | undefined)[], quoted?: { inText: (p: string) => boolean }) =>
    matchesAlternatives(alternatives(q), fields, quoted, name);

  it("finds the photo whose file name holds it, case and accents folded", () => {
    expect(matches("NAME:szamla", [text])).toBe(true);
  });

  it("ignores a label holding it", () => {
    expect(matches("name:trip", [text, foldText("Trip")])).toBe(false);
  });

  it("ignores a place holding it", () => {
    expect(matches("name:budapest", [text, foldText("Budapest")])).toBe(false);
  });

  it("ignores the media type", () => {
    expect(matches("name:jpeg", [text])).toBe(false);
  });

  it("ignores the year and categories a quoted term also reaches", () => {
    const described = { fields: [describedText(Date.UTC(2023, 5, 15, 12), false, ["Screenshots"], monthNames("en"))] };
    expect(matchesAlternatives(alternatives('name:"2023"'), [text], described, name)).toBe(false);
    expect(matchesAlternatives(alternatives('name:"screenshots"'), [text], described, name)).toBe(false);
  });

  it("ignores the words read in the photo", () => {
    expect(matches('name:"tofu"', [text], { inText: (p) => "organic tofu".includes(p) })).toBe(false);
  });

  it("never finds a photo whose file name is not known yet", () => {
    expect(matchesAlternatives(alternatives("name:trip"), [undefined, foldText("trip")], undefined, undefined)).toBe(false);
  });

  it("narrows the plain words beside it", () => {
    expect(matches("2024 name:szamla", [text])).toBe(true);
    expect(matches("beach name:szamla", [text])).toBe(false);
  });

  it("leaves the other alternative free", () => {
    expect(matches("name:invoice, trip", [text, foldText("trip")])).toBe(true);
  });
});

describe("what a pill may read after a name: term", () => {
  it("is nothing when the last word is a name: term", () => {
    expect(pillText("name:2024")).toBe("");
    expect(pillText("beach name:screenshot")).toBe("");
    expect(pillText('beach name:"june 2024"')).toBe("");
    expect(pillText("beach name:")).toBe("");
  });

  it("is the words after a name: term", () => {
    expect(pillText("name:foo 2024")).toBe(" 2024");
    expect(pillText('NAME:"a b" june')).toBe(" june");
  });

  it("makes no date of a year or month in a name: term", () => {
    expect(dateAtEnd("name:2024", "en")).toBeNull();
    expect(dateAtEnd("beach name:june", "en")).toBeNull();
  });

  it("keeps the name: term as typed when a date after it becomes a pill", () => {
    expect(dateAtEnd("name:foo 2024", "en")).toEqual({ year: 2024, month: null, rest: "name:foo" });
  });

  it("makes no category of a name: term and keeps it when a category after it becomes a pill", () => {
    const terms = [{ key: "type:video", label: "Videos", forms: wordForms("Videos", "en") }];
    expect(termAtEnd(pillText("name:videos"), terms)).toBeNull();
    const q = "name:clip videos";
    const readable = pillText(q);
    const found = termAtEnd(readable, terms)!;
    expect(found.term.key).toBe("type:video");
    expect(restAfterPill(q, readable, found.rest)).toBe("name:clip");
  });
});

describe("a name: term turning into a pill", () => {
  it("is the plain term the query ends with, case kept", () => {
    expect(nameTermAtEnd("name:IMG_2024")).toEqual({ text: "IMG_2024", rest: "", spaced: false });
  });

  it("is the quoted phrase the query ends with, without its quotes", () => {
    expect(nameTermAtEnd('name:"My File"')).toEqual({ text: "My File", rest: "", spaced: false });
  });

  it("is taken at once when a space follows it", () => {
    expect(nameTermAtEnd("name:IMG_2024 ")).toEqual({ text: "IMG_2024", rest: "", spaced: true });
    expect(nameTermAtEnd('name:"my file" ')).toEqual({ text: "my file", rest: "", spaced: true });
  });

  it("leaves the text before it exactly as typed", () => {
    expect(nameTermAtEnd("beach name:IMG ")).toEqual({ text: "IMG", rest: "beach ", spaced: true });
    expect(nameTermAtEnd('"Two  Words" NAME:img')).toEqual({ text: "img", rest: '"Two  Words" ', spaced: false });
  });

  it("is none while its quote is still open", () => {
    expect(nameTermAtEnd('name:"my fi')).toBeNull();
  });

  it("is none for an empty term", () => {
    expect(nameTermAtEnd("name:")).toBeNull();
    expect(nameTermAtEnd('name:""')).toBeNull();
    expect(nameTermAtEnd('name:" "')).toBeNull();
    expect(nameTermAtEnd("beach name: ")).toBeNull();
  });

  it("is none when other text follows it", () => {
    expect(nameTermAtEnd("name:IMG beach")).toBeNull();
    expect(nameTermAtEnd("name:IMG,")).toBeNull();
  });

  it("is none for the prefix inside quotes or inside a word", () => {
    expect(nameTermAtEnd('"name:x"')).toBeNull();
    expect(nameTermAtEnd("rename:x")).toBeNull();
  });

  it("is only the last of two terms", () => {
    expect(nameTermAtEnd("name:foo name:bar")).toEqual({ text: "bar", rest: "name:foo ", spaced: false });
  });
});

describe("matching name pills", () => {
  const name = nameOfMetaText(metaText("Számla_2024.jpg", "image/jpeg"));

  it("finds the photo whose file name holds the pill, case and accents folded", () => {
    expect(matchesNamePills(name, [foldText("SZÁMLA")])).toBe(true);
  });

  it("reads only the file name, not the media type", () => {
    expect(matchesNamePills(name, ["jpeg"])).toBe(false);
  });

  it("needs every pill in the file name", () => {
    expect(matchesNamePills(name, ["szamla", "2024"])).toBe(true);
    expect(matchesNamePills(name, ["szamla", "2023"])).toBe(false);
  });

  it("never finds a photo whose file name is not known yet", () => {
    expect(matchesNamePills(undefined, ["szamla"])).toBe(false);
  });

  it("lets every photo through with no pill", () => {
    expect(matchesNamePills(undefined, [])).toBe(true);
  });
});
