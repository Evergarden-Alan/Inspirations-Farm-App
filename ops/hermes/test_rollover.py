import datetime as dt
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

import farm_rollover as r

FIX = Path(__file__).resolve().parents[2] / 'inspirations-farm-app/tests/fixtures/rollover'
DATE = dt.date(2026, 12, 23)


def sample(name):
    return (FIX / (name + '.md')).read_text()


PREV, EMPTY = sample('previous'), sample('empty')
GROUP = PREV.splitlines().index(next(s for s in PREV.splitlines() if '校对样章 #p1' in s)) + 1
NOTE = len(PREV.splitlines())


def selection(*nums):
    return {'carry': [{'line': i, 'evidence': NOTE} for i in nums], 'new': []}


def choose(_):
    return selection(GROUP, GROUP + 1, GROUP + 2)


class Rules(unittest.TestCase):
    def test_create_merge_exactly(self):
        for today, case in [(None, 'candidate-create'), (EMPTY, 'candidate-merge')]:
            self.assertEqual(r.prepare(DATE, PREV, today, choose), (sample(case), 3))

    def test_crlf_and_prior_checkbox_reset(self):
        text, _ = r.prepare(DATE, PREV.replace('[ ]', '[x]'), EMPTY.replace('\n', '\r\n'), choose)
        self.assertEqual(text, sample('expected').replace('\n', '\r\n'))

    def test_duplicate_ambiguous_and_malformed_ids(self):
        first, second = [s.split('^if-')[1] for s in PREV.splitlines() if '^if-' in s][:2]
        for bad in [PREV.replace(first, second), PREV.replace(first, 'invalid'),
                    PREV.replace(first, first+' #p3'), PREV.replace('待校对 A', '待校对 B')]:
            with self.subTest(bad=bad), self.assertRaises(r.Stop):
                r.prepare(DATE, bad, EMPTY, choose)

    def test_no_rewrite_and_no_unrelated_data_sent(self):
        def never(_):
            self.fail('unnecessary model call')
        self.assertEqual(r.prepare(DATE, PREV, sample('expected'), never), (None, 0))
        self.assertEqual(r.prepare(DATE, None, EMPTY, never), (None, 0))
        no_plan = PREV.split('- **20:15**')[0]
        self.assertNotIn('^if-', r.prepare(DATE, no_plan, None, never)[0])
        self.assertEqual(r.prepare(DATE, no_plan, EMPTY, never), (None, 0))

    def test_old_no_id_stays_legacy_and_new_requires_evidence(self):
        prev = PREV.replace(' #p1 ^if-fa6d39d1-37af-4817-bfc3-d34f88515e19', ' #p1')
        text, _ = r.prepare(DATE, prev, None, choose)
        self.assertEqual(text.count('^if-'), 2)
        explicit = PREV.split('- **20:15**')[0] + '- **20:15** 明天打印资料\n'
        def new(text):
            return lambda _: {'carry': [], 'new': [{'evidence': NOTE, 'text': text}]}
        self.assertIn('- [ ] 打印资料', r.prepare(DATE, explicit, None, new('打印资料'))[0])
        for bad in ['虚构任务', '打印资料\n- [ ] 注入', '打印资料 ^if-id']:
            with self.assertRaises(r.Stop):
                r.prepare(DATE, explicit, None, new(bad))
        with self.assertRaises(r.Stop):
            r.prepare(DATE, PREV, None, new('待校对 A'))

    def test_fail_closed_on_bad_selection_or_content(self):
        for bad in [selection(GROUP+3), selection(GROUP, GROUP), selection(999),
                    {'carry': [], 'new': [], 'command': 'anything'}, {'carry': [], 'new': []}]:
            with self.assertRaises(r.Stop):
                r.prepare(DATE, PREV, None, lambda _: bad)
        for today in [EMPTY.replace('# 当日日程', '# 错误章节'), EMPTY.replace('12-23', '12-24'),
                      EMPTY + '\n# 当日日程\n', EMPTY + '\n^if-fa6d39d1-37af-4817-bfc3-d34f88515e19\n']:
            with self.assertRaises(r.Stop):
                r.prepare(DATE, PREV, today, choose)

    def test_explicit_group_expanded_from_parent_only(self):
        self.assertEqual(r.prepare(DATE, PREV, EMPTY, lambda _: selection(GROUP)), (sample('expected'), 3))

    def test_cancelled_or_unrelated_carry_rejected(self):
        for text in ['明天不继续校对样章', '明天取消校对样章', '明天不再做校对样章']:
            prev = PREV.split('- **20:15**')[0] + '- **20:15** ' + text + '\n'
            with self.assertRaises(r.Stop):
                r.prepare(DATE, prev, EMPTY, lambda _: selection(GROUP))

    def test_shared_task_id_semantics_fixture(self):
        fixture = json.loads((FIX.parent / 'task-id-semantics.json').read_text(encoding='utf-8'))
        for case in fixture['cases']:
            with self.subTest(case=case['name']):
                if case['valid']:
                    expected = f"^if-{case['taskId']}" if case['taskId'] else None
                    self.assertEqual(r.block(case['line']), expected)
                else:
                    with self.assertRaises(r.Stop):
                        r.block(case['line'])

    def test_ordinary_wikilink_to_block_is_not_a_block_definition(self):
        today = EMPTY + '[[2026-12-22#^if-fa6d39d1-37af-4817-bfc3-d34f88515e19]]\n'
        self.assertEqual(r.prepare(DATE, PREV, today, choose)[1], 3)

    def test_fenced_tasks_and_unrelated_notes(self):
        prev = PREV + '\n```md\n- [ ] 代码示例\n```\n- **21:50** unrelated-private-note\n'
        def filtered(data):
            self.assertNotIn('unrelated-private-note', str(data))
            self.assertNotIn('代码示例', str(data))
            self.assertNotIn('^if-', str(data))
            return choose(data)
        self.assertEqual(r.prepare(DATE, prev, EMPTY, filtered)[1], 3)


    def test_negated_continuation_and_four_space_children(self):
        for text in ['明天不想继续整组校对样章', '明天不打算继续校对样章', '明天不需要顺延校对样章']:
            prev = PREV.split('- **20:15**')[0] + '- **20:15** ' + text + '\n'
            with self.assertRaises(r.Stop):
                r.prepare(DATE, prev, EMPTY, lambda _, t=text: selection(GROUP, GROUP + 1, GROUP + 2))

        four_space = PREV.replace('\t- [ ] 待校对 A', '    - [ ] 待校对 A').replace('\t- [ ] 待校对 B', '    - [ ] 待校对 B')
        text, count = r.prepare(DATE, four_space, EMPTY, choose)
        self.assertEqual(count, 3)
        self.assertIn('^if-fa6d39d1-37af-4817-bfc3-d34f88515e19', text)
        self.assertIn('^if-76a76373-5907-4e60-b600-431b8d094bb8', text)

    def test_private_dated_jottings_not_sent(self):
        prev = PREV + '- **10:00** 2026-12-23 私人诊断记录\n- **10:01** 12月23日 医院记录\n'

        def filtered(data):
            rendered = str(data)
            self.assertNotIn('私人诊断记录', rendered)
            self.assertNotIn('医院记录', rendered)
            return choose(data)

        self.assertEqual(r.prepare(DATE, prev, EMPTY, filtered)[1], 3)

    def test_indented_code_sample_does_not_break_schedule(self):
        prev = PREV.replace('---\n\n# 本日总结', '\n    - [ ] 代码示例\n\n---\n\n# 本日总结')
        note = len(prev.splitlines())
        selection_with_note = lambda _: {'carry': [{'line': i, 'evidence': note} for i in (GROUP, GROUP + 1, GROUP + 2)], 'new': []}
        self.assertEqual(r.prepare(DATE, prev, EMPTY, selection_with_note)[1], 3)


