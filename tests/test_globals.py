"""Arithmetic checks for the summary-table importer. No workbooks are needed."""
from statistics import mean, stdev
import unittest

from globalfits import recalc


class TestSummaryArithmetic(unittest.TestCase):
    def test_signed_pairs_and_sample_sd(self):
        row = [None] * 10 + [3, 1, -7, 2, 4, 1] + [None] * 3 + ["legacy"]
        recalc({"n": 3, "rows": [row]})
        self.assertEqual(row[16:], [5, 5, -6, "legacy"])
        self.assertEqual(row[4], -1)
        self.assertAlmostEqual(row[5], stdev([3, 1, -7]))
        self.assertAlmostEqual(row[8], mean([5, 5, -6]))
        self.assertAlmostEqual(row[9], stdev([5, 5, -6]))

    def test_missing_is_not_zero(self):
        row = [None] * 10 + [0, 5, None, None, 0, 2] + [0] * 3
        recalc({"n": 3, "rows": [row]})
        self.assertEqual(row[16:], [None, 5, None])
        self.assertEqual(row[4], 2.5)
        self.assertEqual(row[6], 1)
        self.assertEqual(row[8:10], [5, None])


if __name__ == "__main__":
    unittest.main()
