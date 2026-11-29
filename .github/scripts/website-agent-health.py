"""Credential-free, bounded public availability check for the Cellar sites."""

import json
import sys
import time
from urllib.request import Request, urlopen


PAGES = (
    'https://cellar-csv.vercel.app/',
    'https://cellar-csv.vercel.app/products.html',
    'https://cellar-csv.vercel.app/guard-app.html',
    'https://cellar-csv.vercel.app/manual.html',
    'https://cellar-csv.vercel.app/contact.html',
)


def check(url):
    failure = ''
    for attempt in range(2):
        try:
            with urlopen(Request(url, headers={'User-Agent': 'CellarSiteHealth/1.0'}), timeout=12) as response:
                body = response.read(128_000).decode('utf-8', 'replace')
                if response.status != 200 or 'Cellar' not in body or '<html' not in body.lower():
                    raise ValueError('Unexpected response or missing Cellar HTML')
                return {'url': url, 'ok': True, 'status': response.status}
        except Exception as exc:
            failure = f'{type(exc).__name__}: {exc}'[:180]
            if attempt == 0:
                time.sleep(2)
    return {'url': url, 'ok': False, 'error': failure}


def main():
    results = [check(url) for url in PAGES]
    print(json.dumps(results, indent=2))
    failed = [result['url'] for result in results if not result['ok']]
    if failed:
        sys.exit(f'Cellar public pages did not pass availability checks: {failed}')


if __name__ == '__main__':
    main()