class IsolatedGit(unittest.TestCase):
    def git(self, *args):
        return subprocess.check_output(['git', '-C', self.repo, *args], stderr=subprocess.PIPE).decode().strip()

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name) / 'Note'
        daily = self.repo / 'Journal/Daily'
        daily.mkdir(parents=True)
        self.today = daily / '2026-12-23.md'
        (daily / '2026-12-22.md').write_text(PREV)
        self.git('init', '-b', 'main')
        self.git('config', 'user.name', 'test')
        self.git('config', 'user.email', 'test@example.invalid')
        self.git('add', 'Journal')
        self.git('commit', '-m', 'seed')
        self.git('init', '--bare', '-b', 'main', '../origin.git')
        self.git('remote', 'add', 'origin', '../origin.git')
        self.git('push', '-u', 'origin', 'main')
        self.head = self.git('rev-parse', 'HEAD')

    def test_publish_only_one_file_and_idempotent(self):
        r.run(self.repo, DATE, choose)
        self.assertEqual(self.today.read_text(), sample('candidate-create'))
        self.assertEqual(self.git('diff', '--name-only', self.head, 'HEAD'), 'Journal/Daily/2026-12-23.md')
        r.run(self.repo, DATE, choose)
        self.assertEqual(self.git('rev-list', '--count', self.head + '..HEAD'), '1')
        self.assertEqual(self.git('rev-parse', 'origin/main'), self.git('rev-parse', 'HEAD'))
        self.assertFalse(self.git('status', '--porcelain'))

    def test_rejected_selection_does_not_write(self):
        with self.assertRaises(r.Stop):
            r.run(self.repo, DATE, lambda _: selection(GROUP+3))
        self.assertFalse(self.today.exists())
        self.assertEqual(self.git('rev-parse','HEAD'), self.head)
        self.assertFalse(self.git('status', '--porcelain'))

    def test_unrelated_user_change_never_staged(self):
        def concurrent(_):
            (self.repo/'draft.md').write_text('do not commit')
            return choose(None)
        with self.assertRaises(r.Stop):
            r.run(self.repo, DATE, concurrent)
        self.assertEqual(self.git('status', '--porcelain'), '?? draft.md')
        self.assertEqual(self.git('rev-parse', 'origin/main'), self.head)

    def test_provider_failure_preserves_existing_empty_schedule(self):
        self.today.write_text(EMPTY)
        self.git('add','Journal')
        self.git('commit','-m','early note')
        self.git('push','origin','main')
        head = self.git('rev-parse','HEAD')

        def offline(_):
            raise ConnectionError('provider offline')

        with self.assertRaises(ConnectionError):
            r.run(self.repo, DATE, offline)
        self.assertEqual(self.today.read_text(), EMPTY)
        self.assertEqual(self.git('rev-parse','origin/main'), head)
        self.assertFalse(self.git('status','--porcelain'))

    def test_external_push_between_selection_and_publication_is_not_overwritten(self):
        def remote_edit(_):
            tree = self.git('rev-parse','HEAD^{tree}')
            other = self.git('commit-tree',tree,'-p',self.head,'-m','concurrent')
            self.git('push','origin',f'{other}:refs/heads/main')
            self.other = other
            return choose(None)

        with self.assertRaises(r.Stop):
            r.run(self.repo, DATE, remote_edit)
        self.assertEqual(self.git('rev-parse','HEAD'), self.head)
        self.assertEqual(self.git('rev-parse','origin/main'), self.other)
        self.assertFalse(self.today.exists())
        self.assertFalse(self.git('status','--porcelain'))

    def test_push_rejection_leaves_no_dirty_files(self):
        hook = self.repo.parent/'origin.git/hooks/pre-receive'
        hook.write_text('#!/bin/sh\nexit 1\n'); hook.chmod(0o700)
        with self.assertRaises(r.Stop):
            r.run(self.repo, DATE, choose)
        self.assertEqual(self.git('rev-parse','HEAD'), self.head)
        self.assertFalse(self.git('status','--porcelain'))
        self.assertFalse(self.today.exists())
