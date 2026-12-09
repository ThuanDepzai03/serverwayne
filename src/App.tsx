import { useEffect, useState } from 'react';
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Modal,
  NumberInput,
  PasswordInput,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core';
import {
  ArrowUpRight,
  BadgeCheck,
  Check,
  Clock3,
  Copy,
  CreditCard,
  FileClock,
  Gauge,
  History,
  KeyRound,
  LogOut,
  Monitor,
  Package,
  Pencil,
  Plus,
  RefreshCcw,
  Search,
  ShieldCheck,
  Trophy,
  X,
} from 'lucide-react';
import WelcomePage from './WelcomePage';
import UserPortal from './UserPortal';
import AdminOrdersPage from './AdminOrdersPage';
import AdminTournamentPage from './AdminTournamentPage';
import AdminDllsPage from './AdminDllsPage';
import AdminFpsPage from './AdminFpsPage';
import TournamentPage from './TournamentPage';
import DevTrialUserPreview from './DevTrialUserPreview';

type Plan = 'trial' | 'hour' | 'day' | 'week' | 'month' | 'year' | 'lifetime';
type Edition = 'external' | 'internal' | 'both';
type Status = 'active' | 'expired' | 'revoked' | 'unactivated';
type License = {
  key: string;
  hwid_count: number;
  max_hwid_count: number;
  plan: Plan;
  edition: Edition;
  duration_hours: number;
  duration_minutes: number;
  expires_at: string | null;
  activated_at: string | null;
  last_seen_at: string | null;
  revoked: boolean;
  created_at: string;
  status: Status;
  remaining_seconds: number | null;
};
type DeviceBinding = {
  hwid_fingerprint: string;
  hwid_value?: string | null;
  keys_on_hwid: number;
  key: string;
  plan: Plan;
  duration_hours: number;
  duration_minutes: number;
  last_seen_at: string;
  account_email: string | null;
  account_user_id: string | null;
};
type AuditEntry = {
  id: number;
  action: string;
  actor: string;
  changes: Record<string, unknown>;
  created_at: string;
};
type ApiResult = {
  authenticated?: boolean;
  license?: License;
  licenses?: License[];
  bindings?: DeviceBinding[];
  history?: AuditEntry[];
  error?: string;
};
type EditDraft = {
  plan: Plan;
  duration_minutes: number | string;
  duration_unit: 'hours' | 'minutes';
  expires_at: string;
  revoked: boolean;
  max_hwid_count: number | string;
};
type ConfirmAction = { license: License; action: 'revoke' | 'lifetime' | 'reset-hwid' } | null;

const planOptions = [
  { value: 'trial', label: 'Trial' },
  { value: 'hour', label: 'Hour' },
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'year', label: 'Year' },
  { value: 'lifetime', label: 'Lifetime' },
];
const planDefaults: Record<Plan, number> = {
  trial: 72,
  hour: 1,
  day: 24,
  week: 168,
  month: 720,
  year: 8760,
  lifetime: 0,
};
const editionOptions = [
  { value: 'external', label: 'Wayne External' },
  { value: 'internal', label: 'Wayne Internal · Extreme (DLL access)' },
  { value: 'both', label: 'Wayne Universal · External + Internal' },
];

async function requestJson(url: string, init?: RequestInit): Promise<ApiResult> {
  const response = await fetch(url, { ...init, credentials: 'same-origin' });
  const result = await response.json().catch(() => ({})) as ApiResult;
  if (!response.ok) throw new Error(result.error ?? 'internal_error');
  return result;
}

function errorText(error: unknown) {
  if (!(error instanceof Error)) return 'Something went wrong. Please try again.';
  if (error.message === 'unauthorized') return 'Your admin session ended. Sign in again.';
  if (error.message === 'rate_limited') return 'Too many attempts. Wait a little, then try again.';
  if (error.message === 'not_found') return 'That license no longer exists.';
  if (error.message === 'internal_error') return 'The server is not ready. Check its environment settings.';
  return 'Could not reach the server. Check your connection and try again.';
}

function formatDate(value: string | null) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(new Date(value));
}

