# Testes do ajudante: python3 -m unittest discover -s pomodoro/test
import importlib.machinery
import importlib.util
import os
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
loader = importlib.machinery.SourceFileLoader('helper', os.path.join(HERE, '..', 'block', 'maestria-pomodoro-block'))
spec = importlib.util.spec_from_loader('helper', loader)
helper = importlib.util.module_from_spec(spec)
loader.exec_module(helper)

ORIGINAL = """127.0.0.1\tlocalhost
# >>> bloqueio X/Twitter
0.0.0.0 x.com
# <<< bloqueio X/Twitter
"""


class Rewrite(unittest.TestCase):
    def test_adds_block_with_variants_and_keeps_the_rest(self):
        out = helper.rewrite(ORIGINAL, ['youtube.com'])
        self.assertTrue(out.startswith(ORIGINAL))
        self.assertIn(helper.BEGIN, out)
        self.assertIn(helper.END, out)
        for host in ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'mobile.youtube.com']:
            self.assertIn(f'0.0.0.0 {host}\n', out)
            self.assertIn(f':: {host}\n', out)

    def test_replaces_previous_block(self):
        once = helper.rewrite(ORIGINAL, ['youtube.com'])
        twice = helper.rewrite(once, ['instagram.com'])
        self.assertNotIn('youtube.com', twice)
        self.assertIn('0.0.0.0 instagram.com\n', twice)
        self.assertEqual(twice.count(helper.BEGIN), 1)

    def test_unblock_restores_original(self):
        self.assertEqual(helper.rewrite(helper.rewrite(ORIGINAL, ['youtube.com']), []), ORIGINAL)

    def test_no_trailing_newline_is_handled(self):
        out = helper.rewrite('127.0.0.1 localhost', ['a.com'])
        self.assertTrue(out.startswith('127.0.0.1 localhost\n'))
        self.assertEqual(helper.rewrite(out, []), '127.0.0.1 localhost\n')


class Validate(unittest.TestCase):
    def test_accepts_domains(self):
        for d in ['youtube.com', 'news.ycombinator.com', 'x.com', 'globo.com.br']:
            self.assertTrue(helper.valid(d), d)

    def test_rejects_anything_that_could_inject_lines(self):
        for d in ['', 'localhost', 'a.com\n1.2.3.4 bank.com', 'a.com 1.2.3.4', '-a.com', 'a..com',
                  'YouTube.com', '1.2.3.4', 'a.com#', 'http://a.com']:
            self.assertFalse(helper.valid(d), repr(d))


class Policy(unittest.TestCase):
    def setUp(self):
        import tempfile
        self.tmp = tempfile.TemporaryDirectory()
        self.base = os.path.join(self.tmp.name, 'opt', 'chrome')
        self.managed = os.path.join(self.base, 'policies', 'managed')
        os.makedirs(self.managed)
        with open(os.path.join(self.managed, 'bloqueio-x.json'), 'w') as f:
            f.write('{ "URLBlocklist": ["x.com", "t.co"] }')
        self.ours = os.path.join(self.managed, helper.POLICY_NAME)

    def tearDown(self):
        self.tmp.cleanup()

    def test_name_sorts_last_so_chrome_reads_it_last(self):
        self.assertGreater(helper.POLICY_NAME, 'bloqueio-x.json')
        self.assertGreater(helper.POLICY_NAME, 'z-anything.json')

    def test_block_keeps_other_files_lists(self):
        helper.apply_policy(self.managed, ['youtube.com'])
        import json
        with open(self.ours) as f:
            data = json.load(f)
        self.assertEqual(data['URLBlocklist'], ['x.com', 't.co', 'youtube.com'])
        self.assertEqual(os.stat(self.ours).st_mode & 0o777, 0o644)

    def test_block_ignores_its_own_previous_file_and_broken_json(self):
        with open(os.path.join(self.managed, 'quebrado.json'), 'w') as f:
            f.write('{ nada')
        helper.apply_policy(self.managed, ['youtube.com'])
        helper.apply_policy(self.managed, ['instagram.com'])
        import json
        with open(self.ours) as f:
            self.assertEqual(json.load(f)['URLBlocklist'], ['x.com', 't.co', 'instagram.com'])

    def test_unblock_removes_only_ours(self):
        helper.apply_policy(self.managed, ['youtube.com'])
        helper.apply_policy(self.managed, [])
        self.assertFalse(os.path.exists(self.ours))
        self.assertTrue(os.path.exists(os.path.join(self.managed, 'bloqueio-x.json')))
        helper.apply_policy(self.managed, [])  # sem arquivo, sem erro

    def test_dirs_only_for_installed_browsers(self):
        dirs = helper.policy_dirs([(self.base, self.managed), (os.path.join(self.tmp.name, 'brave'), '/nao/existe')])
        self.assertEqual(dirs, [self.managed])

    def test_version_is_a_number(self):
        self.assertIsInstance(helper.VERSION, int)
        self.assertGreaterEqual(helper.VERSION, 2)


if __name__ == '__main__':
    unittest.main()
