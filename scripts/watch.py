#!/usr/bin/env python3
import argparse
import datetime
import difflib
import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.request

def strip_markup(html_text: str) -> str:
    no_scripts = re.sub(r'<(script|style)[^>]*>.*?</\1>', ' ', html_text, flags=re.DOTALL | re.IGNORECASE)
    no_tags = re.sub(r'<[^>]+>', ' ', no_scripts)
    normalized = ' '.join(no_tags.split())
    return normalized

def compute_hash(text: str) -> str:
    return hashlib.sha256(text.encode('utf-8')).hexdigest()

def fetch_url(url: str, timeout: int = 8) -> str:
    req = urllib.request.Request(url, headers={'User-Agent': 'BroadcastControlWatch/1.0 (+https://github.com/itsoumya-d/broadcast-control-service)'})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode('utf-8', errors='replace')

def run_watch(sources_lock_path: str, watch_dir: str, fixtures: dict = None) -> dict:
    if not os.path.exists(sources_lock_path):
        return {'status': 'skipped', 'reason': 'sources.lock.json not found'}
    
    with open(sources_lock_path, 'r', encoding='utf-8') as f:
        lock_data = json.load(f)
    
    sources = lock_data.get('sources', {})
    latest_file = os.path.join(watch_dir, 'latest.json')
    latest_data = {}
    if os.path.exists(latest_file):
        try:
            with open(latest_file, 'r', encoding='utf-8') as f:
                latest_data = json.load(f)
        except Exception:
            latest_data = {}

    today_str = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d')
    changed_count = 0
    errors = []

    for url, meta in sources.items():
        country = meta.get('country', 'global')
        try:
            if fixtures and url in fixtures:
                raw_html = fixtures[url]
            else:
                raw_html = fetch_url(url)
            
            clean_text = strip_markup(raw_html)
            curr_hash = compute_hash(clean_text)
            
            prev_entry = latest_data.get(country, {})
            prev_hash = prev_entry.get('hash')
            
            if prev_hash and prev_hash != curr_hash:
                country_dir = os.path.join(watch_dir, country)
                os.makedirs(country_dir, exist_ok=True)
                diff_lines = list(difflib.unified_diff(
                    (prev_entry.get('sample_text') or '').splitlines(keepends=True),
                    clean_text.splitlines(keepends=True),
                    fromfile='previous',
                    tofile='current',
                    n=2
                ))[:25]
                
                change_record = {
                    'url': url,
                    'country': country,
                    'authority': meta.get('authority', 'Unknown'),
                    'regulation': meta.get('regulation', 'Unknown'),
                    'old_hash': prev_hash,
                    'new_hash': curr_hash,
                    'detected_at': today_str,
                    'changed_lines': [line.strip() for line in diff_lines if line.strip()]
                }
                record_file = os.path.join(country_dir, f"{today_str}.json")
                with open(record_file, 'w', encoding='utf-8') as rf:
                    json.dump(change_record, rf, indent=2)
                
                latest_data[country] = {
                    'latest_change': today_str,
                    'url': url,
                    'hash': curr_hash,
                    'checked_at': today_str,
                    'sample_text': clean_text[:500]
                }
                changed_count += 1
            elif not prev_hash:
                latest_data[country] = {
                    'latest_change': meta.get('checked_on', today_str),
                    'url': url,
                    'hash': curr_hash,
                    'checked_at': today_str,
                    'sample_text': clean_text[:500]
                }
        except Exception as e:
            errors.append({'url': url, 'error': str(e)})

    os.makedirs(watch_dir, exist_ok=True)
    with open(latest_file, 'w', encoding='utf-8') as f:
        json.dump(latest_data, f, indent=2)

    return {'status': 'ok', 'changed': changed_count, 'errors': errors}

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Watch official regulatory sources for changes.')
    parser.add_argument('--sources', default='sources.lock.json', help='Path to sources.lock.json')
    parser.add_argument('--watch-dir', default='watch', help='Directory for change records')
    args = parser.parse_args()
    
    res = run_watch(args.sources, args.watch_dir)
    print(json.dumps(res, indent=2))
    sys.exit(0)
