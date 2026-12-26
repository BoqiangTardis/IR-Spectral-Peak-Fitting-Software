"""Checks for the individual-spectrum workbook importer. No workbooks are needed."""
import unittest

import co


class TestCOTransforms(unittest.TestCase):
    def test_formula_windows(self):
        x = [5, 10, 12, 14, 18, 19]
        # The O column holds intervals. J contains pointwise squared errors.
        self.assertEqual(co._limits("=SUM(O23:O25)", "O", x, 27), ([10, 18], False))
        self.assertEqual(co._limits("=SUM($J$23:$J$25)", "J", x, 27), ([10, 14], False))
        self.assertEqual(co._limits("=SUM(O22:O99)", "O", x, 25), ([5, 14], True))

    def test_missing_is_not_zero(self):
        self.assertIsNone(co._raw_xy([(1, None), (2, None), (3, None)], 1))
        self.assertEqual(co._raw_xy([(1, 0), (2, 0), (3, 0)], 1), ([1, 2, 3], [0, 0, 0]))
        with self.assertRaises(ValueError):
            co._raw_xy([(1, 5), (2, None), (3, 0)], 1)


if __name__ == "__main__":
    unittest.main()
