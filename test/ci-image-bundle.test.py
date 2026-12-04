"""Synthetic tests only: no Docker daemon, network or production inputs."""
import importlib.util
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock
import warnings
import zipfile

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

class CustodyFixture(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.identity = dict(repository='Nirvana-Chow/lifeos-app', repositoryId=1443243170,
            sourceSha='a'*40, runId='123', runAttempt='1', workflowId=404768741,
            workflowPath='.github/workflows/ci.yml', workflowSha256='b'*64)
        self.image = dict(id='sha256:'+'d'*64, os='linux', architecture='amd64',
            runtimeUser='node', buildId='fixture-build', sourceTreeDigest='e'*64)
        self.artifact = dict(id=1, name='lifeos-ci-image-v2-'+'a'*40+'-123-1',
            digest='sha256:'+'c'*64, bytes=1)
        (self.root/'image.tar.gz').write_bytes(b'synthetic archive')
        bundle.write_manifest(self.root, self.identity, self.image)
        self.custody = dict(format='lifeos-ci-image-custody-v1', identity=self.identity.copy(),
            event='push', ref='refs/heads/main', artifact=self.artifact.copy(),
            manifestSha256=hashlib.sha256((self.root/'manifest.json').read_bytes()).hexdigest(),
            image=dict(id=self.image['id'], buildId=self.image['buildId']),
            deploymentAuthorization='none')


class CustodyTests(CustodyFixture):
    def open(self, raw=None, *, artifact=None):
        return bundle.open_verified_image_with_custody(self.root, expected=self.identity,
            expected_artifact=self.artifact if artifact is None else artifact,
            custody=json.dumps(self.custody).encode() if raw is None else raw)

    def assert_rejected(self, raw=None, *, artifact=None):
        with self.assertRaisesRegex(bundle.Rejected, '^CI_IMAGE_BUNDLE_REJECTED$'):
            with self.open(raw, artifact=artifact):
                self.fail('invalid custody yielded a Docker input')

    def test_matching_custody_yields_original_metadata_and_archive_descriptor(self):
        with self.open() as (image, stream):
            self.assertEqual(image, self.image)
            (self.root/'image.tar.gz').rename(self.root/'previous')
            (self.root/'image.tar.gz').write_bytes(b'replacement')
            self.assertEqual(stream.read(), b'synthetic archive')
        self.assertTrue(stream.closed)

    def test_custody_cannot_change_scope_or_authorize_deployment(self):
        for change in [dict(format='lifeos-ci-image-custody-v2'), dict(event='workflow_dispatch'),
                       dict(ref='refs/heads/preview'), dict(deploymentAuthorization='approved'),
                       dict(approval='ignored'), dict(identity={**self.identity, 'runAttempt': '2'}),
                       dict(identity={**self.identity, 'repository': 'Nirvana-Chow/lifeos-web'}),
                       dict(identity={**self.identity, 'workflowSha256': '1'*64})]:
            with self.subTest(change=change):
                self.assert_rejected(json.dumps({**self.custody, **change}).encode())

    def test_artifact_metadata_must_match_independent_api_identity(self):
        for change in [dict(id=2), dict(name=self.artifact['name'][:-1]+'2'),
                       dict(digest='sha256:'+'f'*64), dict(bytes=2), dict(expired=False),
                       dict(id=True), dict(bytes=1.0)]:
            with self.subTest(change=change):
                raw = json.dumps({**self.custody, 'artifact': {**self.artifact, **change}}).encode()
                self.assert_rejected(raw)
        wrong_name = {**self.artifact, 'name': self.artifact['name'][:-1]+'2'}
        raw = json.dumps({**self.custody, 'artifact': wrong_name}).encode()
        self.assert_rejected(raw, artifact=wrong_name)
        self.assert_rejected(artifact={**self.artifact, 'bytes': True})

    def test_malformed_oversized_and_duplicate_keys_are_rejected(self):
        raw = json.dumps(self.custody)
        malformed = [b'', b'\xff', b'[]', b' ' * (65_536 + 1),
                     raw.replace('{"format":', '{"format":"duplicate","format":', 1).encode(),
                     raw.replace('"id": 1', '"id": 2, "id": 1', 1).encode()]
        for receipt in malformed:
            with self.subTest(prefix=receipt[:50]):
                self.assert_rejected(receipt)
        self.assert_rejected(raw)
        del self.custody['manifestSha256']
        self.assert_rejected()

    def test_manifest_and_image_must_match_custody(self):
        for change in [dict(manifestSha256='f'*64), dict(image={**self.custody['image'], 'id': 'sha256:'+'f'*64}),
                       dict(image={**self.custody['image'], 'buildId': 'another'}), dict(image={**self.custody['image'], 'extra': True})]:
            with self.subTest(change=change):
                self.assert_rejected(json.dumps({**self.custody, **change}).encode())
        (self.root/'image.tar.gz').write_bytes(b'tampered archive')
        self.assert_rejected()


class ActionsDownloadTests(CustodyFixture):
    def setUp(self):
        super().setUp()
        self.image_zip = self.root/'image.zip'
        self.custody_zip = self.root/'custody.zip'
        self.image_members = [(name, (self.root/name).read_bytes()) for name in ('manifest.json', 'image.tar.gz')]
        self.zip(self.image_zip, self.image_members)
        self.image_metadata = self.metadata(self.image_zip, self.artifact['name'], 11)
        self.custody['artifact'] = self.image_metadata.copy()
        self.custody_name = 'lifeos-ci-image-custody-v1-'+'a'*40+'-123-1'
        self.custody_metadata = self.write_custody()

    def zip(self, path, members):
        with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as archive:
            for name, data in members:
                archive.writestr(name, data)

    def metadata(self, path, name, artifact_id):
        raw = path.read_bytes()
        return dict(id=artifact_id, name=name, bytes=len(raw), digest='sha256:'+hashlib.sha256(raw).hexdigest())

    def write_custody(self, receipt=None):
        self.zip(self.custody_zip, [('lifeos-ci-image-custody.json', json.dumps(self.custody if receipt is None else receipt))])
        return self.metadata(self.custody_zip, self.custody_name, 12)

    def downloaded(self, image_metadata=None, custody_metadata=None):
        return bundle.open_verified_actions_downloads(self.image_zip, self.custody_zip,
            self.root, expected=self.identity,
            expected_artifact=self.image_metadata if image_metadata is None else image_metadata,
            expected_custody_artifact=self.custody_metadata if custody_metadata is None else custody_metadata)

    def assert_bad_download(self, **kwargs):
        before = set(self.root.iterdir())
        with self.assertRaisesRegex(bundle.Rejected, '^CI_IMAGE_BUNDLE_REJECTED$'):
            with self.downloaded(**kwargs):
                self.fail('invalid downloads yielded an image')
        self.assertEqual(set(self.root.iterdir()), before)

    def test_two_downloads_yield_one_verified_stream_then_clean_staging(self):
        before = set(self.root.iterdir())
        with self.downloaded() as (image, stream):
            self.assertEqual(image, self.image)
            self.assertEqual(stream.read(), b'synthetic archive')
        self.assertTrue(stream.closed)
        self.assertEqual(set(self.root.iterdir()), before)

    def test_one_changed_byte_or_wrong_metadata_rejects(self):
        self.assert_bad_download(image_metadata={**self.image_metadata, 'bytes': self.image_metadata['bytes']+1})
        self.assert_bad_download(custody_metadata={**self.custody_metadata, 'name': self.custody_name[:-1]+'2'})
        raw = self.image_zip.read_bytes()
        self.image_zip.write_bytes(bytes([raw[0]^1])+raw[1:])
        self.assert_bad_download()

    def test_receipt_cannot_substitute_another_image_zip(self):
        receipt = {**self.custody, 'artifact': {**self.image_metadata, 'id': 19}}
        with mock.patch.object(bundle, 'open_actions_zip', wraps=bundle.open_actions_zip) as opening:
            self.assert_bad_download(custody_metadata=self.write_custody(receipt))
        self.assertEqual([call.args[0] for call in opening.call_args_list], [self.custody_zip])

    def test_invalid_deflate_data_has_the_fixed_diagnostic(self):
        with zipfile.ZipFile(self.image_zip) as archive:
            member = archive.getinfo('image.tar.gz')
        offset = member.header_offset+30+len(member.filename)+len(member.extra)
        raw = bytearray(self.image_zip.read_bytes())
        raw[offset] = (raw[offset] & ~7) | 7
        self.image_zip.write_bytes(raw)
        metadata = self.metadata(self.image_zip, self.artifact['name'], 11)
        self.assert_bad_download(image_metadata=metadata,
            custody_metadata=self.write_custody({**self.custody, 'artifact': metadata}))

    def test_extra_paths_duplicate_zip_names_and_symlinks_reject(self):
        symlink = zipfile.ZipInfo('image.tar.gz')
        symlink.create_system = 3
        symlink.external_attr = 0o120777 << 16
        for members in [self.image_members+[('../extra', b'outside')],
                        self.image_members+[self.image_members[0]],
                        [self.image_members[0], (symlink, b'outside')]]:
            with self.subTest(members=[name for name, _ in members]), warnings.catch_warnings():
                warnings.simplefilter('ignore', UserWarning)
                self.zip(self.image_zip, members)
                metadata = self.metadata(self.image_zip, self.artifact['name'], 11)
                custody_metadata = self.write_custody({**self.custody, 'artifact': metadata})
                self.assert_bad_download(image_metadata=metadata, custody_metadata=custody_metadata)

    def test_verified_receipt_does_not_allow_replacement_image_content(self):
        self.zip(self.image_zip, [self.image_members[0], ('image.tar.gz', b'replaced archive')])
        metadata = self.metadata(self.image_zip, self.artifact['name'], 11)
        self.assert_bad_download(image_metadata=metadata,
            custody_metadata=self.write_custody({**self.custody, 'artifact': metadata}))


if __name__ == '__main__': unittest.main()
