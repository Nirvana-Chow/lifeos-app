"""Single-repository Actions/export and trusted-receiver image envelope.

This module grants NO deployment authority and runs NO commands. The caller must
independently qualify repository, workflow digest, successful run/attempt, exact
main/push source and GitHub artifact provenance. manifest_sha256 is from
that trusted receipt, NOT from this bundle. Download into a private directory
with trusted ancestors; do not allow another writer during verification/load.
The yielded descriptor, not a reopened pathname, is the input to docker load.
"""
from contextlib import contextmanager, ExitStack
import hashlib
import json
import os
from pathlib import Path
import re
import stat

MAX_IMAGE_BYTES = 1536 * 1024 * 1024
MAX_MANIFEST_BYTES = 65536
MAX_CUSTODY_BYTES = 65536
# V1 was an unshipped dual-repository experiment; never reinterpret its claims.
FORMAT = 'lifeos-ci-image-v2'
CUSTODY_FORMAT = 'lifeos-ci-image-custody-v1'
IDENTITY_KEYS = {'repository', 'repositoryId', 'sourceSha', 'runId', 'runAttempt',
                 'workflowId', 'workflowPath', 'workflowSha256'}
IMAGE_KEYS = {'id', 'os', 'architecture', 'runtimeUser', 'buildId', 'sourceTreeDigest'}

class Rejected(Exception):
    """Fixed diagnostic; never disclose source/runtime inputs."""

def require(condition):
    if not condition:
        raise Rejected('CI_IMAGE_BUNDLE_REJECTED')

def matches(pattern, value):
    return type(value) is str and re.fullmatch(pattern, value) is not None

def identity_valid(value):
    require(type(value) is dict and set(value) == IDENTITY_KEYS)
    require(value['repository'] == 'Nirvana-Chow/lifeos-app')
    require(type(value['repositoryId']) is int and value['repositoryId'] == 1443243170)
    require(type(value['workflowId']) is int and value['workflowId'] == 404768741)
    require(value['workflowPath'] == '.github/workflows/ci.yml')
    require(matches('[0-9a-f]{40}', value['sourceSha']))
    for key in ['runId', 'runAttempt']:
        require(matches('[1-9][0-9]{0,19}', value[key]))
    require(matches('[0-9a-f]{64}', value['workflowSha256']))

def image_valid(value):
    require(type(value) is dict and set(value) == IMAGE_KEYS)
    require(value['os'] == 'linux' and value['architecture'] == 'amd64' and value['runtimeUser'] == 'node')
    require(matches('sha256:[0-9a-f]{64}', value['id']))
    require(matches('[A-Za-z0-9_-]{1,200}', value['buildId']))
    require(matches('[0-9a-f]{64}', value['sourceTreeDigest']))

def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result)
        result[key] = value
    return result

def snapshot(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_nlink)

def digest(stream):
    value = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b''):
        value.update(block)
    return value.hexdigest()

def open_member(directory_fd, name, limit):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_fd)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 < info.st_size <= limit)
        return os.fdopen(fd, 'rb')
    except BaseException:
        os.close(fd)
        raise

