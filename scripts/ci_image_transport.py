"""Export/import one receipt-bound image; never builds or starts a service.

Caller supplies a separately qualified canonical Actions receipt to load_image.
This helper does not select releases, authorize CI, change runtime config, run
migrations, prune Docker, or alter the active/rollback service. Imported images
must pass immutable ID, platform/user/revision and embedded source/Build ID
checks before the existing publisher may consider them for activation.
"""
import gzip
import hashlib
import json
import os
from pathlib import Path
import subprocess
from ci_image_bundle import Rejected, require, identity_valid, image_valid, write_manifest, open_verified_image

PROJECTION = ('{"id":{{json .Id}},"os":{{json .Os}},"architecture":{{json .Architecture}},'
              '"runtimeUser":{{json .Config.User}},"revision":{{json (index .Config.Labels "org.opencontainers.image.revision")}}}')
PROOF = ("const fs=require('node:fs');const p=JSON.parse(fs.readFileSync('/app/.image-source-proof.json','utf8'));"
         "console.log(JSON.stringify({sourceSha:p.sourceSha,sourceTreeDigest:p.sourceTreeDigest,"
         "buildId:fs.readFileSync('/app/.next/BUILD_ID','utf8').trim()}));")

def execute(args, **kwargs):
    try:
        result = subprocess.run(args, stderr=subprocess.DEVNULL, timeout=300, check=True, **kwargs)
        return result.stdout
    except (OSError, subprocess.SubprocessError):
        raise Rejected('CI_IMAGE_TRANSPORT_REJECTED') from None

def inspect_image(identity, image, docker=('docker',)):
    identity_valid(identity)
    image_valid(image)
    try:
        actual = json.loads(execute([*docker, 'image', 'inspect', '--format', PROJECTION, image['id']], stdout=subprocess.PIPE))
        require(actual == {key: image[key] for key in ['id', 'os', 'architecture', 'runtimeUser']} | {'revision': identity['sourceSha']})
        proof = json.loads(execute([*docker, 'run', '--rm', '--pull', 'never', '--network', 'none', '--read-only',
            '--pids-limit', '64', '--memory', '256m', '--cpus', '0.5', '--cap-drop', 'ALL',
            '--security-opt', 'no-new-privileges', '--entrypoint', 'node', image['id'], '-e', PROOF], stdout=subprocess.PIPE))
        require(proof == dict(sourceSha=identity['sourceSha'], sourceTreeDigest=image['sourceTreeDigest'], buildId=image['buildId']))
    except (ValueError, TypeError, KeyError):
        raise Rejected('CI_IMAGE_TRANSPORT_REJECTED') from None

def export_image(directory, identity, image, docker=('docker',)):
    """Actions-only export of an already built/checked image, without rebuilding."""
    inspect_image(identity, image, docker)
    root = Path(directory)
    root.mkdir(mode=0o700)  # Dedicated fresh output only; never overwrite a prior artifact.
    saver = compressor = None
    try:
        with (root/'image.tar.gz').open('xb') as output:
            compressor = subprocess.Popen(['gzip', '-n', '-1'], stdin=subprocess.PIPE, stdout=output, stderr=subprocess.DEVNULL)
            saver = subprocess.Popen([*docker, 'image', 'save', image['id']], stdout=compressor.stdin, stderr=subprocess.DEVNULL)
            compressor.stdin.close()
            require(saver.wait(timeout=300) == 0)
            require(compressor.wait(timeout=60) == 0)
            output.flush()
            os.fsync(output.fileno())
        write_manifest(root, identity, image)
        return hashlib.sha256((root/'manifest.json').read_bytes()).hexdigest()
    except (OSError, subprocess.SubprocessError):
        raise Rejected('CI_IMAGE_TRANSPORT_REJECTED') from None
    finally:
        for process in [saver, compressor]:
            if process is not None and process.poll() is None:
                process.kill()
                process.wait()
        # Keep failed dedicated output as evidence, without a valid manifest.
        # Never delete/prune unrelated images, files, containers or volumes here.

def load_image(directory, expected, manifest_sha256, docker=('docker',)):
    """Validate before Docker sees bytes; verify the same immutable image after load."""
    with open_verified_image(directory, expected, manifest_sha256) as (image, archive):
        execute([*docker, 'image', 'load'], stdin=archive, stdout=subprocess.DEVNULL)
    inspect_image(expected, image, docker)
    return image
