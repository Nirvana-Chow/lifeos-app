"""Subprocess transport contract using a fake Docker CLI; never contacts a daemon."""
import gzip
import json
from pathlib import Path
import sys
import tempfile
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
import ci_image_transport as transport

class TransportTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.identity = dict(repository='Nirvana-Chow/lifeos-app', sourceSha='a'*40,
            repositoryId=1443243170, runId='123', runAttempt='1',
            workflowId=404768741, workflowPath='.github/workflows/ci.yml', workflowSha256='b'*64)
        self.image = dict(id='sha256:'+'d'*64, os='linux', architecture='amd64', runtimeUser='node',
            buildId='fixture-build', sourceTreeDigest='e'*64)
        self.output = self.root/'export'
        self.log = self.root/'calls'
        self.cli = self.root/'fake-docker.py'
        metadata = {key:self.image[key] for key in ['id','os','architecture','runtimeUser']}
        metadata['revision'] = self.identity['sourceSha']
        proof = dict(sourceSha=self.identity['sourceSha'], sourceTreeDigest=self.image['sourceTreeDigest'], buildId=self.image['buildId'])
        self.cli.write_text("import sys,json,gzip\nfrom pathlib import Path\n"
            + "p=Path("+repr(str(self.root))+")\n"
            + "with (p/'calls').open('a') as f:f.write(json.dumps(sys.argv[1:])+'\\n')\n"
            + "args=sys.argv[1:]\n"
            + "if args[:2]==['image','inspect']: print("+repr(json.dumps(metadata))+")\n"
            + "elif args[0]=='run': print("+repr(json.dumps(proof))+")\n"
            + "elif args[:2]==['image','save']: sys.stdout.buffer.write(b'synthetic-image-tar')\n"
            + "elif args[:2]==['image','load']: (p/'loaded').write_bytes(gzip.decompress(sys.stdin.buffer.read()))\n"
            + "else: sys.exit(77)\n")
        self.docker = (sys.executable, str(self.cli))

    def export(self):
        return transport.export_image(self.output, self.identity, self.image, self.docker)

    def test_export_and_import_without_any_build_command(self):
        receipt = self.export()
        result = transport.load_image(self.output, self.identity, receipt, self.docker)
        self.assertEqual(result, self.image)
        self.assertEqual((self.root/'loaded').read_bytes(), b'synthetic-image-tar')
        calls = [json.loads(line) for line in self.log.read_text().splitlines()]
        self.assertEqual(sum(row[:2]==['image','save'] for row in calls), 1)
        self.assertEqual(sum(row[:2]==['image','load'] for row in calls), 1)
        self.assertFalse(any('build' in row or 'prune' in row for row in calls))

    def test_corrupt_archive_is_rejected_before_any_docker_call(self):
        receipt = self.export()
        before = self.log.read_text()
        (self.output/'image.tar.gz').write_bytes(b'corrupt')
        with self.assertRaises(transport.Rejected):
            transport.load_image(self.output, self.identity, receipt, self.docker)
        self.assertEqual(self.log.read_text(), before)
        self.assertFalse((self.root/'loaded').exists())

    def test_loaded_metadata_mismatch_fails_without_rebuild(self):
        receipt = self.export()
        code = self.cli.read_text().replace("fixture-build", "wrong-build")
        self.cli.write_text(code)
        with self.assertRaises(transport.Rejected):
            transport.load_image(self.output, self.identity, receipt, self.docker)
        self.assertNotIn('"build"', self.log.read_text())

    def test_failed_save_does_not_emit_manifest_or_fallback_build(self):
        code = self.cli.read_text().replace("sys.stdout.buffer.write(b'synthetic-image-tar')", "sys.exit(17)")
        self.cli.write_text(code)
        with self.assertRaises(transport.Rejected): self.export()
        self.assertFalse((self.output/'manifest.json').exists())
        self.assertNotIn('"build"', self.log.read_text())

    def test_failed_load_does_not_inspect_or_run_or_build(self):
        receipt = self.export()
        code = self.cli.read_text().replace("(p/'loaded').write_bytes(gzip.decompress(sys.stdin.buffer.read()))", "sys.exit(17)")
        self.cli.write_text(code)
        before = len(self.log.read_text().splitlines())
        with self.assertRaises(transport.Rejected):
            transport.load_image(self.output, self.identity, receipt, self.docker)
        after = [json.loads(line) for line in self.log.read_text().splitlines()[before:]]
        self.assertEqual(after, [['image', 'load']])

    def test_export_rejects_wrong_runtime_before_saving(self):
        self.cli.write_text(self.cli.read_text().replace('amd64', 'arm64'))
        with self.assertRaises(transport.Rejected): self.export()
        self.assertFalse(self.output.exists())

    def test_export_never_overwrites_existing_release_directory(self):
        receipt = self.export()
        original = (self.output/'manifest.json').read_bytes()
        with self.assertRaises(FileExistsError): self.export()
        self.assertEqual((self.output/'manifest.json').read_bytes(), original)

if __name__ == '__main__': unittest.main()
