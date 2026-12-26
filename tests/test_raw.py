"""New-measurement import tests. No reference workbooks are needed."""
from base64 import b64encode
import json
import unittest

import dataio
import engine


def upload(text, options=None, filename='sample.txt', encoding='utf-8'):
    body = {'filename': filename, 'file': b64encode(text.encode(encoding)).decode('ascii')}
    if options is not None:
        body['options'] = options
    result = dataio.upload(body)
    # Data returned to the desktop UI must be losslessly JSON-serializable.
    json.dumps(result, allow_nan=False)
    return result


class RawTables(unittest.TestCase):
    def read(self, text, filename='sample.txt', encoding='utf-8', options=None):
        preview = upload(text, options, filename, encoding)
        options = dict(look for look in preview.items() if look[0] in
                       ('x', 'ys', 'layout', 'start', 'end', 'sheet', 'transpose'))
        result = upload(text, options, filename, encoding)
        for trace in result['spectra']:
            self.assertGreaterEqual(engine.evaluate(trace)['n'], 5)
            self.assertTrue(trace['enabled'])
            self.assertEqual(trace['source'], filename)
        return preview, result['spectra']

    def test_signed_spectra_pasted_as_tabs(self):
        text = '\n'.join(['波数\t−0.4 V\t0.1 V\t25 %'] +
                         [f'{2200-i}\t{-i/1000}\t{i/1000}\t{1/(1+i)}' for i in range(20)])
        p, s = self.read(text, '粘贴数据.tsv')
        self.assertEqual((p['x'], p['ys'], p['start'], p['end']), (0, [1, 2, 3], 2, 21))
        self.assertEqual([t['condition'] for t in s], [-.4, .1, 25])
        self.assertEqual(s[0]['x'][0], 2181)
        self.assertAlmostEqual(s[0]['y'][0], -.019)
        self.assertEqual(p['labels'][2], '0.1 V')

    def test_space_delimited_scientific_headerless(self):
        text = '\r\n'.join(f'{2200-i}.0    {i+1}.753D-08' for i in range(11))
        p, s = self.read(text, 'run04.dat')
        self.assertEqual(p['layout'], 'shared')
        self.assertEqual(s[0]['name'], 'run04')
        self.assertEqual(s[0]['y'][0], 11.753e-8)
        self.assertEqual(s[0]['xColumn'], 'A')

    def test_pair_layout_and_different_grids_with_blanks(self):
        text = 'Wavenumber,A,Wavenumber,B\n'+'\n'.join(
            f'{2100-i},{i/10},{2200-i*2},{i/100}' if i != 4 else f'{2100-i},{i/10},,'
            for i in range(10))
        p, s = self.read(text, 'test.csv')
        self.assertEqual((p['layout'], p['ys']), ('pairs', [1, 3]))
        self.assertEqual([t['name'] for t in s], ['A', 'B'])
        self.assertEqual([len(t['x']) for t in s], [10, 9])
        self.assertEqual(s[1]['x'][0], 2182)
        self.assertEqual(s[1]['xColumn'], 'C')
        self.assertEqual(s[1]['yColumn'], 'D')
        self.assertTrue(s[1]['notes'])

    def test_no_header_repeated_x_not_duplicated_as_signal(self):
        text = '\n'.join(f'{i}\t0.1\t{i}\t0.2' for i in range(2300, 2320))
        p, s = self.read(text)
        self.assertEqual(p['layout'], 'pairs')
        self.assertEqual([t['name'] for t in s], ['sample · B', 'sample · D'])

    def test_metadata_before_rows_and_footer_after_end(self):
        text = '\n'.join(['# method, 2026', '# sample, 42', 'Time, 123', 'X,Absorbance'] +
                         [f'{2000+i},{i/10}' for i in range(11)] + ['End scan'])
        p, s = self.read(text)
        self.assertEqual((p['start'], p['end']), (5, 15))
        self.assertEqual(s[0]['x'], list(range(2000,2011)))
        self.assertEqual(s[0]['sourceRows'], [5, 15])

    def test_semicolon_or_tab_with_decimal_comma(self):
        for sep in (';', '\t'):
            with self.subTest(sep=sep):
                text = '\n'.join([f'波数{sep}-0,5 V{sep}0,35 V'] +
                                 [f'{i},50{sep}−0,001{sep}0,012' for i in range(2110,2120)])
                p, s = self.read(text, '信号.csv', 'gb18030')
                self.assertEqual(p['ys'], [1, 2])
                self.assertEqual(s[0]['condition'], -.5)
                self.assertEqual(s[0]['y'][0], -.001)
                self.assertEqual(s[1]['x'][-1], 2119.5)
                self.assertEqual(s[1]['condition'], .35)

    def test_y_only_preserves_internal_missing_sample_axis(self):
        text = 'Signal\n0.1\n0.2\n\n0.3\n0.2\n0.1\n0.0'
        p = upload(text)
        self.assertEqual((p['layout'], p['requiresAxis'], p['ys']), ('yonly', True, [0]))
        options = dict(x=0, ys=[0], layout='yonly', start=p['start'], end=p['end'], x0=2100)
        with self.assertRaises(ValueError):
            upload(text, options)
        opts = dict(options, step=-2)
        s = upload(text, opts)['spectra'][0]
        self.assertEqual(s['x'], [2088,2090,2092,2094,2098,2100])
        self.assertEqual(s['y'], [0,.1,.2,.3,.2,.1])
        self.assertIsNone(s['xColumn'])

    def test_horizontal_utf16(self):
        text = '\n'.join(['X\t'+'\t'.join(map(str, range(2200,2210))),
                          'first\t'+'\t'.join(['0.1']*10),
                          'second\t'+'\t'.join(['0.2']*10)])
        p, s = self.read(text, 'horizontal.txt', 'utf-16')
        self.assertTrue(p['transpose'])
        self.assertEqual([t['name'] for t in s], ['first', 'second'])
        self.assertEqual(s[1]['y'][-1], .2)
        disabled = upload(text, {'transpose':False})
        self.assertFalse(disabled['transpose'])

    def test_row_index_before_axis(self):
        text = '\n'.join(['Index,cm-1,Measurement'] +
                         [f'{i+1},{2200-i},{i**2}' for i in range(11)])
        p, s = self.read(text)
        self.assertEqual((p['x'],p['ys']), (1,[2]))
        self.assertEqual(s[0]['name'], 'Measurement')
        self.assertEqual(s[0]['x'][0], 2190)

    def test_quoted_csv_and_duplicate_signal_labels(self):
        text = '\n'.join(['X,"a, b","a, b"'] + [f'{2200-i},-0.03,0.15' for i in range(8)])
        p, s = self.read(text)
        self.assertEqual(p['labels'][1], 'a, b')
        self.assertEqual([v['name'] for v in s], ['a, b', 'a, b · C'])

    def test_reject_missing_and_invalid(self):
        with self.assertRaises(ValueError):
            upload('   ')
        text = '\n'.join(f'{i},1' for i in range(10))
        with self.assertRaises(ValueError):
            upload(text, dict(x=0,ys=[0],layout='pairs'))
        with self.assertRaises(ValueError):
            upload(text, dict(x=0,ys=[1],start=4,end=3))


if __name__ == '__main__':
    unittest.main()