function localDateTime(value: string | null) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function formatRemaining(license: License, elapsedSeconds: number) {
  if (license.plan === 'lifetime') return 'Lifetime';
  if (!license.activated_at) return 'On activation';
  const seconds = Math.max(0, (license.remaining_seconds ?? 0) - elapsedSeconds);
  if (seconds <= 0) return 'Expired';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m ${seconds % 60}s`;
}

function statusColor(status: Status) {
  return { active: 'teal', expired: 'orange', revoked: 'red', unactivated: 'gray' }[status];
}

function planLabel(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function durationLabel(minutes: number) {
  if (minutes === 0) return 'Lifetime';
  if (minutes % 10080 === 0) {
    const weeks = minutes / 10080;
    return `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`;
  }
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return `${days} ${days === 1 ? 'day' : 'days'}`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  }
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

function routeForKey(key: string) {
  return `/api/admin/licenses/${encodeURIComponent(key)}`;
}

function AdminConsole() {
  const [authenticated, setAuthenticated] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [secret, setSecret] = useState('');
  const [licenses, setLicenses] = useState<License[]>([]);
  const [deviceBindings, setDeviceBindings] = useState<DeviceBinding[]>([]);
  const [loadingLicenses, setLoadingLicenses] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [deviceSearch, setDeviceSearch] = useState('');
  const [activeSection, setActiveSection] = useState<'licenses' | 'devices' | 'dlls' | 'fps'>('licenses');
  const [statusFilter, setStatusFilter] = useState<string | null>('all');
  const [planFilter, setPlanFilter] = useState<string | null>('all');
  const [editionFilter, setEditionFilter] = useState<string | null>('all');
  const [now, setNow] = useState(performance.now());
  const [remainingSnapshotAt, setRemainingSnapshotAt] = useState(performance.now() / 1000);
  const [createOpen, setCreateOpen] = useState(false);
  const [newPlan, setNewPlan] = useState<Plan>('trial');
  const [newEdition, setNewEdition] = useState<Edition>('external');
  const [newDuration, setNewDuration] = useState<number | string>(72 * 60);
  const [newDurationUnit, setNewDurationUnit] = useState<'hours' | 'minutes'>('hours');
  const [createdKey, setCreatedKey] = useState('');
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState<License | null>(null);
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const [extending, setExtending] = useState<License | null>(null);
  const [extendHours, setExtendHours] = useState<number | string>(24);
  const [extendBase, setExtendBase] = useState<'now' | 'expiry'>('expiry');
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [historyLicense, setHistoryLicense] = useState<License | null>(null);
  const [history, setHistory] = useState<AuditEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  async function loadLicenses() {
    setLoadingLicenses(true);
    try {
      const [licenseResult, deviceResult] = await Promise.all([
        requestJson('/api/admin/licenses'),
        requestJson('/api/admin/devices'),
      ]);
      setLicenses(licenseResult.licenses ?? []);
      setDeviceBindings(deviceResult.bindings ?? []);
      setRemainingSnapshotAt(performance.now() / 1000);
      setError('');
    } catch (loadError) {
      setError(errorText(loadError));
      if (loadError instanceof Error && loadError.message === 'unauthorized') setAuthenticated(false);
    } finally {
      setLoadingLicenses(false);
    }
  }

  useEffect(() => {
    let active = true;
    void requestJson('/api/admin/session')
      .then((result) => { if (active) setAuthenticated(result.authenticated === true); })
      .catch(() => { if (active) setAuthenticated(false); })
      .finally(() => { if (active) setCheckingSession(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (authenticated) void loadLicenses();
  }, [authenticated]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(performance.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  async function signIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await requestJson('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret }),
      });
      setSecret('');
      setAuthenticated(true);
    } catch (loginError) {
      setSecret('');
      setError(errorText(loginError));
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    try {
      await requestJson('/api/admin/logout', { method: 'POST' });
      setAuthenticated(false);
      setLicenses([]);
      setDeviceBindings([]);
      setCreatedKey('');
      setError('');
    } catch (logoutError) {
      setError(errorText(logoutError));
    } finally {
      setBusy(false);
    }
  }

  async function createLicense(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setCreatedKey('');
    try {
      const result = await requestJson('/api/admin/licenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          plan: newPlan,
          edition: newEdition,
          ...(newPlan === 'lifetime' ? {} : {
            duration_minutes: Number(newDuration),
          }),
        }),
      });
      setCreatedKey(result.license?.key ?? '');
      setCopied(false);
      setCreateOpen(false);
      setNotice('License key created');
      await loadLicenses();
    } catch (createError) {
      setError(errorText(createError));
    } finally {
      setBusy(false);
    }
  }

  function openEdit(license: License) {
    setEditing(license);
    setDraft({
      plan: license.plan,
      duration_minutes: license.duration_minutes,
      duration_unit: license.duration_minutes % 60 === 0 ? 'hours' : 'minutes',
      expires_at: localDateTime(license.expires_at),
      revoked: license.revoked,
      max_hwid_count: license.max_hwid_count,
    });
  }

  async function saveEdit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || !draft) return;
    setBusy(true);
    setError('');
    try {
      await requestJson(routeForKey(editing.key), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          plan: draft.plan,
          duration_minutes: draft.plan === 'lifetime' ? 0 : Number(draft.duration_minutes),
          expires_at: draft.plan === 'lifetime' || !draft.expires_at
            ? null
            : new Date(draft.expires_at).toISOString(),
          revoked: draft.revoked,
          max_hwid_count: Number(draft.max_hwid_count),
        }),
      });
      setEditing(null);
      setNotice('License updated and change recorded');
      await loadLicenses();
    } catch (editError) {
      setError(errorText(editError));
    } finally {
      setBusy(false);
    }
  }

  async function submitExtend(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!extending) return;
    setBusy(true);
    setError('');
    try {
      await requestJson(`${routeForKey(extending.key)}/extend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hours: Number(extendHours), base: extendBase }),
      });
      setExtending(null);
      setNotice('Time added and recorded in license history');
      await loadLicenses();
    } catch (extendError) {
      setError(errorText(extendError));
    } finally {
      setBusy(false);
    }
  }

  async function runConfirmedAction() {
    if (!confirmAction) return;
    setBusy(true);
    setError('');
    try {
      await requestJson(`${routeForKey(confirmAction.license.key)}/${confirmAction.action}`, { method: 'POST' });
      setNotice(confirmAction.action === 'revoke'
        ? 'License revoked; the next validation will reject it'
        : confirmAction.action === 'lifetime'
          ? 'License is now lifetime; activation data was preserved'
          : 'Device bindings cleared; activation and expiry were preserved');
      setConfirmAction(null);
      await loadLicenses();
    } catch (actionError) {
      setError(errorText(actionError));
    } finally {
      setBusy(false);
    }
  }

  async function openHistory(license: License) {
    setHistoryLicense(license);
    setHistory([]);
    setLoadingHistory(true);
    try {
      const result = await requestJson(`${routeForKey(license.key)}/history`);
      setHistory(result.history ?? []);
    } catch (historyError) {
      setError(errorText(historyError));
    } finally {
      setLoadingHistory(false);
    }
  }

  async function copyCreatedKey() {
    try {
      await navigator.clipboard.writeText(createdKey);
      setCopied(true);
    } catch {
      setError('Clipboard access is unavailable. Select and copy the key manually.');
    }
  }

  async function copyHwid(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setError('');
      setNotice('HWID copied.');
    } catch {
      setError('Clipboard access is unavailable. Select and copy the HWID manually.');
    }
  }

  const visibleLicenses = licenses.filter((license) => {
    const needle = search.trim().toLowerCase();
    const matchesText = !needle || license.key.toLowerCase().includes(needle);
    return matchesText && (statusFilter === 'all' || license.status === statusFilter) &&
      (planFilter === 'all' || license.plan === planFilter) &&
      (editionFilter === 'all' || license.edition === editionFilter);
  });
  const stats = {
    total: licenses.length,
    active: licenses.filter((license) => license.status === 'active').length,
    unactivated: licenses.filter((license) => license.status === 'unactivated').length,
    revoked: licenses.filter((license) => license.status === 'revoked').length,
  };
  const activeDurationCounts = new Map<string, { plan: Plan; durationMinutes: number; count: number }>();
  for (const binding of deviceBindings) {
    const key = `${binding.plan}:${binding.duration_minutes}`;
    const group = activeDurationCounts.get(key);
    if (group) group.count += 1;
    else activeDurationCounts.set(key, {
      plan: binding.plan,
      durationMinutes: binding.duration_minutes,
      count: 1,
    });
  }
  const activeDeviceCount = deviceBindings.length;
  const uniqueActiveHwids = new Set(deviceBindings.map((binding) => binding.hwid_fingerprint)).size;
  const activeDurationGroups = [...activeDurationCounts.values()]
    .sort((left, right) => left.durationMinutes - right.durationMinutes);

  const rows = visibleLicenses.map((license) => (
    <Table.Tr key={license.key}>
      <Table.Td>{license.hwid_count} / {license.max_hwid_count === -1 ? 'Unlimited' : license.max_hwid_count}</Table.Td>
      <Table.Td><code className="table-key">{license.key}</code></Table.Td>
      <Table.Td><span className="plan-tag">{license.edition === 'both' ? 'Wayne Universal · External + Internal' : license.edition === 'internal' ? 'Wayne Internal · Extreme' : 'Wayne External'}</span></Table.Td>
      <Table.Td><span className={`plan-tag plan-${license.plan}`}>{planLabel(license.plan)}</span></Table.Td>
      <Table.Td><Badge color={statusColor(license.status)} variant="light" size="sm">{planLabel(license.status)}</Badge></Table.Td>
      <Table.Td className="date-cell">{formatDate(license.expires_at)}</Table.Td>
      <Table.Td><span className={license.status === 'expired' ? 'remaining-expired' : 'remaining-cell'}>{formatRemaining(license, Math.floor(now / 1000 - remainingSnapshotAt))}</span></Table.Td>
      <Table.Td className="date-cell">{formatDate(license.activated_at)}</Table.Td>
      <Table.Td className="date-cell">{formatDate(license.last_seen_at)}</Table.Td>
      <Table.Td>
        <div className="row-actions">
          <Tooltip label="Edit license"><ActionIcon variant="subtle" color="gray" aria-label="Edit license" onClick={() => openEdit(license)}><Pencil size={15} /></ActionIcon></Tooltip>
          <Tooltip label="Extend time"><ActionIcon variant="subtle" color="teal" aria-label="Extend license" disabled={license.plan === 'lifetime'} onClick={() => { setExtending(license); setExtendHours(24); setExtendBase('expiry'); }}><Clock3 size={15} /></ActionIcon></Tooltip>
          <Tooltip label="Set lifetime"><ActionIcon variant="subtle" color="orange" aria-label="Set lifetime" disabled={license.plan === 'lifetime'} onClick={() => setConfirmAction({ license, action: 'lifetime' })}><BadgeCheck size={16} /></ActionIcon></Tooltip>
          <Tooltip label="Revoke"><ActionIcon variant="subtle" color="red" aria-label="Revoke license" disabled={license.revoked} onClick={() => setConfirmAction({ license, action: 'revoke' })}><ShieldCheck size={15} /></ActionIcon></Tooltip>
          <Tooltip label="Reset devices"><ActionIcon variant="subtle" color="gray" aria-label="Reset devices" disabled={!license.hwid_count} onClick={() => setConfirmAction({ license, action: 'reset-hwid' })}><RefreshCcw size={15} /></ActionIcon></Tooltip>
          <Tooltip label="View history"><ActionIcon variant="subtle" color="gray" aria-label="View license history" onClick={() => void openHistory(license)}><History size={15} /></ActionIcon></Tooltip>
        </div>
      </Table.Td>
    </Table.Tr>
  ));
  const deviceRows = deviceBindings
    .filter((binding) => [
      binding.hwid_fingerprint,
      binding.hwid_value ?? '',
      binding.key,
      binding.account_email ?? '',
      binding.account_user_id ?? '',
    ].some((value) => value.toLowerCase().includes(deviceSearch.trim().toLowerCase())))
    .map((binding) => {
      const hwid = binding.hwid_value;
      return (
      <Table.Tr key={`${binding.hwid_fingerprint}:${binding.key}`}>
        <Table.Td>
          <Group gap="xs" wrap="nowrap">
            <div>
              <code className="table-key">{hwid ?? 'Not captured'}</code>
              <small className="device-account-id">Fingerprint: {binding.hwid_fingerprint}</small>
            </div>
            {hwid && <Tooltip label="Copy raw HWID"><ActionIcon variant="subtle" color="gray" aria-label="Copy raw HWID" onClick={() => void copyHwid(hwid)}><Copy size={14} /></ActionIcon></Tooltip>}
          </Group>
        </Table.Td>
        <Table.Td>{binding.keys_on_hwid}</Table.Td>
        <Table.Td><code className="table-key">{binding.key}</code></Table.Td>
        <Table.Td>
          <span>{binding.account_email ?? 'Not linked to an account'}</span>
          {binding.account_user_id && <small className="device-account-id">{binding.account_user_id}</small>}
        </Table.Td>
        <Table.Td><span className={`plan-tag plan-${binding.plan}`}>{planLabel(binding.plan)}</span></Table.Td>
        <Table.Td className="date-cell">{formatDate(binding.last_seen_at)}</Table.Td>
      </Table.Tr>
      );
    });

  return (
    <div className="console-shell">
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="Wayne External home">
          <span className="brand-mark"><img src="/wayne-purple-ribbon-logo.png" alt="" /></span>
          <span className="brand-name">wayne<span> external</span></span>
        </a>
        <nav className="sidebar-nav" aria-label="Workspace">
          <div className="side-section-label">WORKSPACE</div>
          <button type="button" className={`side-link${activeSection === 'licenses' ? ' is-active' : ''}`} onClick={() => setActiveSection('licenses')} aria-current={activeSection === 'licenses' ? 'page' : undefined}>
            <KeyRound size={17} /><span>License keys</span>{activeSection === 'licenses' && <span className="active-indicator" />}
          </button>
          <button type="button" className={`side-link${activeSection === 'devices' ? ' is-active' : ''}`} onClick={() => setActiveSection('devices')} aria-current={activeSection === 'devices' ? 'page' : undefined}>
            <Monitor size={17} /><span>Devices</span>{activeSection === 'devices' && <span className="active-indicator" />}
          </button>
          <button type="button" className={`side-link${activeSection === 'dlls' ? ' is-active' : ''}`} onClick={() => setActiveSection('dlls')} aria-current={activeSection === 'dlls' ? 'page' : undefined}>
            <Package size={17} /><span>DLL library</span>{activeSection === 'dlls' && <span className="active-indicator" />}
          </button>
          <button type="button" className={`side-link${activeSection === 'fps' ? ' is-active' : ''}`} onClick={() => setActiveSection('fps')} aria-current={activeSection === 'fps' ? 'page' : undefined}>
            <Gauge size={17} /><span>Add FPS</span>{activeSection === 'fps' && <span className="active-indicator" />}
          </button>
          <a className="side-link" href="/admin/orders"><CreditCard size={17} /><span>Purchase orders</span></a>
          <a className="side-link" href="/admin/tournament"><Trophy size={17} /><span>Tournament prizes</span></a>
        </nav>
        <div className="sidebar-bottom">
          <div className="side-rule" />
          <div className="secure-note"><ShieldCheck size={17} /><span>Private by design</span></div>
          <div className="sidebar-caption">ADMIN CONSOLE <span>v1.0</span></div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumbs"><span>Workspace</span><span className="crumb-slash">/</span><strong>{activeSection === 'devices' ? 'Devices' : activeSection === 'dlls' ? 'DLL library' : activeSection === 'fps' ? 'Add FPS' : 'License keys'}</strong></div>
          <div className="topbar-right">
            <div className="connection-state"><span className="status-dot" /> Secure console</div>
            {authenticated && <Button variant="subtle" color="gray" size="compact-sm" leftSection={<LogOut size={15} />} onClick={signOut} disabled={busy} className="signout-button">Sign out</Button>}
          </div>
        </header>

        {checkingSession ? (
          <section className="loading-view" aria-live="polite"><div className="loading-mark"><KeyRound size={22} /></div><Text size="sm" c="dimmed">Checking secure session...</Text></section>
        ) : !authenticated ? (
          <section className="login-view">
            <div className="login-copy">
              <div className="eyebrow"><span className="eyebrow-line" /> CONTROL ROOM</div>
              <Title order={1}>Good keys.<br /><em>Good control.</em></Title>
              <Text className="login-description">Manage licenses, device limits, expiry, and access history from one private console.</Text>
              <div className="login-promise"><ShieldCheck size={17} /><span>Encrypted session · 8 hour access</span></div>
            </div>
            <Card className="login-panel" padding="xl" radius="md" withBorder>
              <div className="panel-icon panel-logo"><img src="/wayne-purple-ribbon-logo.png" alt="" /></div>
              <Text className="form-kicker">ADMIN ACCESS</Text>
              <Title order={2}>Sign in to continue</Title>
              <Text className="panel-description">Use your server admin secret to start a private session.</Text>
              <form onSubmit={signIn}><Stack gap="md">
                <PasswordInput label="Admin secret" placeholder="Enter your admin secret" value={secret} onChange={(event) => setSecret(event.currentTarget.value)} autoComplete="current-password" required autoFocus />
                {error && <Alert color="red" icon={<X size={16} />} className="form-alert">{error}</Alert>}
                <Button type="submit" loading={busy} rightSection={<ArrowUpRight size={17} />} fullWidth>Open console</Button>
              </Stack></form>
              <div className="login-footnote"><ShieldCheck size={14} /> Secret is never stored in this browser</div>
            </Card>
          </section>
        ) : (
          <section className="management-view">
            {activeSection === 'dlls' ? <AdminDllsPage /> : activeSection === 'fps' ? <AdminFpsPage /> : <>
            <div className="page-heading">
              <div>
                <div className="eyebrow"><span className="eyebrow-line" /> {activeSection === 'devices' ? 'DEVICE OPERATIONS' : 'LICENSE OPERATIONS'}</div>
                <Title order={1}>{activeSection === 'devices' ? 'Devices' : 'License management'}</Title>
                <Text className="page-subtitle">{activeSection === 'devices' ? 'See active device bindings and per-license device limits.' : 'Track activation, access, and expiry for every key.'}</Text>
              </div>
              {activeSection === 'licenses' && <Button leftSection={<Plus size={16} />} onClick={() => { setNewPlan('trial'); setNewEdition('external'); setNewDuration(72 * 60); setNewDurationUnit('hours'); setCreateOpen(true); }}>Create license</Button>}
            </div>

            {error && <Alert color="red" icon={<X size={16} />} withCloseButton onClose={() => setError('')} className="management-alert">{error}</Alert>}
            {notice && <Alert color="teal" icon={<Check size={16} />} withCloseButton onClose={() => setNotice('')} className="management-alert">{notice}</Alert>}

            {activeSection === 'licenses' ? <>
              <div className="stats-strip">
                <div><small>ALL LICENSES</small><strong>{stats.total}</strong></div>
                <div><small>ACTIVE</small><strong className="stat-active">{stats.active}</strong></div>
                <div><small>UNACTIVATED</small><strong>{stats.unactivated}</strong></div>
                <div><small>REVOKED</small><strong className="stat-revoked">{stats.revoked}</strong></div>
              </div>

              <Card className="table-panel" padding={0} radius="md" withBorder>
              <div className="table-toolbar">
                <div><Text className="form-kicker">KEY INVENTORY</Text><Title order={2}>Licenses <span className="result-count">{visibleLicenses.length}</span></Title></div>
                <div className="filters">
                  <TextInput leftSection={<Search size={15} />} placeholder="Search key" value={search} onChange={(event) => setSearch(event.currentTarget.value)} aria-label="Search licenses" />
                  <Select aria-label="Filter by status" value={statusFilter} onChange={setStatusFilter} data={[{ value: 'all', label: 'All status' }, { value: 'active', label: 'Active' }, { value: 'unactivated', label: 'Unactivated' }, { value: 'expired', label: 'Expired' }, { value: 'revoked', label: 'Revoked' }]} allowDeselect={false} />
                  <Select aria-label="Filter by plan" value={planFilter} onChange={setPlanFilter} data={[{ value: 'all', label: 'All plans' }, ...planOptions]} allowDeselect={false} />
                  <Select aria-label="Filter by edition" value={editionFilter} onChange={setEditionFilter} data={[{ value: 'all', label: 'All editions' }, ...editionOptions]} allowDeselect={false} />
                </div>
              </div>
              <div className="table-scroll">
                <Table highlightOnHover verticalSpacing="sm" horizontalSpacing="md" className="license-table">
                  <Table.Thead><Table.Tr>
                    <Table.Th>DEVICES / LIMIT</Table.Th><Table.Th>KEY</Table.Th><Table.Th>EDITION</Table.Th><Table.Th>PLAN</Table.Th><Table.Th>STATUS</Table.Th>
                    <Table.Th>EXPIRES AT</Table.Th><Table.Th>REMAINING</Table.Th><Table.Th>ACTIVATED AT</Table.Th>
                    <Table.Th>LAST SEEN</Table.Th><Table.Th>ACTIONS</Table.Th>
                  </Table.Tr></Table.Thead>
                  <Table.Tbody>
                    {rows.length ? rows : <Table.Tr><Table.Td colSpan={10}>
                      <div className="empty-state">
                        {loadingLicenses ? <FileClock size={23} /> : <KeyRound size={23} />}
                        <strong>{loadingLicenses ? 'Loading licenses' : licenses.length ? 'No matching licenses' : 'No licenses yet'}</strong>
                        <span>{licenses.length ? 'Try another search or filter.' : 'Create the first key to start managing access.'}</span>
                      </div>
                    </Table.Td></Table.Tr>}
                  </Table.Tbody>
                </Table>
              </div>
              <div className="table-footer"><span><span className="table-live-dot" /> Device count / maximum; Unlimited means no device cap</span><Button variant="subtle" size="compact-sm" leftSection={<RefreshCcw size={14} />} onClick={() => void loadLicenses()} loading={loadingLicenses}>Refresh</Button></div>
              </Card>
            </> : <>
              <section className="active-device-summary" aria-label="Active devices by license duration">
                <div className="active-device-total">
                  <div className="active-device-kicker"><Monitor size={15} /> ACTIVE DEVICE BINDINGS</div>
                  <strong>{activeDeviceCount}</strong>
                <span>{uniqueActiveHwids} unique HWID fingerprints across non-expired licenses</span>
                </div>
                <div className="active-device-breakdown">
                  {activeDurationGroups.length ? activeDurationGroups.map((group) => (
                    <div className="active-duration-item" key={`${group.plan}:${group.durationMinutes}`}>
                      <span>{planLabel(group.plan)} · {durationLabel(group.durationMinutes)}</span>
                      <strong>{group.count}</strong>
                    </div>
                  )) : <span className="active-device-empty">No active devices</span>}
                </div>
              </section>

              <Card className="table-panel" padding={0} radius="md" withBorder>
                <div className="table-toolbar">
                  <div><Text className="form-kicker">DEVICE INVENTORY</Text><Title order={2}>Active license bindings <span className="result-count">{deviceRows.length}</span></Title></div>
                  <TextInput leftSection={<Search size={15} />} placeholder="Search HWID, key, or account" value={deviceSearch} onChange={(event) => setDeviceSearch(event.currentTarget.value)} aria-label="Search active device bindings by HWID, key, or account" />
                </div>
                <div className="table-scroll">
                  <Table highlightOnHover verticalSpacing="sm" horizontalSpacing="md" className="device-table">
                    <Table.Thead><Table.Tr>
                      <Table.Th>RAW HWID / FINGERPRINT</Table.Th><Table.Th>KEYS ON DEVICE</Table.Th><Table.Th>KEY</Table.Th>
                      <Table.Th>ACCOUNT</Table.Th><Table.Th>PLAN</Table.Th><Table.Th>LAST SEEN</Table.Th>
                    </Table.Tr></Table.Thead>
                    <Table.Tbody>
                      {deviceRows.length ? deviceRows : <Table.Tr><Table.Td colSpan={6}>
                        <div className="empty-state">
                          {loadingLicenses ? <FileClock size={23} /> : <Monitor size={23} />}
                          <strong>{loadingLicenses ? 'Loading devices' : activeDeviceCount ? 'No matching devices' : 'No active devices'}</strong>
                          <span>{activeDeviceCount ? 'Try another HWID, key, or account search.' : 'Devices appear here after a valid license is activated.'}</span>
                        </div>
                      </Table.Td></Table.Tr>}
                    </Table.Tbody>
                  </Table>
                </div>
                <div className="table-footer"><span><span className="table-live-dot" /> Raw HWIDs are encrypted at rest; older hash-only devices show “Not captured” until Wayne validates again.</span><Button variant="subtle" size="compact-sm" leftSection={<RefreshCcw size={14} />} onClick={() => void loadLicenses()} loading={loadingLicenses}>Refresh</Button></div>
              </Card>
            </>}

            {createdKey && <div className="created-banner"><span className="success-mark"><Check size={16} /></span><div><strong>New key created</strong><small>Copy it now; the full key is shown only in this session.</small></div><code>{createdKey}</code><Button variant="light" color="teal" size="compact-sm" leftSection={copied ? <Check size={14} /> : <Copy size={14} />} onClick={() => void copyCreatedKey()}>{copied ? 'Copied' : 'Copy key'}</Button><ActionIcon variant="subtle" color="gray" aria-label="Dismiss created key" onClick={() => setCreatedKey('')}><X size={15} /></ActionIcon></div>}
            </>}
          </section>
        )}
      </main>

      <Modal opened={createOpen} onClose={() => setCreateOpen(false)} closeButtonProps={{ 'aria-label': 'Close dialog' }} title="Create license" centered>
        <form onSubmit={createLicense}><Stack gap="md">
          <Select label="Edition" value={newEdition} onChange={(value) => {
            if (value === 'external' || value === 'internal' || value === 'both') setNewEdition(value);
          }} data={editionOptions} allowDeselect={false} />
          <Select label="Plan" value={newPlan} onChange={(value) => {
            if (!value) return;
            const nextPlan = value as Plan;
            setNewPlan(nextPlan);
            if (nextPlan !== 'lifetime') {
              setNewDuration(planDefaults[nextPlan] * 60);
              setNewDurationUnit('hours');
            }
          }} data={planOptions} allowDeselect={false} />
          {newPlan !== 'lifetime' && <>
            <Group align="end" grow>
              <NumberInput label="Duration" description="Trial time starts on first activation." value={Number(newDuration) / (newDurationUnit === 'hours' ? 60 : 1)} onChange={(value) => setNewDuration(Number(value) * (newDurationUnit === 'hours' ? 60 : 1))} min={1} max={newDurationUnit === 'hours' ? 876000 : 52560000} allowDecimal={false} suffix={` ${newDurationUnit}`} required />
              <Select label="Unit" value={newDurationUnit} onChange={(value) => {
                if (value === 'hours' && Number(newDuration) % 60 !== 0) return;
                if (value === 'hours' || value === 'minutes') setNewDurationUnit(value);
              }} data={[
                { value: 'hours', label: 'Hours', disabled: Number(newDuration) % 60 !== 0 },
                { value: 'minutes', label: 'Minutes' },
              ]} allowDeselect={false} />
            </Group>
            <div className="duration-presets">
              {(newDurationUnit === 'hours'
                ? [['1h', 1], ['1d', 24], ['3d', 72], ['1w', 168], ['1m', 720]]
                : [['1m', 1], ['5m', 5], ['15m', 15], ['30m', 30], ['60m', 60]]
              ).map(([label, duration]) => {
                const minutes = Number(duration) * (newDurationUnit === 'hours' ? 60 : 1);
                return <Button key={label} type="button" size="compact-sm" variant={Number(newDuration) === minutes ? 'light' : 'default'} onClick={() => setNewDuration(minutes)}>{label}</Button>;
              })}
            </div>
          </>}
          {error && <Alert color="red" icon={<X size={16} />}>{error}</Alert>}
          <Button type="submit" loading={busy} leftSection={<KeyRound size={16} />}>Create key</Button>
        </Stack></form>
      </Modal>

      <Modal opened={Boolean(editing)} onClose={() => setEditing(null)} closeButtonProps={{ 'aria-label': 'Close dialog' }} title="Edit license" centered>
        {editing && draft && <form onSubmit={saveEdit}><Stack gap="md">
          <TextInput label="Key" value={editing.key} readOnly />
          <Select label="Plan" value={draft.plan} onChange={(value) => {
            if (!value) return;
            const plan = value as Plan;
            setDraft({
              ...draft,
              plan,
              duration_minutes: planDefaults[plan] * 60,
              duration_unit: 'hours',
              expires_at: plan === 'lifetime'
                ? ''
                : plan !== draft.plan
                  ? editing.activated_at
                    ? localDateTime(new Date(Date.now() + planDefaults[plan] * 3600000).toISOString())
                    : ''
                  : draft.expires_at,
            });
          }} data={planOptions} allowDeselect={false} />
          {draft.plan !== 'lifetime' && <>
            <Group align="end" grow>
              <NumberInput label="Duration" value={Number(draft.duration_minutes) / (draft.duration_unit === 'hours' ? 60 : 1)} onChange={(value) => setDraft({ ...draft, duration_minutes: Number(value) * (draft.duration_unit === 'hours' ? 60 : 1) })} min={1} max={draft.duration_unit === 'hours' ? 876000 : 52560000} allowDecimal={false} suffix={` ${draft.duration_unit}`} required />
              <Select label="Unit" value={draft.duration_unit} onChange={(value) => {
                if (value === 'hours' && Number(draft.duration_minutes) % 60 !== 0) return;
                if (value === 'hours' || value === 'minutes') setDraft({ ...draft, duration_unit: value });
              }} data={[
                { value: 'hours', label: 'Hours', disabled: Number(draft.duration_minutes) % 60 !== 0 },
                { value: 'minutes', label: 'Minutes' },
              ]} allowDeselect={false} />
            </Group>
            <TextInput label="Expiry" type="datetime-local" value={draft.expires_at} onChange={(event) => setDraft({ ...draft, expires_at: event.currentTarget.value })} />
          </>}
          <NumberInput label="Maximum devices (-1 for unlimited)" value={draft.max_hwid_count} onChange={(value) => setDraft({ ...draft, max_hwid_count: value })} min={-1} max={10000} allowDecimal={false} required />
          <Switch label="Revoked" checked={draft.revoked} onChange={(event) => setDraft({ ...draft, revoked: event.currentTarget.checked })} color="red" />
          {error && <Alert color="red" icon={<X size={16} />}>{error}</Alert>}
          <Button type="submit" loading={busy} leftSection={<Pencil size={15} />}>Save changes</Button>
        </Stack></form>}
      </Modal>

      <Modal opened={Boolean(extending)} onClose={() => setExtending(null)} closeButtonProps={{ 'aria-label': 'Close dialog' }} title="Extend license" centered>
        {extending && <form onSubmit={submitExtend}><Stack gap="md">
          <Text size="sm" c="dimmed">{extending.key}</Text>
          {extending.activated_at ? <Text size="sm">Current expiry: <strong>{formatDate(extending.expires_at)}</strong></Text> : <Alert color="teal" icon={<Clock3 size={16} />}>This key is unactivated. Added hours increase its duration; its countdown still begins on first activation.</Alert>}
          <NumberInput label="Add time" value={extendHours} onChange={setExtendHours} min={1} max={876000} allowDecimal={false} suffix=" hours" required />
          {extending.activated_at && <Select label="Calculate from" value={extendBase} onChange={(value) => setExtendBase(value === 'now' ? 'now' : 'expiry')} data={[{ value: 'expiry', label: 'Current expiry (even if expired)' }, { value: 'now', label: 'Now' }]} allowDeselect={false} />}
          {error && <Alert color="red" icon={<X size={16} />}>{error}</Alert>}
          <Button type="submit" loading={busy} leftSection={<Clock3 size={16} />}>Add time and record</Button>
        </Stack></form>}
      </Modal>

      <Modal opened={Boolean(confirmAction)} onClose={() => setConfirmAction(null)} closeButtonProps={{ 'aria-label': 'Close dialog' }} title={confirmAction?.action === 'revoke' ? 'Revoke license?' : confirmAction?.action === 'lifetime' ? 'Set lifetime?' : 'Reset devices?'} centered>
        {confirmAction && <Stack gap="md">
          <Text size="sm">{confirmAction.action === 'revoke'
            ? 'The next validation request will reject this license.'
            : confirmAction.action === 'lifetime'
              ? 'Expiry will be removed. Existing device mappings and activation timestamps stay unchanged.'
              : 'All device mappings will be cleared. Trial expiry and activation will not be reset.'}</Text>
          <TextInput label="License key" value={confirmAction.license.key} readOnly />
          <Group justify="flex-end"><Button variant="default" onClick={() => setConfirmAction(null)}>Cancel</Button><Button color={confirmAction.action === 'revoke' ? 'red' : 'teal'} loading={busy} onClick={() => void runConfirmedAction()}>Confirm</Button></Group>
        </Stack>}
      </Modal>

      <Modal opened={Boolean(historyLicense)} onClose={() => setHistoryLicense(null)} closeButtonProps={{ 'aria-label': 'Close dialog' }} title="License history" centered size="lg">
        {historyLicense && <Stack gap="sm">
          <Text size="sm" c="dimmed">{historyLicense.key}</Text>
          {loadingHistory ? <Text size="sm" c="dimmed">Loading history...</Text> : history.length ? history.map((entry) => <Card key={entry.id} className="history-entry" padding="sm" withBorder>
            <Group justify="space-between" align="flex-start"><div><Badge variant="light" color="teal">{entry.action.replace('_', ' ')}</Badge><Text size="xs" c="dimmed" mt={5}>by {entry.actor}</Text></div><Text size="xs" c="dimmed">{formatDate(entry.created_at)}</Text></Group>
            <pre>{JSON.stringify(entry.changes, null, 2)}</pre>
          </Card>) : <div className="empty-state"><FileClock size={22} /><strong>No changes recorded</strong><span>License events will appear here.</span></div>}
        </Stack>}
      </Modal>
    </div>
  );
}

export default function App() {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  if (import.meta.env.DEV && path === '/dev/trial-user') return <DevTrialUserPreview />;
  if (path === '/admin/orders') return <AdminOrdersPage />;
  if (path === '/admin/tournament') return <AdminTournamentPage />;
  if (path === '/tournament') return <TournamentPage />;
  if (path === '/admin' || path.startsWith('/admin/')) return <AdminConsole />;
  if (path === '/login') return <UserPortal page="login" />;
  if (path === '/register') return <UserPortal page="register" />;
  if (path === '/reset-password') return <UserPortal page="reset-password" />;
  if (path === '/dashboard') return <UserPortal page="dashboard" />;
  const shareMatch = path.match(/^\/share\/([^/]+)$/);
  if (shareMatch) return <UserPortal page="claim" code={shareMatch[1]} />;
  return <WelcomePage />;
}