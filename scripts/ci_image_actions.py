"""Export an already-qualified image from this repository's fixed-main Actions run.

This is an unprivileged producer, NOT a successful-CI or deployment attestation.
Caller runs the compiled checks first. The receiver independently rechecks the
completed run/attempt, mandatory jobs, workflow pin and authenticated artifact.
"""
import hashlib
import json
import os
from pathlib import Path
import subprocess
from ci_image_bundle import Rejected, identity_valid, image_valid, matches, require
from ci_image_transport import export_image, execute, PROJECTION, PROOF


def actions_identity(env, source_sha, workflow_bytes):
    require(env.get('GITHUB_ACTIONS')=='true' and env.get('RUNNER_OS')=='Linux' and env.get('RUNNER_ARCH')=='X64')
    require(env.get('GITHUB_EVENT_NAME')=='push' and env.get('GITHUB_REF')=='refs/heads/main')
    require(env.get('GITHUB_REPOSITORY')=='Nirvana-Chow/lifeos-app' and env.get('GITHUB_REPOSITORY_ID')=='1443243170')
    require(env.get('GITHUB_WORKFLOW_REF')=='Nirvana-Chow/lifeos-app/.github/workflows/ci.yml@refs/heads/main')
    require(env.get('GITHUB_SHA')==source_sha==env.get('GITHUB_WORKFLOW_SHA'))
    identity=dict(repository='Nirvana-Chow/lifeos-app',repositoryId=1443243170,sourceSha=source_sha,
        runId=env.get('GITHUB_RUN_ID'),runAttempt=env.get('GITHUB_RUN_ATTEMPT'),workflowId=404768741,
        workflowPath='.github/workflows/ci.yml',workflowSha256=hashlib.sha256(workflow_bytes).hexdigest())
    identity_valid(identity)
    return identity


def metadata_for_image(identity, image_id, docker):
    require(matches('sha256:[0-9a-f]{64}',image_id))
    actual=json.loads(execute([*docker,'image','inspect','--format',PROJECTION,image_id],stdout=subprocess.PIPE))
    require(type(actual) is dict and set(actual)=={'id','os','architecture','runtimeUser','revision'})
    require(actual['id']==image_id and actual['revision']==identity['sourceSha'])
    proof=json.loads(execute([*docker,'run','--rm','--pull','never','--network','none','--read-only',
        '--pids-limit','64','--memory','256m','--cpus','0.5','--cap-drop','ALL',
        '--security-opt','no-new-privileges','--entrypoint','node',image_id,'-e',PROOF],stdout=subprocess.PIPE))
    require(type(proof) is dict and set(proof)=={'sourceSha','sourceTreeDigest','buildId'})
    require(proof['sourceSha']==identity['sourceSha'])
    image={key:actual[key] for key in ['id','os','architecture','runtimeUser']}
    image.update(buildId=proof['buildId'],sourceTreeDigest=proof['sourceTreeDigest']);image_valid(image)
    return image


def export_from_actions(source, output, image_id, env=None, docker=('docker',)):
    source=Path(source).resolve(strict=True);output=Path(output).resolve()
    require(source!=output and source not in output.parents)
    def git(*args):
        return subprocess.check_output(['git','--no-replace-objects','-C',str(source),*args],stderr=subprocess.DEVNULL,timeout=30)
    sha=git('rev-parse','HEAD').decode().strip()
    require(Path(git('rev-parse','--show-toplevel').decode().strip()).resolve()==source)
    require(not git('status','--porcelain=v1','--untracked-files=all').strip())
    workflow=git('show',sha+':.github/workflows/ci.yml')
    identity=actions_identity(dict(os.environ) if env is None else env,sha,workflow)
    image=metadata_for_image(identity,image_id,docker)
    return export_image(output,identity,image,docker)


if __name__=='__main__':
    import argparse
    parser=argparse.ArgumentParser();parser.add_argument('--source',required=True)
    parser.add_argument('--output',required=True);parser.add_argument('--image-id',required=True)
    args=parser.parse_args()
    try:
        checksum=export_from_actions(args.source,args.output,args.image_id)
        print('CI_IMAGE_MANIFEST_SHA256='+checksum)
    except (Rejected,OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
        raise SystemExit('CI_IMAGE_ACTIONS_REJECTED') from None
