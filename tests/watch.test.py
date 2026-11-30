#!/usr/bin/env python3
import json
import os
import shutil
import tempfile
import unittest
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'scripts'))
from watch import strip_markup, compute_hash, run_watch

class WatchScriptTests(unittest.TestCase):
    def setUp(self):
        self.test_dir = tempfile.mkdtemp()
        self.sources_path = os.path.join(self.test_dir, 'sources.lock.json')
        self.watch_dir = os.path.join(self.test_dir, 'watch')
        
        self.initial_sources = {
            'sources': {
                'https://crtc.gc.ca/eng/archive/2014/2014-444.htm': {
                    'country': 'ca',
                    'authority': 'CRTC',
                    'regulation': 'CRTC 2014-444',
                    'checked_on': '2026-11-28'
                }
            }
        }
        with open(self.sources_path, 'w', encoding='utf-8') as f:
            json.dump(self.initial_sources, f)

    def tearDown(self):
        shutil.rmtree(self.test_dir, ignore_errors=True)

    def test_watch_detects_content_diff(self):
        url = 'https://crtc.gc.ca/eng/archive/2014/2014-444.htm'
        # First baseline run
        fixtures_v1 = {url: '<html><body><p>Broadcasting Regulations 1987</p></body></html>'}
        res1 = run_watch(self.sources_path, self.watch_dir, fixtures=fixtures_v1)
        self.assertEqual(res1['status'], 'ok')
        self.assertEqual(res1['changed'], 0)
        
        # Second run with modified line
        fixtures_v2 = {url: '<html><body><p>Broadcasting Regulations 1987 - Amended 2026</p></body></html>'}
        res2 = run_watch(self.sources_path, self.watch_dir, fixtures=fixtures_v2)
        self.assertEqual(res2['status'], 'ok')
        self.assertEqual(res2['changed'], 1)
        
        ca_dir = os.path.join(self.watch_dir, 'ca')
        files = os.listdir(ca_dir)
        self.assertTrue(len(files) >= 1)
        
        with open(os.path.join(ca_dir, files[0])) as f:
            record = json.load(f)
            self.assertEqual(record['country'], 'ca')
            self.assertNotEqual(record['old_hash'], record['new_hash'])

    def test_watch_idempotent_on_unchanged(self):
        url = 'https://crtc.gc.ca/eng/archive/2014/2014-444.htm'
        fixtures = {url: '<html><body><p>Consistent regulatory text.</p></body></html>'}
        run_watch(self.sources_path, self.watch_dir, fixtures=fixtures)
        
        # Run again with same content
        res = run_watch(self.sources_path, self.watch_dir, fixtures=fixtures)
        self.assertEqual(res['changed'], 0)
        self.assertFalse(os.path.exists(os.path.join(self.watch_dir, 'ca')))

    def test_watch_handles_fetch_failure_gracefully(self):
        # Without fixtures, trying to fetch an invalid domain should be caught and not crash
        bad_sources = {'sources': {'http://invalid-non-existent-subdomain-12345.example': {'country': 'us'}}}
        with open(self.sources_path, 'w') as f:
            json.dump(bad_sources, f)
        res = run_watch(self.sources_path, self.watch_dir)
        self.assertEqual(res['status'], 'ok')
        self.assertEqual(len(res['errors']), 1)

    def test_watch_deterministic_hash_invariant(self):
        html1 = '<div>  <h1>CRTC Regulation</h1> \n\n <p>Section 11</p> </div>'
        html2 = '<div><h1>CRTC Regulation</h1><p>Section 11</p></div>'
        self.assertEqual(compute_hash(strip_markup(html1)), compute_hash(strip_markup(html2)))

if __name__ == '__main__':
    unittest.main()
