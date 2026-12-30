"""Reject unexpected changes in a scheduled AI-generated website proposal."""

import subprocess
import sys


ALLOWED = {
    'deploy/pages/index.html',
    'deploy/pages/products.html',
    'deploy/pages/about.html',
    'deploy/pages/contact.html',
    'deploy/pages/guard-app.html',
    'deploy/pages/guard-app.js',
    'deploy/pages/site-assistant.js',
    'deploy/pages/guard-app.css',
}


def changed_files():
    result = subprocess.check_output(
        ['git', 'status', '--porcelain', '-z'], text=True
    )
    return [entry[3:] for entry in result.split('\0') if entry]


def main():
    modified = changed_files()
    unexpected = [path for path in modified if path not in ALLOWED]
    if unexpected:
        sys.exit(f'Agent attempted changes outside the allowed pages: {unexpected}')
    # Reject deleted files and large rewrites before inspecting individual lines.
    # A proposal should never silently replace an entire public page.
    for path in modified:
        from pathlib import Path
        if not Path(path).is_file():
            sys.exit(f'Agent attempted to delete a file: {path}')
    if modified:
        stats = subprocess.check_output(
            ['git', 'diff', '--numstat', '--', *modified], text=True
        )
        for line in stats.splitlines():
            added, deleted, path = line.split('\t', 2)
            if added == '-' or deleted == '-':
                sys.exit(f'Agent attempted a binary change: {path}')
            if int(deleted) > 40 or int(added) + int(deleted) > 100:
                sys.exit(f'Agent proposal exceeds small-edit budget: {path}')

    html = [path for path in modified if path.endswith('.html')]
    diff = subprocess.check_output(['git', 'diff', '--unified=0', '--', *html], text=True) if html else ''
    for line in diff.splitlines():
        if line.startswith(('+++', '---', '@@', 'diff ', 'index ', '\\')):
            continue
        if line.startswith(('+', '-')):
            content = line[1:]
            # Restrict changes to plain prose / accessibility copy; reject markup edits.
            if '<' in content or '>' in content or 'javascript:' in content.lower():
                sys.exit('Agent proposed an HTML markup change; human review needed before proceeding.')
    print(f'Agent file scope accepted: {modified}')


if __name__ == '__main__':
    main()
