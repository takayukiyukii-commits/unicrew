"""python -m unittest discover -s scripts/i18n -p test_t3_translation_candidates.py"""
import unittest

from t3_translation_candidates import assess, extract, flatten, parse, slots


def sample(en="Search", ja="検索", de="Suchen", fr="Rechercher"):
    return {"en": {"id": en}, "ja": {"id": ja}, "de": {"id": de}, "fr": {"id": fr}}


class CandidateTests(unittest.TestCase):
    def scan(self, catalogs, local=None, reviewed=None):
        local = local or {"common.search": {"en": "Search", "ja": "検索"}}
        return extract(local, catalogs, local if reviewed is None else reviewed, ("de", "fr"))

    def test_counts_by_key_not_source_and_keeps_provenance(self):
        summary, rows, out = self.scan({"web": sample(), "mobile": sample()})
        self.assertEqual((summary["exact"], summary["pairs"], summary["all"]), (1, 2, 1))
        self.assertEqual(out["de"], {"common.search": "Suchen"})
        self.assertEqual([r["app"] for r in rows["common.search"]["sources"]], ["web", "mobile"])

    def test_conflicting_translations_block_only_that_language(self):
        summary, rows, out = self.scan({"web": sample(), "desktop": sample(de="Suche")})
        self.assertEqual((summary["any"], summary["all"]), (1, 0))
        self.assertFalse(out["de"])
        self.assertIn("ambiguous", rows["common.search"]["excluded"]["de"])
        self.assertTrue(out["fr"])

    def test_japanese_meaning_and_new_context(self):
        for catalog in ({"web": sample(ja="探す")}, {"web": sample(), "mobile": sample(ja="探す")},
                        {"web": sample(en="search")}, {"web": sample(en="Search ")}):
            self.assertEqual(self.scan(catalog)[0]["pairs"], 0)
        self.assertEqual(self.scan({"web": sample()}, reviewed={})[0]["pairs"], 0)
        pairs = {"a": {"en": "Search", "ja": "検索"}, "b": {"en": "Search", "ja": "捜索"}}
        self.assertEqual(self.scan({"web": sample()}, pairs)[0]["pairs"], 0)

    def test_gt_variables_and_complex_nodes(self):
        pair = {"common.add": {"en": "Add {name}", "ja": "{name}を追加"}}
        s = sample(["Add ", ["name"]], [["name"], "を追加"], [["name"], " hinzufügen"], ["Ajouter ", ["user"]])
        summary, _, out = self.scan({"web": s}, pair)
        self.assertEqual((summary["exact"], summary["simple_gt"]), (0, 1))
        self.assertEqual(out["de"]["common.add"], "{name} hinzufügen")
        self.assertFalse(out["fr"])
        self.assertEqual(slots("{x}{y}"), slots("{y}{x}"))
        self.assertNotEqual(slots("{x}{x}"), slots("{x}"))
        for value in ([{"one": "x"}], [["0"]], [["name", "type"]], {"tag": 1}):
            self.assertIsNone(flatten(value))

    def test_untranslated_incomplete_and_unsafe(self):
        for target in (None, "", "SEARCH", "検索", "Suchen {n}", "Suche{{n}}", "<b>Suche</b>",
                       "Suche\u202e", "Ｔ３ Code", "Claude", "Codex", "UNICREW", "https://example.org"):
            self.assertFalse(self.scan({"web": sample(de=target)})[2]["de"], target)
        s = sample()
        del s["fr"]["id"]
        self.assertFalse(self.scan({"web": s})[2]["fr"])

    def test_dangerous_operations_even_when_reviewed(self):
        for en, ja in (("Allow", "許可"), ("Don't allow", "許可しない"), ("Delete", "削除"),
                       ("Reset", "初期化"), ("Open GitHub", "GitHub を開く")):
            pair = {"en": en, "ja": ja}
            self.assertTrue(assess(pair, [{"ja": ja}], ["Text"], pair, False))
        source = sample(de="Zulassen")
        for lang, text in (("en", "Allow"), ("ja", "許可"), ("de", "Zulassen")):
            source[lang]["perm"] = text
        self.assertFalse(self.scan({"web": source})[2]["de"])

    def test_duplicate_keys(self):
        with self.assertRaises(ValueError):
            parse('{"one":"a","one":"b"}')


if __name__ == "__main__":
    unittest.main()
