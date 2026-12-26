"""Automatic and manual new-data workflow. All traces are synthetic."""
from copy import deepcopy
import math
import unittest

import numpy as np
from scipy.optimize import brentq

from engine import auto_fit, curve, estimate, evaluate, fwhm, solve


def raw(x, y, name='sample', enabled=True):
    return dict(x=x.tolist(), y=y.tolist(), origin=0., name=name,
                fit=[float(x[0]), float(x[-1])], area=[float(x[0]), float(x[-1])],
                enabled=enabled)


def gaussian(x, c, width):
    return np.exp(-4*math.log(2)*((x-c)/width)**2)


def lorentzian(x, c, width):
    return 1/(1+4*((x-c)/width)**2)


class TestWidths(unittest.TestCase):
    def test_actual_asymmetric_width(self):
        p = dict(A1=-2., c1=2100., w1=41., a1=0.)
        self.assertAlmostEqual(fwhm(p, 1, 'gauss'), 2*41*math.sqrt(math.log(2)/math.e))
        widths = []
        for skew in (.06, -.06):
            p['a1'] = skew
            def crossing(x):
                y = curve(np.array([x]), p, 1, 'gauss')[0]
                return float(y[0]) - p['A1']/2
            low = brentq(crossing, 2000., 2100.)
            high = brentq(crossing, 2100., 2200.)
            widths.append(fwhm(p, 1, 'gauss'))
            self.assertAlmostEqual(widths[-1], high-low, places=9)
        self.assertAlmostEqual(widths[0], widths[1])
        self.assertEqual(fwhm(p, 1, 'pv'), 41)
        self.assertEqual(fwhm(p, 1, 'lorentz'), 41)

    def test_lorentz_analytic_jacobian(self):
        x = np.array([2020., 2090., 2100., 2110., 2240.])
        p = dict(A1=-.3, c1=2100., w1=20., a1=0.)
        y, _, jac = curve(x, p, 1, 'lorentz', True)
        np.testing.assert_allclose(y, -.3*lorentzian(x, 2100, 20))
        self.assertAlmostEqual(y[2], -.3)
        self.assertAlmostEqual(y[3], -.15)
        self.assertEqual(set(jac), {'A1', 'c1', 'w1'})
        for key in jac:
            h = 1e-5
            left = curve(x, {**p, key: p[key]-h}, 1, 'lorentz')[0]
            right = curve(x, {**p, key: p[key]+h}, 1, 'lorentz')[0]
            np.testing.assert_allclose(jac[key], (right-left)/(2*h), rtol=1e-6, atol=1e-10)

    def test_manual_lorentzian_fit(self):
        x = np.linspace(2100., 2300., 251)
        s = estimate(raw(x, -2*lorentzian(x, 2180, 37)+.12), 1, 'lorentz')
        self.assertNotIn('a1', s['free'])
        s['params'].update(w1=41, c1=2175, A1=-1)
        s['free'].append('a1')  # Importing a legacy lock list still cannot vary a.
        result, = solve([s], 'single', 0)
        self.assertEqual(result['variables'], 5)
        self.assertEqual(result['indices'], [0])
        self.assertEqual(s['params']['a1'], 0.)
        self.assertAlmostEqual(evaluate(s)['fwhm'][0], 37)
        self.assertAlmostEqual(s['params']['A1'], -2.)


