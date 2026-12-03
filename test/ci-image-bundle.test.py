"""Synthetic tests only: no Docker daemon, network or production inputs."""
import importlib.util
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('bundle', Path(__file__).resolve().parents[1] / 'scripts/ci_image_bundle.py')
bundle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bundle)

class BundleTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.expected = dict(repository='Nirvana-Chow/lifeos-app', sourceSha='a'*40,
            repositoryId=1443243170, runId='123', runAttempt='1',
            workflowId=404768741, workflowPath='.github/workflows/ci.yml', workflowSha256='b'*64)
        self.image = dict(id='sha256:'+'d'*64, os='linux', architecture='amd64',
            runtimeUser='node', buildId='fixture-build', sourceTreeDigest='e'*64)
        (self.root/'image.tar.gz').write_bytes(b'synthetic-docker-save-archive')
        self.manifest = bundle.write_manifest(self.root, self.expected, self.image)
        self.receipt = hashlib.sha256((self.root/'manifest.json').read_bytes()).hexdigest()

    def open(self, **kwargs):
        return bundle.open_verified_image(self.root, kwargs.get('expected', self.expected), kwargs.get('digest', self.receipt))

    def test_matching_receipt_yields_already_verified_descriptor(self):
        with self.open() as (image, stream):
            self.assertEqual(image, self.image)
            self.assertEqual(stream.read(), b'synthetic-docker-save-archive')

    def test_each_identity_mismatch_fails(self):
        for field in self.expected:
            with self.subTest(field=field):
                expected = {**self.expected, field: 'wrong'}
                with self.assertRaises(bundle.Rejected):
                    with self.open(expected=expected): pass

    def test_legacy_dual_repository_identity_is_not_accepted(self):
        for extra in [dict(builderRepository='Nirvana-Chow/lifeos-web'),
                      dict(builderSha='f'*40), dict(builderRunId='456'),
                      dict(builderRunAttempt='2'), dict(builderWorkflowSha256='c'*64),
                      dict(overlaySha256='c'*64)]:
            with self.subTest(fields=list(extra)), self.assertRaises(bundle.Rejected):
                bundle.identity_valid({**self.expected, **extra})

    def test_legacy_format_is_rejected_even_with_correct_external_digest(self):
        path = self.root/'manifest.json'
        raw = path.read_bytes().replace(b'lifeos-ci-image-v2', b'lifeos-ci-image-v1')
        self.assertNotEqual(raw, path.read_bytes())
        path.write_bytes(raw)
        with self.assertRaises(bundle.Rejected):
            with self.open(digest=hashlib.sha256(raw).hexdigest()): pass

    def test_repository_workflow_and_scalar_types_are_exact(self):
        for change in [dict(repository='Nirvana-Chow/lifeos-web'), dict(repositoryId=True),
                       dict(repositoryId=[1443243170]), dict(workflowId=True),
                       dict(workflowId=[404768741]), dict(workflowPath=['.github/workflows/ci.yml']),
                       dict(workflowPath='.github/workflows/other.yml'), dict(runId=True),
                       dict(runAttempt='0'), dict(sourceSha=['a'*40]), dict(workflowSha256=['b'*64])]:
            with self.subTest(fields=list(change)), self.assertRaises(bundle.Rejected):
                bundle.identity_valid({**self.expected, **change})

    def test_manifest_numeric_identity_cannot_use_float_equality(self):
        path = self.root/'manifest.json'
        original = path.read_bytes()
        for field in ['repositoryId', 'workflowId']:
            manifest = json.loads(original)
            manifest['identity'][field] = float(manifest['identity'][field])
            raw = json.dumps(manifest).encode()
            path.write_bytes(raw)
            with self.subTest(field=field), self.assertRaises(bundle.Rejected):
                with self.open(digest=hashlib.sha256(raw).hexdigest()): pass

    def test_well_formed_source_identity_changes_still_reject(self):
        for change in [dict(sourceSha='f'*40), dict(runId='124'), dict(runAttempt='2'),
                       dict(workflowSha256='c'*64)]:
            with self.subTest(fields=list(change)), self.assertRaises(bundle.Rejected):
                with self.open(expected={**self.expected, **change}): pass

    def test_tampered_archive_fails(self):
        (self.root/'image.tar.gz').write_bytes(b'tampered')
        with self.assertRaises(bundle.Rejected):
            with self.open(): pass

    def test_manifest_requires_external_digest(self):
        with self.assertRaises(bundle.Rejected):
            with self.open(digest='f'*64): pass

    def test_symlink_archive_fails_even_when_contents_match(self):
        (self.root/'image.tar.gz').rename(self.root/'real')
        (self.root/'image.tar.gz').symlink_to(self.root/'real')
        with self.assertRaises(bundle.Rejected):
            with self.open(): pass

    def test_wrong_architecture_and_unknown_fields_fail(self):
        for change in [dict(architecture='arm64'), dict(extra='forbidden')]:
            with self.subTest(change=change), self.assertRaises(bundle.Rejected):
                bundle.write_manifest(self.root, self.expected, {**self.image, **change})

    def test_duplicate_manifest_key_fails_with_correct_external_digest(self):
        raw = (self.root/'manifest.json').read_bytes()
        raw = raw.replace(b'{', b'{"format":"duplicate",', 1)
        (self.root/'manifest.json').write_bytes(raw)
        with self.assertRaises(bundle.Rejected):
            with self.open(digest=hashlib.sha256(raw).hexdigest()): pass

    def test_path_replacement_does_not_change_verified_stream(self):
        with self.open() as (_, stream):
            (self.root/'image.tar.gz').rename(self.root/'original')
            (self.root/'image.tar.gz').write_bytes(b'replacement')
            self.assertEqual(stream.read(), b'synthetic-docker-save-archive')

    def test_untrusted_directory_permissions_fail(self):
        self.root.chmod(0o755)
        with self.assertRaises(bundle.Rejected):
            with self.open(): pass

    def test_hardlink_archive_fails(self):
        os.link(self.root/'image.tar.gz', self.root/'linked')
        with self.assertRaises(bundle.Rejected):
            with self.open(): pass

    def test_oversized_manifest_fails_before_parse(self):
        raw = b' ' * (bundle.MAX_MANIFEST_BYTES + 1)
        (self.root/'manifest.json').write_bytes(raw)
        with self.assertRaises(bundle.Rejected):
            with self.open(digest=hashlib.sha256(raw).hexdigest()): pass

    def test_image_metadata_not_reused_between_attempts(self):
        expected = {**self.expected, 'runAttempt': '2'}
        with self.assertRaises(bundle.Rejected):
            with self.open(expected=expected): pass

    def test_missing_archive_fixed_diagnostic(self):
        (self.root/'image.tar.gz').unlink()
        with self.assertRaisesRegex(bundle.Rejected, '^CI_IMAGE_BUNDLE_REJECTED$'):
            with self.open(): pass

if __name__ == '__main__': unittest.main()
