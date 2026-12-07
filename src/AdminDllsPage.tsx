import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Table, Text, Title } from '@mantine/core';
import { AlertCircle, Package, RefreshCcw } from 'lucide-react';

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

export default function AdminDllsPage() {
  const [dlls, setDlls] = useState<DllAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadDlls = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setDlls(await fetchDlls());
    } catch (loadError) {
      setError(errorText(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDlls();
  }, [loadDlls]);

  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow"><span className="eyebrow-line" /> DLL CATALOGUE</div>
          <Title order={1}>DLL library</Title>
          <Text className="page-subtitle">Review catalogue metadata and publication status.</Text>
        </div>
        <Button variant="light" leftSection={<RefreshCcw size={15} />} onClick={() => void loadDlls()} loading={loading}>
          Refresh
        </Button>
      </div>

      <Alert color="gray" icon={<Package size={16} />} className="management-alert">
        This view shows metadata only. Binary upload and distribution are not available here.
      </Alert>
      {error && <Alert color="red" icon={<AlertCircle size={16} />} className="management-alert">{error}</Alert>}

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
                </Table.Tr>
              )) : (
                <Table.Tr>
                  <Table.Td colSpan={7}>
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
    </>
  );
}
