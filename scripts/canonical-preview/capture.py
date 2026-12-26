#!/usr/bin/env python3
"""Read-only snapshot capture. Default is Master only; --complete needs lane release."""
import argparse, datetime, hashlib, json, os, pathlib, subprocess, sys, urllib.parse, urllib.request

ARCHIVE = pathlib.Path('/Users/mimen/.local/state/migration-deletions/final-20261018/C')
HUMANS = pathlib.Path(__file__).with_name('auf-humans.ts')


def validate_https_endpoint(url):
    endpoint = (url or '').strip()
    parsed = urllib.parse.urlparse(endpoint)
    if parsed.scheme != 'https' or not parsed.netloc:
        raise RuntimeError('Read URL must be an https:// endpoint')
    return endpoint


def cli(args):
    result = subprocess.run(['bunx', 'convex', *args], env=dict(os.environ), capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError('Read-only Convex command failed; raw output withheld')
    return result.stdout


def save(path, value):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as stream:
        json.dump(value, stream)
        stream.write('\n')
    os.chmod(path, 0o600)


def table(name):
    cursor, rows = None, []
    for _ in range(1000):
        query = 'return await ctx.db.query(' + json.dumps(name) + ').paginate({cursor:' + json.dumps(cursor) + ',numItems:500});'
        page = json.loads(cli(['run', '--inline-query', query, '--typecheck', 'disable', '--codegen', 'disable']))
        rows.extend(page['page'])
        if page['isDone']:
            return rows
        cursor = page['continueCursor']
    raise RuntimeError('Read pagination safety limit exceeded')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise RuntimeError('Redirect denied')


def request(url, endpoint, token, body=None):
    expected = validate_https_endpoint(endpoint)
    if url != expected:
        raise RuntimeError('Read URL denied')
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'}, method='POST' if data else 'GET')
    with urllib.request.build_opener(NoRedirect).open(req, timeout=60) as response:
        return json.load(response)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--complete', action='store_true')
    parser.add_argument('--airtable-lane-released', action='store_true')
    args = parser.parse_args()
    # Deployment names come from the caller's environment so they stay out of the repository.
    if 'CONVEX_DEPLOYMENT' not in os.environ:
        sys.exit('Set CONVEX_DEPLOYMENT to the Master DB deployment')
    if args.complete and not args.airtable_lane_released:
        raise RuntimeError('Airtable lane release required')
    endpoint = None
    if args.complete:
        if 'AUF_CANONICAL_CONTACT_READ_URL' not in os.environ:
            sys.exit('Set AUF_CANONICAL_CONTACT_READ_URL to the https:// canonical contact read endpoint')
        endpoint = validate_https_endpoint(os.environ['AUF_CANONICAL_CONTACT_READ_URL'])
    started = datetime.datetime.now(datetime.timezone.utc).isoformat()
    root = ARCHIVE / ('master-preview-' + datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ'))
    root.mkdir(mode=0o700)
    data = {'people': table('people'), 'identities': table('identities'), 'complete': False}
    save(root / 'round2-master-db-preview-master.json', data)
    if args.complete:
        # Existing deployment credentials only; captured in memory, never logged.
        token = cli(['env', 'get', 'AUF_CANONICAL_CONTACT_READ_TOKEN']).strip()
        auf = {name: cli(['env', 'get', name]).strip() for name in ['AUF_CONVEX_URL', 'AUF_COMMA_JWT_PRIVATE_KEY']}
        # AUF commaIdentity:humans, paged by the helper on Comma's own key; stdout is the rows only.
        result = subprocess.run(['bun', str(HUMANS)], env={**os.environ, **auf}, capture_output=True, text=True)
        if result.returncode:
            raise RuntimeError('AUF Humans read failed; raw output withheld')
        records = json.loads(result.stdout)
        human_ids = list(dict.fromkeys([r['id'] for r in records] + [p['airtable_human_id'] for p in data['people'] if p.get('airtable_human_id')] + [r['source_contact_id'] for r in data['identities'] if r['source'] == 'airtable_human' and r.get('source_contact_id')]))
        snapshot = {'contacts': [], 'resolutions': []}
        for start in range(0, len(human_ids), 100):
            page = request(endpoint, endpoint, token, {'humanIds': human_ids[start:start + 100]})
            for key in snapshot:
                snapshot[key].extend(page[key])
        data.update(records=records, canonical=snapshot, complete=True)
        save(root / 'round2-master-db-preview-input.json', data)
    receipt = {'startedAt': started, 'finishedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'complete': data['complete'], 'people': len(data['people']), 'identities': len(data['identities']), 'records': len(data.get('records', [])), 'liveWrites': 0, 'transactionallyFrozen': False, 'candidate': subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip(), 'inputSha256': hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()}
    save(root / 'round2-master-db-preview-capture-receipt.json', receipt)
    print(json.dumps({**receipt, 'archiveDirectory': str(root)}))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('Read-only capture failed; error details withheld to avoid contact/credential output', file=sys.stderr)
        sys.exit(1)