@contextmanager
def open_verified_image(directory, expected, manifest_sha256):
    """Yield (image metadata, verified open archive), without Docker or extraction."""
    stack = ExitStack()
    try:
        identity_valid(expected)
        require(matches('[0-9a-f]{64}', manifest_sha256))
        directory_fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        stack.callback(os.close, directory_fd)
        info = os.fstat(directory_fd)
        require(info.st_uid == os.geteuid() and not stat.S_IMODE(info.st_mode) & 0o077)
        manifest_stream = stack.enter_context(open_member(directory_fd, 'manifest.json', MAX_MANIFEST_BYTES))
        raw = manifest_stream.read(MAX_MANIFEST_BYTES + 1)
        require(hashlib.sha256(raw).hexdigest() == manifest_sha256)
        manifest = json.loads(raw, object_pairs_hook=unique_object)
        require(type(manifest) is dict and set(manifest) == {'format', 'identity', 'image', 'artifact'})
        identity_valid(manifest['identity'])
        require(manifest['format'] == FORMAT and manifest['identity'] == expected)
        image_valid(manifest['image'])
        artifact = manifest['artifact']
        require(type(artifact) is dict and set(artifact) == {'file', 'format', 'bytes', 'sha256'})
        require(artifact['file'] == 'image.tar.gz' and artifact['format'] == 'docker-save+gzip')
        require(type(artifact['bytes']) is int and 0 < artifact['bytes'] <= MAX_IMAGE_BYTES)
        require(matches('[0-9a-f]{64}', artifact['sha256']))
        stream = stack.enter_context(open_member(directory_fd, 'image.tar.gz', MAX_IMAGE_BYTES))
        before = os.fstat(stream.fileno())
        require(before.st_size == artifact['bytes'] and digest(stream) == artifact['sha256'])
        require(snapshot(before) == snapshot(os.fstat(stream.fileno())))
        stream.seek(0)
    except (OSError, ValueError, TypeError, KeyError, RecursionError):
        stack.close()
        raise Rejected('CI_IMAGE_BUNDLE_REJECTED') from None
    except BaseException:
        stack.close()
        raise
    try:
        yield manifest['image'], stream
    finally:
        stack.close()

def validate_custody_artifact(artifact, name):
    require(type(artifact) is dict and set(artifact) == {'id', 'name', 'digest', 'bytes'})
    require(artifact['name'] == name and matches('sha256:[0-9a-f]{64}', artifact['digest']))
    for key in ('id', 'bytes'):
        # Match the producer's JavaScript safe integer contract.
        require(type(artifact[key]) is int and 0 < artifact[key] < 2**53)

@contextmanager
def open_verified_image_with_custody(directory, *, expected, expected_artifact, custody):
    """Bind authenticated Actions custody bytes to an already staged image.

    The receiver qualifies the exact run and authenticates the custody download.
    It supplies expected_artifact (id, name, digest, bytes) from independent
    GitHub metadata and verifies the downloaded image ZIP against those values
    before staging it. Site authorization stays with the receiver.
    """
    identity_valid(expected)
    name = '-'.join([FORMAT, expected['sourceSha'], expected['runId'], expected['runAttempt']])
    validate_custody_artifact(expected_artifact, name)
    require(type(custody) is bytes and 0 < len(custody) <= MAX_CUSTODY_BYTES)
    try:
        receipt = json.loads(custody.decode('utf-8'), object_pairs_hook=unique_object)
    except (ValueError, RecursionError):
        raise Rejected('CI_IMAGE_BUNDLE_REJECTED') from None
    require(type(receipt) is dict and set(receipt) == {
        'format', 'identity', 'event', 'ref', 'artifact', 'manifestSha256', 'image', 'deploymentAuthorization',
    })
    require(receipt['format'] == CUSTODY_FORMAT and receipt['event'] == 'push'
            and receipt['ref'] == 'refs/heads/main' and receipt['deploymentAuthorization'] == 'none')
    identity_valid(receipt['identity'])
    require(receipt['identity'] == expected)
    validate_custody_artifact(receipt['artifact'], name)
    require(receipt['artifact'] == expected_artifact)
    with open_verified_image(directory, expected, receipt['manifestSha256']) as (image, stream):
        require(receipt['image'] == {key: image[key] for key in ('id', 'buildId')})
        yield image, stream

def write_manifest(directory, identity, image):
    """Called after CI export; emits data only, never self-authorizes a release."""
    identity_valid(identity)
    image_valid(image)
    directory = Path(directory)
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        with open_member(fd, 'image.tar.gz', MAX_IMAGE_BYTES) as stream:
            before = os.fstat(stream.fileno())
            checksum = digest(stream)
            require(snapshot(before) == snapshot(os.fstat(stream.fileno())))
        result = dict(format=FORMAT, identity=identity, image=image,
            artifact=dict(file='image.tar.gz', format='docker-save+gzip', bytes=before.st_size, sha256=checksum))
        raw = (json.dumps(result, sort_keys=True, separators=(',', ':')) + '\n').encode()
        output = os.open('manifest.json', os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
        with os.fdopen(output, 'wb') as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        return result
    finally:
        os.close(fd)
