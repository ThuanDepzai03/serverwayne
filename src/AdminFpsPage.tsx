import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  FileInput,
  Group,
  Modal,
  Table,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { AlertCircle, Gauge, Plus, RefreshCcw, Trash2 } from 'lucide-react';
import { supabase } from './lib/supabase';

type FpsRelease = {
  id: string;
  version: string;
  release_notes: string;
  file_name: string;
  size_bytes: number;
  sha256: string;
  status: 'pending' | 'ready';
  active: boolean;
  created_at: string;
  updated_at: string;
};

const MAX_UPLOAD_BYTES = 256 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFpsRelease(value: unknown): value is FpsRelease {
  return isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.version === 'string' &&
    typeof value.release_notes === 'string' &&
    typeof value.file_name === 'string' &&
    typeof value.size_bytes === 'number' &&
    typeof value.sha256 === 'string' &&
    (value.status === 'pending' || value.status === 'ready') &&
    typeof value.active === 'boolean' &&
    typeof value.created_at === 'string' &&
    typeof value.updated_at === 'string';
}

async function requestJson(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(url, { ...init, credentials: 'same-origin' });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(typeof payload.error === 'string' ? payload.error : 'internal_error');
  return payload;
}

async function sha256(file: File) {
  const bytes = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function errorText(error: unknown) {
  if (!(error instanceof Error)) return 'Could not load FPS releases. Try again.';
  if (error.message === 'unauthorized') return 'Your admin session ended. Sign in again.';
  if (error.message === 'invalid_response') return 'The server returned an invalid FPS release response.';
  if (error.message === 'internal_error') return 'The server could not complete the request. Check the server function logs.';
  if (error.message === 'storage_unavailable') return 'FPS storage is unavailable. Check the storage bucket and server configuration.';
  if (error.message === 'invalid_request') return 'The server rejected the FPS release request. Check the release details and applied database migration.';
  if (error.message === 'storage_cleanup_failed') return 'The release entry was deleted, but its storage file could not be removed.';
  if (error.message === 'not_found_or_active') return 'The active FPS release cannot be deleted.';
  return 'Could not complete the FPS release action. Check the server configuration and try again.';
}

function publishErrorText(error: unknown, stage: string) {
  const code = error instanceof Error ? error.message : '';
  const uploadDetails = code.startsWith('upload_failed:')
    ? code.slice('upload_failed:'.length).replace(/[\r\n]/g, ' ').slice(0, 180)
    : '';
  const reason = code === 'unauthorized'
    ? 'Your admin session ended; sign in again.'
    : code === 'invalid_request'
      ? 'The server rejected the release details. Verify the migration is applied and the version/file values are valid.'
      : code === 'invalid_response'
        ? 'The server returned an invalid upload response.'
        : code === 'storage_unavailable'
          ? 'Supabase could not create the signed upload URL; check the fps-app bucket and service-role configuration.'
          : code === 'upload_failed' || uploadDetails
            ? `Supabase rejected the executable upload${uploadDetails ? ` (${uploadDetails})` : ''}; check the fps-app bucket settings.`
            : code === 'internal_error'
              ? 'The server encountered an internal error; check the Vercel function logs for this request.'
              : 'An unexpected network or processing error occurred.';
  return `Publish failed during ${stage}: ${reason}`;
}

export default function AdminFpsPage() {
  const [releases, setReleases] = useState<FpsRelease[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [version, setVersion] = useState('');
  const [releaseNotes, setReleaseNotes] = useState('');

  const loadReleases = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const payload = await requestJson('/api/admin/fps');
      if (!Array.isArray(payload.releases) || !payload.releases.every(isFpsRelease)) {
        throw new Error('invalid_response');
      }
      setReleases(payload.releases);
    } catch (loadError) {
      setError(errorText(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReleases();
  }, [loadReleases]);

  function openCreate() {
    setFile(null);
    setVersion('');
    setReleaseNotes('');
    setError('');
    setCreateOpen(true);
  }

  async function createRelease(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || !file.name.toLowerCase().endsWith('.exe')) {
      setError('Choose a standalone FPS application .exe file.');
      return;
    }
    if (file.size < 1 || file.size > MAX_UPLOAD_BYTES) {
      setError('The executable must be smaller than 256 MB.');
      return;
    }
    if (!supabase) {
      setError('Supabase storage is not configured.');
      return;
    }

    setBusy(true);
    setError('');
    setNotice('');
    let createdId: string | null = null;
    let stage = 'file preparation';
    try {
      const checksum = await sha256(file);
      stage = 'release creation';
      const result = await requestJson('/api/admin/fps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version,
          release_notes: releaseNotes,
          file_name: file.name,
          size_bytes: file.size,
          sha256: checksum,
        }),
      });
      const release = isRecord(result.release) ? result.release : null;
      const upload = isRecord(result.upload) ? result.upload : null;
      if (!release || typeof release.id !== 'string' || !upload ||
          typeof upload.path !== 'string' || typeof upload.token !== 'string') {
        throw new Error('invalid_response');
      }
      createdId = release.id;

      stage = 'executable upload';
      const uploaded = await supabase.storage.from('fps-app').uploadToSignedUrl(
        upload.path,
        upload.token,
        file,
        { contentType: 'application/octet-stream', cacheControl: '3600', upsert: false },
      );
      if (uploaded.error) {
        const status = uploaded.error.statusCode ?? String(uploaded.error.status ?? 'unknown');
        const message = uploaded.error.message.replace(/[\r\n]/g, ' ').slice(0, 140);
        throw new Error(`upload_failed:${status}: ${message}`);
      }

      stage = 'release finalization';
      await requestJson(`/api/admin/fps/${encodeURIComponent(release.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ size_bytes: file.size, sha256: checksum }),
      });

      setCreateOpen(false);
      setNotice('FPS release uploaded and published.');
      await loadReleases();
    } catch (createError) {
      let cleanupFailed = false;
      if (createdId) {
        try {
          await requestJson(`/api/admin/fps/${encodeURIComponent(createdId)}`, { method: 'DELETE' });
        } catch {
          cleanupFailed = true;
        }
      }
      const detail = publishErrorText(createError, stage);
      setError(cleanupFailed ? `${detail} The pending release could not be cleaned up; refresh the list and retry.` : detail);
    } finally {
      setBusy(false);
    }
  }

  async function deleteRelease(release: FpsRelease) {
    if (release.active || !window.confirm(`Delete Wayne External release v${release.version}?`)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await requestJson(`/api/admin/fps/${encodeURIComponent(release.id)}`, { method: 'DELETE' });
      setNotice(`Wayne External release v${release.version} deleted.`);
      await loadReleases();
    } catch (deleteError) {
      setError(errorText(deleteError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow"><span className="eyebrow-line" /> Wayne External RELEASES</div>
          <Title order={1}>   Wayne External  </Title>
          <Text className="page-subtitle">Publish a standalone Wayne External executable for the client FPS tab.</Text>
        </div>
        <Group gap="xs">
          <Button variant="light" leftSection={<RefreshCcw size={15} />} onClick={() => void loadReleases()} loading={loading}>
            Refresh
          </Button>
          <Button leftSection={<Plus size={15} />} onClick={openCreate}>
            Add Wayne External release
          </Button>
        </Group>
      </div>

      {error && <Alert color="red" icon={<AlertCircle size={16} />} className="management-alert">{error}</Alert>}
      {notice && <Alert color="teal" className="management-alert">{notice}</Alert>}

      <Card padding={0} radius="md" withBorder className="management-alert">
        <div className="table-toolbar">
          <div>
            <Text className="form-kicker">Wayne External</Text>
            <Title order={2}>Release history <span className="result-count">{releases.length}</span></Title>
          </div>
        </div>
        <div className="table-scroll">
          <Table highlightOnHover verticalSpacing="sm" horizontalSpacing="md">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>VERSION</Table.Th>
                <Table.Th>STATUS</Table.Th>
                <Table.Th>PACKAGE</Table.Th>
                <Table.Th>RELEASE NOTES</Table.Th>
                <Table.Th>UPDATED</Table.Th>
                <Table.Th>ACTIONS</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {releases.map((release) => (
                <Table.Tr key={release.id}>
                  <Table.Td><strong>v{release.version}</strong></Table.Td>
                  <Table.Td>
                    <Badge color={release.active ? 'teal' : release.status === 'ready' ? 'gray' : 'yellow'} variant="light">
                      {release.active ? 'current' : release.status}
                    </Badge>
                  </Table.Td>
                  <Table.Td>{release.file_name}<small className="device-account-id">{formatBytes(release.size_bytes)}</small></Table.Td>
                  <Table.Td>{release.release_notes || '—'}</Table.Td>
                  <Table.Td>{new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' }).format(new Date(release.updated_at))}</Table.Td>
                  <Table.Td>
                    {!release.active && <ActionIcon
                      variant="subtle"
                      color="red"
                      aria-label={`Delete FPS release ${release.version}`}
                      onClick={() => void deleteRelease(release)}
                      disabled={busy}
                    ><Trash2 size={15} /></ActionIcon>}
                  </Table.Td>
                </Table.Tr>
              ))}
              {!releases.length && <Table.Tr><Table.Td colSpan={6}>
                <div className="empty-state">
                  <Gauge size={23} />
                  <strong>{loading ? 'Loading Wayne External releases' : 'No Wayne External release published'}</strong>
                  <span>{loading ? 'Please wait.' : 'Upload a standalone Wayne External executable to make it available in the client.'}</span>
                </div>
              </Table.Td></Table.Tr>}
            </Table.Tbody>
          </Table>
        </div>
      </Card>

      <Modal opened={createOpen} onClose={() => !busy && setCreateOpen(false)} title="Add Wayne External release" centered>
        <form onSubmit={(event) => void createRelease(event)}>
          <TextInput label="Version" placeholder="1.0.0" value={version} onChange={(event) => setVersion(event.currentTarget.value)} maxLength={40} required />
          <FileInput
            mt="md"
            label="Standalone Wayne External executable"
            placeholder="Choose .exe"
            accept=".exe"
            value={file}
            onChange={setFile}
            required
          />
          <Textarea
            mt="md"
            label="Release notes"
            placeholder="What's new in this version?"
            value={releaseNotes}
            onChange={(event) => setReleaseNotes(event.currentTarget.value)}
            maxLength={1000}
            minRows={3}
          />
          <Text size="xs" c="dimmed" mt="xs">Max file size: 256 MB. Publishing a new release replaces the current version for future client downloads.</Text>
          <Group justify="flex-end" mt="lg">
            <Button variant="default" onClick={() => setCreateOpen(false)} disabled={busy}>Cancel</Button>
            <Button type="submit" loading={busy}>Upload and publish</Button>
          </Group>
        </form>
      </Modal>
    </>
  );
}
