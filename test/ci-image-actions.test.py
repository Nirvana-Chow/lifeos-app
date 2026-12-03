import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import ci_image_actions as producer
from ci_image_bundle import Rejected

class ProducerTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory(prefix='lo-ops-ci-image-producer-');self.addCleanup(self.temp.cleanup)
  self.root=Path(self.temp.name).resolve();self.source=self.root/'source';self.source.mkdir()
  self.git('init','-q','-b','main');(self.source/'.github/workflows').mkdir(parents=True)
  self.workflow=b'name: synthetic-fixture-only\n';(self.source/'.github/workflows/ci.yml').write_bytes(self.workflow)
  self.git('add','.');self.git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','synthetic-source')
  self.sha=self.git('rev-parse','HEAD').decode().strip();self.output=self.root/'image-output'
  self.env=dict(GITHUB_ACTIONS='true',RUNNER_OS='Linux',RUNNER_ARCH='X64',GITHUB_EVENT_NAME='push',
   GITHUB_REF='refs/heads/main',GITHUB_REPOSITORY='Nirvana-Chow/lifeos-app',GITHUB_REPOSITORY_ID='1443243170',
   GITHUB_WORKFLOW_REF='Nirvana-Chow/lifeos-app/.github/workflows/ci.yml@refs/heads/main',
   GITHUB_SHA=self.sha,GITHUB_WORKFLOW_SHA=self.sha,GITHUB_RUN_ID='123',GITHUB_RUN_ATTEMPT='1',GH_TOKEN='synthetic-never-export')
 def git(self,*args):
  return subprocess.check_output(['git','--no-replace-objects','-C',str(self.source),*args],stderr=subprocess.DEVNULL,timeout=10)
 def export(self):
  image=dict(id='sha256:'+'f'*64,os='linux',architecture='amd64',runtimeUser='node',buildId='fixture-build',sourceTreeDigest='c'*64)
  with patch.object(producer,'metadata_for_image',return_value=image):
   return producer.export_from_actions(self.source,self.output,image['id'],self.env)
 def test_exact_main_identity_contains_no_credentials_or_other_repository(self):
  result=producer.actions_identity(self.env,self.sha,self.workflow)
  self.assertEqual(result['repository'],'Nirvana-Chow/lifeos-app')
  self.assertEqual(result['workflowSha256'],hashlib.sha256(self.workflow).hexdigest())
  self.assertNotIn('synthetic-never-export',str(result));self.assertNotIn('builderRepository',result)
 def test_each_untrusted_context_rejected(self):
  for field,value in dict(GITHUB_ACTIONS='false',RUNNER_OS='macOS',RUNNER_ARCH='ARM64',
   GITHUB_EVENT_NAME='pull_request',GITHUB_REF='refs/heads/feature',GITHUB_REPOSITORY='other/repository',
   GITHUB_REPOSITORY_ID='1',GITHUB_WORKFLOW_REF='Nirvana-Chow/lifeos-app/.github/workflows/other.yml@refs/heads/main',
   GITHUB_SHA='a'*40,GITHUB_WORKFLOW_SHA='b'*40,GITHUB_RUN_ID='0',GITHUB_RUN_ATTEMPT='0').items():
   with self.subTest(field=field),self.assertRaises(Rejected):
    producer.actions_identity({**self.env,field:value},self.sha,self.workflow)
 def test_clean_exact_git_source_exports_existing_image_once(self):
  with patch.object(producer,'export_image',return_value='c'*64) as export:
   self.assertEqual(self.export(),'c'*64)
   export.assert_called_once();args=export.call_args.args
   self.assertEqual(args[0],self.output);self.assertEqual(args[1]['sourceSha'],self.sha)
   self.assertEqual(args[2]['id'],'sha256:'+'f'*64);self.assertEqual(args[3],('docker',))
 def fake_docker(self,source_sha=None):
  cli=self.root/'fake-docker.py'
  metadata=dict(id='sha256:'+'f'*64,os='linux',architecture='amd64',runtimeUser='node',revision=self.sha)
  proof=dict(sourceSha=self.sha if source_sha is None else source_sha,sourceTreeDigest='c'*64,buildId='fixture-build')
  cli.write_text("import sys,json,gzip\nfrom pathlib import Path\n"+
   "p=Path("+repr(str(self.root))+")\n"+
   "with (p/'calls').open('a') as f:f.write(json.dumps(sys.argv[1:])+'\\n')\n"+
   "args=sys.argv[1:]\n"+
   "if args[:2]==['image','inspect']: print("+repr(json.dumps(metadata))+")\n"+
   "elif args[0]=='run': print("+repr(json.dumps(proof))+")\n"+
   "elif args[:2]==['image','save']: sys.stdout.buffer.write(b'synthetic-image-tar')\n"+
   "elif args[:2]==['image','load']: (p/'loaded').write_bytes(gzip.decompress(sys.stdin.buffer.read()))\n"+
   "else: sys.exit(77)\n")
  return (sys.executable,str(cli))
 def test_real_producer_transport_contract_exports_and_reloads_same_bytes(self):
  from ci_image_transport import load_image
  docker=self.fake_docker()
  receipt=producer.export_from_actions(self.source,self.output,'sha256:'+'f'*64,self.env,docker)
  identity=producer.actions_identity(self.env,self.sha,self.workflow)
  image=load_image(self.output,identity,receipt,docker)
  self.assertEqual(image['buildId'],'fixture-build');self.assertEqual((self.root/'loaded').read_bytes(),b'synthetic-image-tar')
  calls=[json.loads(row) for row in (self.root/'calls').read_text().splitlines()]
  self.assertEqual(sum(row[:2]==['image','save'] for row in calls),1)
  self.assertEqual(sum(row[:2]==['image','load'] for row in calls),1)
  self.assertFalse(any('build' in row for row in calls))
 def test_wrong_image_proof_stops_before_archive_export(self):
  docker=self.fake_docker(source_sha='a'*40)
  with self.assertRaises(Rejected):producer.export_from_actions(self.source,self.output,'sha256:'+'f'*64,self.env,docker)
  self.assertFalse(self.output.exists())
  calls=[json.loads(row) for row in (self.root/'calls').read_text().splitlines()]
  self.assertFalse(any(row[:2]==['image','save'] for row in calls))
 def test_dirty_workflow_rejected_before_export(self):
  (self.source/'.github/workflows/ci.yml').write_bytes(b'modified')
  with patch.object(producer,'export_image') as export:
   with self.assertRaises(Rejected):self.export()
   export.assert_not_called()
 def test_untracked_source_rejected_before_export(self):
  (self.source/'unexpected.ts').write_bytes(b'synthetic')
  with patch.object(producer,'export_image') as export:
   with self.assertRaises(Rejected):self.export()
   export.assert_not_called()
 def test_output_may_not_modify_source_tree(self):
  self.output=self.source/'image-output'
  with patch.object(producer,'export_image') as export:
   with self.assertRaises(Rejected):self.export()
   export.assert_not_called()
 def test_wrong_git_identity_rejected_before_export(self):
  self.env['GITHUB_SHA']='a'*40
  with patch.object(producer,'export_image') as export:
   with self.assertRaises(Rejected):self.export()
   export.assert_not_called()

if __name__=='__main__':unittest.main()
