"""Offline evaluation only. Receives already-redacted evidence, never opens files."""
from datetime import datetime, timezone
import json
import sys
from math import isfinite

def number(x):
    return type(x) is int and abs(x) < 2 ** 64 or (type(x) is float and isfinite(x))

def age(ref, t):
    try:
        dt = datetime.fromisoformat(t.replace('Z', '+00:00'))
        if not dt.tzinfo or not ref.tzinfo:
            return None
        seconds = (ref - dt).total_seconds()
        return seconds if seconds >= 0 else None
    except (AttributeError, TypeError, ValueError, OverflowError):
        return None

def evaluate(samples, proof, now):
    warnings = []
    unknown = []
    trends = {}
    if type(samples) != list or type(proof) != dict or (not isinstance(now, datetime)) or (now.tzinfo is None):
        return dict(status='UNKNOWN', warnings=[], missing=['invalid-input'], availableChangePoints={})
    if len(samples) > 1440:
        return dict(status='UNKNOWN', warnings=[], missing=['sample-limit'], availableChangePoints={})
    for asset in ['backup', 'offsite', 'calendar', 'proxy', 'jobs', 'singleWriter', 'rollback', 'coldStart']:
        event = proof.get(asset)
        maximum = 30 * 3600 if asset in ('backup', 'offsite') else 900
        if type(event) != dict or type(event.get('ok')) != bool:
            unknown.append(asset)
            continue
        if asset in ('calendar', 'proxy', 'jobs') and any((event.get(k) != proof.get(k) for k in ('release', 'volume', 'policy'))):
            warnings.append(asset + '.identity')
        if asset in ('backup', 'offsite') and event.get('release') != proof.get('release'):
            warnings.append(asset + '.release')
        if asset in ('backup', 'offsite') and event.get('volume') != proof.get('volume'):
            warnings.append(asset + '.volume')
        if asset in ('backup', 'offsite') and event.get('policy') != proof.get('policy'):
            warnings.append(asset + '.policy')
        if not event['ok']:
            warnings.append(asset + '.failure')
        elapsed = age(now, event.get('observedAt'))
        if elapsed is None:
            unknown.append(asset + '.time')
        elif elapsed > maximum:
            warnings.append(asset + '.stale')
        if asset in ('backup', 'offsite') and event.get('verified') is not True:
            unknown.append(asset + '.integrity')
        if asset in ('rollback', 'coldStart', 'singleWriter'):
            for key in ('release', 'volume', 'policy'):
                expected = proof.get(key)
                if type(expected) != str or not expected.strip() or expected != event.get(key):
                    warnings.append(asset + '.' + key)
    primary = proof.get('backup')
    remote = proof.get('offsite')
    if type(primary) == dict and type(remote) == dict:
        if type(primary.get('snapshot')) != str or not primary.get('snapshot', '').strip() or primary.get('snapshot') != remote.get('snapshot'):
            unknown.append('offsite.snapshot')
        if any((type(v) != str or not v.strip() for v in (primary.get('location'), remote.get('location')))) or remote['location'].strip() == primary['location'].strip():
            unknown.append('offsite.location')
    points = []
    for row in samples:
        if type(row) != dict:
            unknown.append('sample')
            continue
        delta = age(now, row.get('observedAt'))
        if delta is None or (points and delta >= points[-1][0]):
            unknown.append('sample.order')
            continue
        if points and points[-1][0] - delta > 900:
            unknown.append('sample.gap')
        filesystem = row.get('filesystem')
        inodes = filesystem.get('availableInodes') if type(filesystem) is dict else None
        if type(inodes) is not int or not 0 <= inodes < 2 ** 64:
            unknown.append('inodes')
        elif inodes == 0:
            warnings.append('inodes.exhausted')
        ratios = []
        for (key, total, free) in [('filesystem', 'totalBytes', 'availableBytes'), ('memoryBytes', 'MemTotal', 'MemAvailable')]:
            resource = row.get(key)
            if type(resource) != dict:
                resource = {}
            size = resource.get(total)
            available = resource.get(free)
            if not number(size) or not number(available) or size <= 0 or (not 0 <= available <= size):
                unknown.append(key)
                ratios.append(None)
                continue
            ratios.append(available / size)
        points.append((delta, *ratios))
    if not points or points[-1][0] > 900:
        unknown.append('resources.stale')
    if len(points) < 2:
        unknown.append('resources.trend')
    if points:
        for (i, label) in enumerate(['disk', 'memory'], 1):
            current = points[-1][i]
            if current is not None and current < 0.15:
                warnings.append(label + '.low')
            if len(points) > 1 and current is not None and (points[0][i] is not None):
                trends[label] = round(100 * (current - points[0][i]), 3)
    return dict(status='WARN' if warnings else 'UNKNOWN' if unknown else 'OK', warnings=sorted(set(warnings)), missing=sorted(set(unknown)), availableChangePoints=trends)

def unique(pairs):
    value = {}
    for (key, item) in pairs:
        if key in value:
            raise ValueError()
        value[key] = item
    return value

def main():
    try:
        raw = sys.stdin.buffer.read(1048577)
        if len(raw) > 1048576:
            raise ValueError
        data = json.loads(raw.decode('utf-8'), object_pairs_hook=unique)
        result = evaluate(data['samples'], data['proof'], datetime.now(timezone.utc))
    except (ValueError, TypeError, KeyError, RecursionError, OverflowError):
        result = {'status': 'UNKNOWN', 'missing': ['invalid-input']}
    print(json.dumps(result, allow_nan=False))
    return {'OK': 0, 'WARN': 1, 'UNKNOWN': 2}[result['status']]
if __name__ == '__main__':
    sys.exit(main())
