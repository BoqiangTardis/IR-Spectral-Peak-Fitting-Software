"""Project round-trip checks on synthetic spectra."""
import json
import unittest
from dataio import normalize, demo
from engine import evaluate


class Projects(unittest.TestCase):
    def test_json_roundtrip(self):
        data = demo()
        self.assertEqual(normalize(json.loads(json.dumps(data))), data)

    def test_explicit_excel_mixing(self):
        s = demo()['spectra'][0]
        s['params']['a1'] = 1.05
        with self.assertRaises(ValueError):
            evaluate(s)
        s['excelMix'] = True
        self.assertLess(evaluate(s)['partAreas'][0]['G'], 0)


if __name__ == "__main__":
    unittest.main()