class TestAutomatic(unittest.TestCase):
    def test_auto_detection_signed_nonuniform_and_separate_window(self):
        rng = np.random.default_rng(241)
        x = np.linspace(1700, 2500, 801) + rng.normal(0, .04, 801)
        y = .03 + .0002*(x-2100) + rng.normal(0, .001, len(x))
        y += .26*gaussian(x, 2010, 32) - .1*gaussian(x, 2200, 52)
        y += 200*gaussian(x, 1800, 9)
        s = raw(x, y)
        s.update(fit=[1900, 2300], area=[2080, 2300])
        before = deepcopy(s)
        result, = auto_fit([s], 'single', 0, 0, 'gauss')
        self.assertTrue(result['converged'])
        self.assertEqual(result['peakCount'], 2)
        self.assertEqual(result['indices'], [0])
        for k in ('x', 'y', 'fit', 'area'):
            self.assertEqual(s[k], before[k])
        np.testing.assert_allclose(evaluate(s)['fwhm'], [32, 52], atol=.3)
        np.testing.assert_allclose([s['params']['c1'], s['params']['c2']], [2010, 2200], atol=.25)
        self.assertGreater(s['params']['A1'], 0)
        self.assertLess(s['params']['A2'], 0)
        self.assertLess(evaluate(s)['areas'][0], 1e-5)
        self.assertLess(evaluate(s)['areas'][1], 0.)

    def test_remove_false_valleys_from_an_edge_band(self):
        x = np.linspace(0, 1000, 801)
        y = np.exp(-((x-140)/110)**2)+.22*np.exp(-((x-480)/80)**2)+.65*np.exp(-((x-790)/80)**2)
        s = raw(x, y)
        result, = auto_fit([s], 'single', 0, 0, 'gauss')
        self.assertEqual(result['peakCount'], 3)
        self.assertLess(evaluate(s)['sse'], 1e-16)

    def test_mixed_batch_and_failed_spectrum_do_not_modify_others(self):
        x = np.arange(1800., 2501.)
        y = .1*lorentzian(x, 2080, 24)
        spectra = [raw(x, y), raw(x, y-.3*lorentzian(x, 2160, 31)),
                   raw(x, y, enabled=False), raw(x, y, name='short')]
        spectra[3]['fit'] = [2010, 2012]
        before = deepcopy(spectra)
        results = auto_fit(spectra, 'batch', 0, 0, 'lorentz')
        self.assertEqual([r['indices'] for r in results], [[0], [1], [3]])
        self.assertEqual([r['peakCount'] for r in results], [1, 2, 0])
        self.assertIn('short', results[-1]['error'])
        self.assertEqual(spectra[2:], before[2:])
        for s in spectra[:2]:
            self.assertLess(evaluate(s)['sse'], 1e-20)

    def test_global_two_signed_profiles_with_varying_sampling(self):
        spectra = []
        for i, (a, b) in enumerate([(.5, 1.), (-1., .65), (1., -.32), (0., .5)]):
            x = np.linspace(1900.+i*3, 2300., 220+i*41)
            y = .3 + .0001*i*x + a*gaussian(x, 2000., 30) + b*gaussian(x, 2170., 40)
            spectra.append(raw(x, y))
        report, = auto_fit(spectra, 'global', 0, 0, 'gauss')
        self.assertEqual(report['peakCount'], 2)
        self.assertEqual(report['indices'], list(range(4)))
        self.assertEqual(report['variables'], 4*4+4)
        for s in spectra:
            self.assertEqual(set(s['shared']), {'c1', 'c2', 'w1', 'w2'})
            self.assertLess(evaluate(s)['sse'], 1e-16)
            for k in s['shared']:
                self.assertEqual(s['params'][k], spectra[0]['params'][k])

    def test_explicit_peak_count_and_pseudo_voigt(self):
        x = np.linspace(2000, 2400, 350)
        y = .03 - .8*(.6*gaussian(x, 2120, 42)+.4*lorentzian(x, 2120, 42))
        s = raw(x, y)
        report, = auto_fit([s], 'single', 0, 1, 'pv')
        self.assertTrue(report['converged'])
        self.assertEqual(s['models'], ['pv'])
        self.assertAlmostEqual(s['params']['w1'], 42.)
        self.assertAlmostEqual(s['params']['c1'], 2120.)
        self.assertLess(evaluate(s)['sse'], 1e-17)
        self.assertEqual(s['bounds']['c1'], [2000., 2400.])
        self.assertGreater(s['bounds']['w1'][0], 0.)

    def test_validation_and_global_disjoint(self):
        x = np.linspace(2000., 2100., 32)
        s = raw(x, gaussian(x, 2040, 18))
        other = raw(x+250, gaussian(x, 2050, 21))
        before = deepcopy([s, other])
        for bad in (-1, 17, 2.5, 12):
            with self.assertRaises(ValueError):
                auto_fit([s], 'single', 0, bad, 'gauss')
        with self.assertRaises(ValueError):
            auto_fit([s, other], 'global', 0, 0, 'gauss')
        self.assertEqual([s, other], before)
        s['enabled'] = False
        with self.assertRaises(ValueError):
            auto_fit([s], 'batch', 0, 0, 'gauss')

    def test_flat_has_no_fabricated_peak(self):
        x = np.linspace(2020, 2200, 201)
        s = raw(x, x*.004+1.)
        result, = auto_fit([s], 'single', 0, 0, 'gauss')
        self.assertEqual(result['detected'], 0)
        self.assertEqual(s['models'], [])
        self.assertLess(evaluate(s)['sse'], 1e-22)


if __name__ == '__main__':
    unittest.main()

