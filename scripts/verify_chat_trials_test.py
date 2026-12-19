import unittest
from verify_chat_trials import compare, CONDITIONS, TOKENS, APPS


def sample():
    return [dict(dict.fromkeys(CONDITIONS, "sample"), trial=i, app=app,
                 mistakes=0, interventions=1, elapsedMs=100 + i, completed=True,
                 correct=i == 1, recovered=None if i == 1 else False, usageComplete=True,
                 calls=[dict(dict.fromkeys(TOKENS, n), role=role, id=str(n))
                        for n, role in enumerate(("parent", "child", "helper"), 1)])
            for i in (1, 2) for app in APPS]


class TrialTest(unittest.TestCase):
    def test_all_calls(self):
        result, = compare(sample())
        for app in APPS:
            self.assertEqual(result[app]["totalTokens"], 48)
            self.assertEqual(result[app]["accuracy"], 0.5)
            self.assertEqual(result[app]["recoveryRate"], 0)
            self.assertEqual(result[app]["medianMs"], 101.5)

    def test_refuse_invalid_comparisons(self):
        for field in CONDITIONS + ("usageComplete", "trial", "recovered", "calls", "elapsedMs"):
            rows = sample()
            rows[0][field] = "different" if field in CONDITIONS else False
            with self.subTest(field), self.assertRaises(ValueError):
                list(compare(rows))
        rows = sample()
        rows[0]["calls"].append(rows[0]["calls"][0])
        with self.assertRaises(ValueError):
            list(compare(rows))
        with self.assertRaises(ValueError):
            list(compare(sample()[:2]))


if __name__ == "__main__":
    unittest.main()
