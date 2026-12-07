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
  Select,
  Stack,
  Switch,
  Table,
  Text,
  Textarea,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core';
import { AlertCircle, Package, Pencil, Plus, RefreshCcw, Trash2 } from 'lucide-react';
import { supabase } from './lib/supabase';

type DllAsset = {
  id: string;
  name: string;
  version: string;
  game: string;
  description: string;
  file_name: string;
  size_bytes: number;
  sha256: string;
  status: 'pending' | 'ready';
  active: boolean;
  download_count: number;
  updated_at: string;
};

type Game = {
  id: string;
  name: string;
  slug: string;
  process_name: string;
  active: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDllAsset(value: unknown): value is DllAsset {
  return isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.version === 'string' &&
    typeof value.game === 'string' &&
    typeof value.description === 'string' &&
    typeof value.file_name === 'string' &&
    typeof value.size_bytes === 'number' &&
    typeof value.sha256 === 'string' &&
    (value.status === 'pending' || value.status === 'ready') &&
    typeof value.active === 'boolean' &&
    typeof value.download_count === 'number' &&
    typeof value.updated_at === 'string';
}

async function fetchDlls(): Promise<DllAsset[]> {
  const response = await fetch('/api/admin/dlls', { credentials: 'same-origin' });
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error('invalid_response');
  }

  if (!response.ok) {
    const error = isRecord(payload) && typeof payload.error === 'string' ? payload.error : 'internal_error';
    throw new Error(error);
  }
  if (!isRecord(payload) || !Array.isArray(payload.dlls) || !payload.dlls.every(isDllAsset)) {
    throw new Error('invalid_response');
  }
  return payload.dlls;
}

async function fetchGames(): Promise<Game[]> {
  const payload = await requestJson('/api/admin/games');
  if (!Array.isArray(payload.games)) return [];
  return payload.games.filter((value): value is Game =>
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.slug === 'string' &&
    typeof value.process_name === 'string' &&
    typeof value.active === 'boolean');
}

function errorText(error: unknown) {
  if (!(error instanceof Error)) return 'Could not load DLL metadata. Try again.';
  if (error.message === 'unauthorized') return 'Your admin session ended. Sign in again.';
  if (error.message === 'invalid_response') return 'The server returned an invalid DLL catalogue response.';
  return 'Could not load DLL metadata. Check the server configuration and try again.';
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`;
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric', month: 'short', day: '2-digit',
  }).format(new Date(value));
}

async function sha256(file: File) {
  const bytes = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function requestJson(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(url, { ...init, credentials: 'same-origin' });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(typeof payload.error === 'string' ? payload.error : 'internal_error');
  }
  return payload;
}

export default function AdminDllsPage() {
  const [dlls, setDlls] = useState<DllAsset[]>([]);
  const [games, setGames] = useState<Game[]>([]);
  const [gameModalOpen, setGameModalOpen] = useState(false);
  const [editingGame, setEditingGame] = useState<Game | null>(null);
  const [gameName, setGameName] = useState('');
  const [gameSlug, setGameSlug] = useState('');
  const [gameProcess, setGameProcess] = useState('');
  const [gameActive, setGameActive] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<DllAsset | null>(null);
  const [deleting, setDeleting] = useState<DllAsset | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [version, setVersion] = useState('1.0.0');
  const [game, setGame] = useState('universal');
  const [description, setDescription] = useState('');
  const [active, setActive] = useState(true);

  const loadDlls = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [nextDlls, nextGames] = await Promise.all([fetchDlls(), fetchGames()]);
      setDlls(nextDlls);
      setGames(nextGames);
    } catch (loadError) {
      setError(errorText(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDlls();
  }, [loadDlls]);

  function openCreate() {
    setFile(null);
    setName('');
    setVersion('1.0.0');
    setGame('universal');
    setDescription('');
    setActive(true);
    setError('');
    setCreateOpen(true);
  }

  function openEdit(dll: DllAsset) {
    setName(dll.name);
    setVersion(dll.version);
    setGame(dll.game);
    setDescription(dll.description);
    setActive(dll.active);
    setError('');
    setEditing(dll);
  }

  function openCreateGame() {
    setEditingGame(null);
    setGameName('');
    setGameSlug('');
    setGameProcess('');
    setGameActive(true);
    setGameModalOpen(true);
  }

  function openEditGame(game: Game) {
    setEditingGame(game);
    setGameName(game.name);
    setGameSlug(game.slug);
    setGameProcess(game.process_name);
    setGameActive(game.active);
    setGameModalOpen(true);
  }

  async function saveGame(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await requestJson(editingGame
        ? `/api/admin/games/${encodeURIComponent(editingGame.id)}`
        : '/api/admin/games', {
        method: editingGame ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: gameName,
          slug: gameSlug,
          process_name: gameProcess,
          active: gameActive,
        }),
      });
      setGameModalOpen(false);
      setNotice(editingGame ? 'Game updated.' : 'Game created.');
      await loadDlls();
    } catch (saveError) {
      setError(saveError instanceof Error ? `Could not save the game: ${saveError.message}` : 'Could not save the game.');
    } finally {
      setBusy(false);
    }
  }

  async function deleteGame(game: Game) {
    if (!window.confirm(`Delete ${game.name}? DLLs will keep their saved game name.`)) return;
    setBusy(true);
    try {
      await requestJson(`/api/admin/games/${encodeURIComponent(game.id)}`, { method: 'DELETE' });
      setNotice('Game deleted.');
      await loadDlls();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? `Could not delete the game: ${deleteError.message}` : 'Could not delete the game.');
    } finally {
      setBusy(false);
    }
  }

  async function createDll(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) {
      setError('Choose a DLL file to upload.');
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
    try {
      const checksum = await sha256(file);
      const result = await requestJson('/api/admin/dlls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          version,
          game,
          description,
          file_name: file.name,
          size_bytes: file.size,
          sha256: checksum,
          active,
        }),
      });
      const dll = isRecord(result.dll) ? result.dll : null;
      const upload = isRecord(result.upload) ? result.upload : null;
      if (!dll || typeof dll.id !== 'string' || !upload ||
          typeof upload.path !== 'string' || typeof upload.token !== 'string') {
        throw new Error('invalid_response');
      }
      createdId = dll.id;

      const uploaded = await supabase.storage.from('dlls').uploadToSignedUrl(
        upload.path,
        upload.token,
        file,
        { contentType: 'application/octet-stream', cacheControl: '3600', upsert: false },
      );
      if (uploaded.error) throw new Error('storage_unavailable');

      await requestJson(`/api/admin/dlls/${encodeURIComponent(dll.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ size_bytes: file.size, sha256: checksum }),
      });

      setCreateOpen(false);
      setNotice('DLL uploaded and published.');
      await loadDlls();
    } catch (createError) {
      if (createdId) {
        await requestJson(`/api/admin/dlls/${encodeURIComponent(createdId)}`, { method: 'DELETE' }).catch(() => undefined);
      }
      setError(createError instanceof Error && createError.message === 'storage_unavailable'
        ? 'Could not upload the DLL binary.'
        : createError instanceof Error && createError.message === 'invalid_response'
          ? 'The server returned an invalid upload response.'
          : 'Could not create the DLL entry.');
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await requestJson(`/api/admin/dlls/${encodeURIComponent(editing.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, version, game, description, active }),
      });
      setEditing(null);
      setNotice('DLL details updated.');
      await loadDlls();
    } catch (editError) {
      setError(editError instanceof Error ? `Could not update the DLL: ${editError.message}` : 'Could not update the DLL.');
    } finally {
      setBusy(false);
    }
  }

  async function deleteDll() {
    if (!deleting) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await requestJson(`/api/admin/dlls/${encodeURIComponent(deleting.id)}`, {
        method: 'DELETE',
      });
      setDeleting(null);
      setNotice('DLL deleted.');
      await loadDlls();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? `Could not delete the DLL: ${deleteError.message}` : 'Could not delete the DLL.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow"><span className="eyebrow-line" /> DLL CATALOGUE</div>
          <Title order={1}>DLL library</Title>
          <Text className="page-subtitle">Upload, edit, and remove DLL catalogue entries.</Text>
        </div>
        <Group gap="xs">
          <Button variant="light" leftSection={<RefreshCcw size={15} />} onClick={() => void loadDlls()} loading={loading}>
            Refresh
          </Button>
          <Button leftSection={<Plus size={15} />} onClick={openCreate}>
            Add DLL
          </Button>
        </Group>
      </div>

      {error && <Alert color="red" icon={<AlertCircle size={16} />} className="management-alert">{error}</Alert>}
      {notice && <Alert color="teal" className="management-alert">{notice}</Alert>}

      <Card padding="md" radius="md" withBorder className="management-alert">
        <Group justify="space-between" align="flex-start">
          <div>
            <Text className="form-kicker">GAME CATALOGUE</Text>
            <Title order={3}>Games <span className="result-count">{games.length}</span></Title>
          </div>
          <Button size="compact-sm" leftSection={<Plus size={15} />} onClick={openCreateGame}>Add game</Button>
        </Group>
        {games.length ? (
          <Table mt="md" verticalSpacing="xs" horizontalSpacing="sm">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>NAME</Table.Th>
                <Table.Th>PROCESS</Table.Th>
                <Table.Th>STATUS</Table.Th>
                <Table.Th>ACTIONS</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {games.map((gameItem) => (
                <Table.Tr key={gameItem.id}>
                  <Table.Td><strong>{gameItem.name}</strong><small className="device-account-id">{gameItem.slug}</small></Table.Td>
                  <Table.Td>{gameItem.process_name || '—'}</Table.Td>
                  <Table.Td><Badge color={gameItem.active ? 'teal' : 'gray'} variant="light">{gameItem.active ? 'active' : 'inactive'}</Badge></Table.Td>
                  <Table.Td>
                    <Group gap={4} wrap="nowrap">
                      <ActionIcon variant="subtle" aria-label={`Edit ${gameItem.name}`} onClick={() => openEditGame(gameItem)}><Pencil size={15} /></ActionIcon>
                      <ActionIcon variant="subtle" color="red" aria-label={`Delete ${gameItem.name}`} onClick={() => void deleteGame(gameItem)}><Trash2 size={15} /></ActionIcon>
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        ) : (
          <Text size="sm" c="dimmed" mt="md">No games configured.</Text>
        )}
      </Card>

      <Card className="table-panel" padding={0} radius="md" withBorder>
        <div className="table-toolbar">
          <div>
            <Text className="form-kicker">CATALOGUE</Text>
            <Title order={2}>DLL entries <span className="result-count">{dlls.length}</span></Title>
          </div>
        </div>
        <div className="table-scroll">
          <Table highlightOnHover verticalSpacing="sm" horizontalSpacing="md">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>NAME / FILE</Table.Th>
                <Table.Th>VERSION</Table.Th>
                <Table.Th>GAME</Table.Th>
                <Table.Th>STATUS</Table.Th>
                <Table.Th>SIZE</Table.Th>
                <Table.Th>DOWNLOADS</Table.Th>
                <Table.Th>UPDATED</Table.Th>
                <Table.Th>ACTIONS</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {dlls.length ? dlls.map((dll) => (
                <Table.Tr key={dll.id}>
                  <Table.Td>
                    <strong>{dll.name}</strong>
                    <small className="device-account-id">{dll.file_name}</small>
                    {dll.description && <small className="device-account-id">{dll.description}</small>}
                  </Table.Td>
                  <Table.Td>{dll.version}</Table.Td>
                  <Table.Td>{dll.game}</Table.Td>
                  <Table.Td>
                    <Badge color={dll.active && dll.status === 'ready' ? 'teal' : 'gray'} variant="light">
                      {dll.active ? dll.status : 'inactive'}
                    </Badge>
                  </Table.Td>
                  <Table.Td>{formatBytes(dll.size_bytes)}</Table.Td>
                  <Table.Td>{dll.download_count}</Table.Td>
                  <Table.Td>{formatDate(dll.updated_at)}</Table.Td>
                  <Table.Td>
                    <Group gap={4} wrap="nowrap">
                      <Tooltip label="Edit DLL">
                        <ActionIcon variant="subtle" color="gray" aria-label={`Edit ${dll.name}`} onClick={() => openEdit(dll)}>
                          <Pencil size={15} />
                        </ActionIcon>
                      </Tooltip>
                      <Tooltip label="Delete DLL">
                        <ActionIcon variant="subtle" color="red" aria-label={`Delete ${dll.name}`} onClick={() => setDeleting(dll)}>
                          <Trash2 size={15} />
                        </ActionIcon>
                      </Tooltip>
                    </Group>
                  </Table.Td>
                </Table.Tr>
              )) : (
                <Table.Tr>
                  <Table.Td colSpan={8}>
                    <div className="empty-state">
                      {loading ? <RefreshCcw size={23} /> : <Package size={23} />}
                      <strong>{loading ? 'Loading DLL catalogue' : error ? 'Catalogue unavailable' : 'No DLL entries'}</strong>
                      <span>{error ? 'Refresh after checking the server.' : 'Entries will appear here when available.'}</span>
                    </div>
                  </Table.Td>
                </Table.Tr>
              )}
            </Table.Tbody>
          </Table>
        </div>
      </Card>

      <Modal
        opened={createOpen}
        onClose={() => setCreateOpen(false)}
        closeButtonProps={{ 'aria-label': 'Close dialog' }}
        title="Add DLL"
        centered
      >
        <form onSubmit={createDll}>
          <Stack gap="md">
            <FileInput
              label="DLL file"
              placeholder="Choose a .dll file"
              accept=".dll"
              value={file}
              onChange={setFile}
              required
            />
            <TextInput label="Name" value={name} onChange={(event) => setName(event.currentTarget.value)} required />
            <TextInput label="Version" value={version} onChange={(event) => setVersion(event.currentTarget.value)} />
            <Select
              label="Game"
              value={game}
              onChange={(value) => setGame(value ?? 'universal')}
              data={games.filter((item) => item.active).map((item) => ({ value: item.name, label: item.name }))}
              allowDeselect={false}
              required
            />
            <Textarea label="Description" value={description} onChange={(event) => setDescription(event.currentTarget.value)} autosize minRows={3} />
            <Switch label="Active" checked={active} onChange={(event) => setActive(event.currentTarget.checked)} />
            {error && <Alert color="red" icon={<AlertCircle size={16} />}>{error}</Alert>}
            <Button type="submit" loading={busy} leftSection={<Plus size={15} />}>Upload DLL</Button>
          </Stack>
        </form>
      </Modal>

      <Modal
        opened={Boolean(editing)}
        onClose={() => setEditing(null)}
        closeButtonProps={{ 'aria-label': 'Close dialog' }}
        title="Edit DLL"
        centered
      >
        {editing && (
          <form onSubmit={saveEdit}>
            <Stack gap="md">
              <TextInput label="File" value={editing.file_name} readOnly />
              <TextInput label="Name" value={name} onChange={(event) => setName(event.currentTarget.value)} required />
              <TextInput label="Version" value={version} onChange={(event) => setVersion(event.currentTarget.value)} />
              <Select
                label="Game"
                value={game}
                onChange={(value) => setGame(value ?? 'universal')}
                data={games.map((item) => ({ value: item.name, label: item.name }))}
                allowDeselect={false}
                required
              />
              <Textarea label="Description" value={description} onChange={(event) => setDescription(event.currentTarget.value)} autosize minRows={3} />
              <Switch label="Active" checked={active} onChange={(event) => setActive(event.currentTarget.checked)} />
              {error && <Alert color="red" icon={<AlertCircle size={16} />}>{error}</Alert>}
              <Button type="submit" loading={busy} leftSection={<Pencil size={15} />}>Save changes</Button>
            </Stack>
          </form>
        )}
      </Modal>

      <Modal
        opened={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        closeButtonProps={{ 'aria-label': 'Close dialog' }}
        title="Delete DLL?"
        centered
      >
        {deleting && (
          <Stack gap="md">
            <Text size="sm">This removes <strong>{deleting.name}</strong> from the catalogue and deletes its binary from storage.</Text>
            {error && <Alert color="red" icon={<AlertCircle size={16} />}>{error}</Alert>}
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setDeleting(null)}>Cancel</Button>
              <Button color="red" loading={busy} leftSection={<Trash2 size={15} />} onClick={() => void deleteDll()}>
                Delete DLL
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
      <Modal
        opened={gameModalOpen}
        onClose={() => setGameModalOpen(false)}
        closeButtonProps={{ 'aria-label': 'Close dialog' }}
        title={editingGame ? 'Edit game' : 'Add game'}
        centered
      >
        <form onSubmit={saveGame}>
          <Stack gap="md">
            <TextInput label="Name" value={gameName} onChange={(event) => setGameName(event.currentTarget.value)} required />
            <TextInput label="Slug" value={gameSlug} onChange={(event) => setGameSlug(event.currentTarget.value)} placeholder="cs2" />
            <TextInput label="Process name" value={gameProcess} onChange={(event) => setGameProcess(event.currentTarget.value)} placeholder="cs2.exe" />
            <Switch label="Active" checked={gameActive} onChange={(event) => setGameActive(event.currentTarget.checked)} />
            <Button type="submit" loading={busy} leftSection={<Pencil size={15} />}>{editingGame ? 'Save game' : 'Create game'}</Button>
          </Stack>
        </form>
      </Modal>
    </>
  );
}
